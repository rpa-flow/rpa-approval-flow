import { approvalTransactionOptions, invalidApproval, withApprovalDiagnostics } from "@/lib/approval-response";
import type { Invoice } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { updateInvoiceSchema } from "@/lib/validations";
import { getAllowedSupplierIds, getSessionManager } from "@/lib/auth";
import { sendApprovalRequestEmail } from "@/lib/email";
import { parseNFSeXml } from "@/lib/nfse-parser";
import { getRetentionDetails } from "@/lib/retention-details";
import { isFullInvoiceResponse, serializeInvoiceDetail } from "@/lib/invoice-detail-response";
import { isPaymentDateKeyAllowed, minimumPaymentDate, paymentDateAtSaoPauloNoon, utcDateKey } from "@/lib/payment-date";
import { visibleInvoiceWhere } from "@/lib/invoice-query";
import { fiscalDetail } from "@/lib/fiscal-document-detail";
import { hasPendingXmlCandidate, holdFiscalInvoice } from "@/lib/fiscal-document-ingest";
import { isLegacyProcessingResult, legacyProcessingUnresolved } from "@/lib/fiscal-document-rules";
import { reopenInconsistentWorkflow } from "@/lib/workflow/reopen";
import { processWorkflowNotifications } from "@/lib/workflow/notifications";

type Params = {
  params: {
    id: string;
  };
};

function hasIntegrationApiKey(request: NextRequest) {
  const configured = process.env.INVOICE_INGEST_API_KEY;
  if (!configured) return false;
  return request.headers.get("x-api-key") === configured;
}

function serializeInvoiceResponse<T extends { xmlOriginal?: string | null }>(invoice: T, includeXml: boolean) {
  if (includeXml) return invoice;
  const { xmlOriginal, ...rest } = invoice;
  return rest;
}

function getServiceDescriptionFromXml(invoice: { xmlOriginal?: string | null; nbsDescricao?: string | null }) {
  if (!invoice.xmlOriginal) return invoice.nbsDescricao ?? null;

  try {
    return parseNFSeXml(invoice.xmlOriginal).descricaoServico ?? invoice.nbsDescricao ?? null;
  } catch {
    return invoice.nbsDescricao ?? null;
  }
}


function hasPurchaseOrderOrContract(values: { ordemCompra?: string | null; ocContrato?: string | null }) {
  return Boolean(values.ordemCompra?.trim() || values.ocContrato?.trim());
}

function canUpdateInvoice(invoice: Pick<Invoice, "fornecedorId" | "criadoPorId">, manager: NonNullable<Awaited<ReturnType<typeof getSessionManager>>>) {
  return manager.role === "ADMIN" || (invoice.fornecedorId !== null && getAllowedSupplierIds(manager).includes(invoice.fornecedorId)) || invoice.criadoPorId === manager.id;
}

export async function GET(request: NextRequest, { params }: Params) {
  const full = isFullInvoiceResponse(request.nextUrl.searchParams);
  const manager = await getSessionManager();

  if (!manager) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const isAdmin = manager.role === "ADMIN";
  // Scope, current XML, extracted fields and related documents must use the same read.
  const result = await prisma.$transaction(async tx => {
    const scope = await visibleInvoiceWhere(manager, tx);
    const invoice = await tx.invoice.findFirst({
      where: { id: params.id, AND: [scope] },
      include: {
        fornecedor: {
          select: {
            id: true,
            nome: true,
            cnpj: true,
            codigoExterno: true,
            managerSuppliers: {
              select: {
                manager: {
                  select: { id: true, nome: true, email: true }
                }
              }
            }
          }
        },
        company: { select: { cnpj: true, displayName: true } },
        _count: { select: { documentVersions: true, workflowHistory: true } },
        adminReview: true
      }
    });
    if (!invoice) {
      const exists = !isAdmin && await tx.invoice.findUnique({ where: { id: params.id }, select: { id: true } });
      return { kind: exists ? "FORBIDDEN" : "MISSING" } as const;
    }
    const isFiscal = invoice.documentType === "NFE" || invoice.documentType === "CTE";
    const showDetails = isFiscal || invoice._count.workflowHistory > 1 || invoice._count.documentVersions > 1 ||
      (isAdmin && (invoice.status === "RECUSADO" || invoice.adminReview?.motivos.includes("CONFLITO_XML")));
    const typedDetail = showDetails ? await fiscalDetail(tx, invoice.id, isAdmin, scope) : null;
    return { kind: "FOUND", invoice, typedDetail, isFiscal } as const;
  }, { isolationLevel: "RepeatableRead" });
  if (result.kind === "FORBIDDEN") {
    return NextResponse.json({ error: "Acesso negado para esta nota." }, { status: 403 });
  }
  if (result.kind !== "FOUND") {
    return NextResponse.json({ error: "Nota não encontrada" }, { status: 404 });
  }

  const { invoice, typedDetail, isFiscal } = result;
  let parsedXml: ReturnType<typeof parseNFSeXml> | undefined;
  if (invoice.xmlOriginal && (!invoice.documentType || invoice.documentType === "NFSE")) {
    try {
      parsedXml = parseNFSeXml(invoice.xmlOriginal);
    } catch {
      // Mantém os dados persistidos e sinaliza detalhamento indisponível.
    }
  }
  const totalRetido = invoice.valorTotalRetido ?? parsedXml?.valorTotalRetido ?? null;

  const { adminReview, _count, ...invoiceWithoutReview } = invoice;
  const valorConfirmado = adminReview?.status === "LIBERADA" && adminReview.valorConfirmado !== null
    ? Number(adminReview.valorConfirmado)
    : null;

  return NextResponse.json({
    ...serializeInvoiceDetail(invoiceWithoutReview, full),
    documentType: invoice.documentType, referenceValue: invoice.referenceValue, fiscalStatus: invoice.fiscalStatus,
    empresa: { cnpj: invoice.company?.cnpj ?? invoice.tomadorCnpj, nomeExibicao: invoice.company?.displayName ?? null },
    adminReview: adminReview ? { status: adminReview.status, motivos: adminReview.motivos } : null,
    fiscalDocument: typedDetail,
    valorParaAprovacao: valorConfirmado ?? (isFiscal ? invoice.referenceValue?.toNumber() ?? null : Number(invoice.valorServico ?? invoice.valorLiquido ?? invoice.valorBaseCalculo ?? 0)),
    origemValorParaAprovacao: valorConfirmado !== null ? "VALIDACAO_ADMINISTRATIVA" : "XML",
    valorTotalRetido: totalRetido,
    retentionDetails: getRetentionDetails(parsedXml, totalRetido?.toString()),
    descricaoServico: parsedXml?.descricaoServico ?? invoice.descricaoServico ?? invoice.nbsDescricao ?? null
  });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  return withApprovalDiagnostics("alteracao", () => handlePATCH(request, { params }));
}

async function handlePATCH(request: NextRequest, { params }: Params) {
  const includeXml = request.nextUrl.searchParams.get("includeXml") === "true";
  const manager = await getSessionManager();
  const integrationRequest = hasIntegrationApiKey(request);

  if (!manager && !integrationRequest) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  if (manager?.role === "FORNECEDOR") {
    return NextResponse.json({ error: "Perfil FORNECEDOR não pode atualizar notas." }, { status: 403 });
  }

  const payload = await request.json();
  const integrationInvoiceId = typeof payload?.id === "string" && payload.id.length > 0 ? payload.id : null;
  const targetInvoiceId = integrationRequest && params.id === "minerium" ? integrationInvoiceId : params.id;

  if (!targetInvoiceId) {
    return NextResponse.json({ error: "Informe o id da nota para atualização." }, { status: 400 });
  }

  const parsed = updateInvoiceSchema.safeParse(payload);

  if (!parsed.success) {
    if (payload?.status === "APROVADO") return invalidApproval(parsed.error);
    return NextResponse.json(
      { error: "Payload inválido", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const existing = await prisma.invoice.findUnique({ where: { id: targetInvoiceId }, include: { adminReview: true } });

  if (!existing) {
    return NextResponse.json({ error: "Nota não encontrada" }, { status: 404 });
  }
  if (existing.documentType && existing.documentType !== "NFSE") return NextResponse.json({ error: "Use o workflow do documento fiscal." }, { status: 409 });
  if (existing.adminReview && existing.adminReview.status !== "LIBERADA") {
    return NextResponse.json({ error: "A nota está retida no fluxo de revisão administrativa." }, { status: 409 });
  }


  if (manager && !canUpdateInvoice(existing, manager)) {
    return NextResponse.json({ error: "Acesso negado para esta nota." }, { status: 403 });
  }

  const payloadToSave = { ...parsed.data };
  const reason = typeof parsed.data.reason === "string" && parsed.data.reason.trim().length > 0 ? parsed.data.reason.trim() : null;
  const reapprovedFromError = existing.statusProcessamento === "ERRO" && payloadToSave.status === "APROVADO";
  const isChangingApprovedStatus = existing.status === "APROVADO" && payloadToSave.status !== undefined && payloadToSave.status !== "APROVADO";
  const serviceEvaluation = payloadToSave.serviceEvaluation;
  let approvalValidatedAt: Date | null = null;
  delete (payloadToSave as Record<string, unknown>).serviceEvaluation;
  delete (payloadToSave as Record<string, unknown>).reason;

  if (manager && manager.role !== "ADMIN" && (payloadToSave.tentativasNotificacao !== undefined || payloadToSave.ultimoLembreteEm !== undefined)) {
    return NextResponse.json(
      { error: "Somente ADMIN pode alterar tentativas de notificação." },
      { status: 403 }
    );
  }

  const validationObservation = typeof payloadToSave.observacaoValidacao === "string" && payloadToSave.observacaoValidacao.trim().length > 0
    ? payloadToSave.observacaoValidacao.trim()
    : null;

  if (isChangingApprovedStatus && !reason) {
    return NextResponse.json(
      { error: "Informe o motivo para alterar ou cancelar uma aprovação." },
      { status: 400 }
    );
  }

  if (payloadToSave.status === "RECUSADO" && !reason && !validationObservation) {
    return NextResponse.json(
      { error: "Informe a observação para recusar a nota." },
      { status: 400 }
    );
  }

  if (validationObservation) {
    payloadToSave.observacaoValidacao = validationObservation;
  }

  if (payloadToSave.status === "PROCESSADO") {
    payloadToSave.processada = true;
    payloadToSave.statusProcessamento = "CONCLUIDO";
    payloadToSave.dataLancamentoDelphi = new Date().toISOString();
  }

  if (payloadToSave.status === "AGUARDANDO_APROVACAO") {
    payloadToSave.processada = false;
    payloadToSave.statusProcessamento = "PENDENTE";
  }

  if (payloadToSave.status === "APROVADO") {
    if (!serviceEvaluation) {
      return NextResponse.json(
        { error: "A avaliação do serviço é obrigatória para aprovar a nota." },
        { status: 400 }
      );
    }

    const approvalPurchaseOrder = payloadToSave.ordemCompra === undefined ? existing.ordemCompra : payloadToSave.ordemCompra;
    const approvalContractOrder = payloadToSave.ocContrato === undefined ? existing.ocContrato : payloadToSave.ocContrato;

    if (!hasPurchaseOrderOrContract({ ordemCompra: approvalPurchaseOrder, ocContrato: approvalContractOrder })) {
      return NextResponse.json(
        { error: "Informe a ordem de compra ou a ordem de contrato para aprovar a nota." },
        { status: 400 }
      );
    }

    if (!payloadToSave.dataPagamento) {
      return NextResponse.json(
        { error: "Informe a data de pagamento para aprovar a nota." },
        { status: 400 }
      );
    }

    const validationDate = new Date();
    approvalValidatedAt = validationDate;
    const paymentDate = new Date(payloadToSave.dataPagamento);

    try {
      const paymentDateKey = utcDateKey(paymentDate);
      if (!isPaymentDateKeyAllowed(paymentDateKey, validationDate)) {
        return NextResponse.json(
          { error: `A data de pagamento deve ser a partir de ${minimumPaymentDate(validationDate).split("-").reverse().join("/")}.` },
          { status: 400 }
        );
      }
      payloadToSave.dataPagamento = paymentDateAtSaoPauloNoon(paymentDateKey).toISOString();
    } catch {
      return NextResponse.json({ error: "Data de pagamento inválida." }, { status: 400 });
    }

    payloadToSave.processada = false;
    payloadToSave.statusProcessamento = "PROCESSANDO";
    payloadToSave.tentativasNotificacao = 0;
    payloadToSave.ultimoLembreteEm = null;
  }

  if (payloadToSave.status === "RECUSADO") {
    payloadToSave.processada = true;
    payloadToSave.statusProcessamento = "ERRO";
  }

  if (payloadToSave.status === "DADOS_INCONSISTENTES") {
    payloadToSave.processada = true;
    payloadToSave.statusProcessamento = "ERRO";
  }

  if (payloadToSave.status === "EXPIRADA") {
    payloadToSave.processada = true;
    payloadToSave.statusProcessamento = "ERRO";
  }

  if ((payloadToSave.status === "RECUSADO" || payloadToSave.status === "DADOS_INCONSISTENTES" || isChangingApprovedStatus) && reason && payloadToSave.observacaoValidacao === undefined) {
    payloadToSave.observacaoValidacao = reason;
  }

  const dataToUpdate: Record<string, unknown> = {
    ...payloadToSave,
    ultimoLembreteEm:
      payloadToSave.ultimoLembreteEm === undefined
        ? undefined
        : payloadToSave.ultimoLembreteEm === null
          ? null
          : new Date(payloadToSave.ultimoLembreteEm),
    dataLancamentoDelphi:
      payloadToSave.dataLancamentoDelphi === undefined
        ? undefined
        : payloadToSave.dataLancamentoDelphi === null
          ? null
          : new Date(payloadToSave.dataLancamentoDelphi),
    dataPagamento:
      payloadToSave.dataPagamento === undefined
        ? undefined
        : payloadToSave.dataPagamento === null
          ? null
          : new Date(payloadToSave.dataPagamento)
  };


  if (payloadToSave.status === "APROVADO" || payloadToSave.status === "RECUSADO" || payloadToSave.status === "DADOS_INCONSISTENTES" || payloadToSave.status === "EXPIRADA") {
    dataToUpdate.responsavelValidacao = manager?.nome ?? "Integração Delphi";
    dataToUpdate.dataValidacao = payloadToSave.status === "APROVADO" ? approvalValidatedAt : new Date();
  }

  if (isChangingApprovedStatus && payloadToSave.status === "AGUARDANDO_APROVACAO") {
    dataToUpdate.responsavelValidacao = null;
    dataToUpdate.dataValidacao = null;
  }
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${targetInvoiceId} FOR UPDATE`;
    const current = await tx.invoice.findUnique({ where: { id: targetInvoiceId }, select: { id: true, status: true, statusProcessamento: true, dataAtualizacao: true, adminReview: { select: { status: true } }, workflowExecution: true } });
    if (!current || (current.workflowExecution && current.workflowExecution.status !== "COMPLETED") || current.dataAtualizacao.getTime() !== existing.dataAtualizacao.getTime()) return null;
    if (current.adminReview && current.adminReview.status !== "LIBERADA") return null;
    const processingUnresolved = legacyProcessingUnresolved(current);
    const deferredConflict = processingUnresolved && await hasPendingXmlCandidate(tx, current.id);
    const recordingResult = processingUnresolved && (integrationRequest || manager?.role === "ADMIN") &&
      isLegacyProcessingResult(parsed.data.status, Object.keys(parsed.data));
    if (deferredConflict && !recordingResult) return null;
    const execution = current.workflowExecution;
    const reportedInconsistency = recordingResult && payloadToSave.status === "DADOS_INCONSISTENTES";
    if (execution?.status === "COMPLETED" && payloadToSave.status && payloadToSave.status !== current.status &&
      payloadToSave.status !== "PROCESSADO" && !reportedInconsistency) return null;
    if (execution && reportedInconsistency && !await reopenInconsistentWorkflow(tx, execution)) return null;
    const invoice = await tx.invoice.update({ where: { id: targetInvoiceId }, data: dataToUpdate });
    if (deferredConflict) await holdFiscalInvoice(tx, invoice.id, "CONFLITO_XML", manager);

    if (invoice.status === "APROVADO" && serviceEvaluation) {
      await tx.serviceEvaluation.upsert({
        where: { invoiceId: invoice.id },
        update: {
          rating: serviceEvaluation.rating,
          comment: serviceEvaluation.comment,
          riskLevel: serviceEvaluation.riskLevel,
          managerId: manager?.id ?? "integracao-delphi",
          managerName: manager?.nome ?? "Integração Delphi",
          managerEmail: manager?.email ?? "integracao@delphi.local",
          qualifica: serviceEvaluation.qualifica === undefined ? null : serviceEvaluation.qualifica === "SIM"
        },
        create: {
          invoiceId: invoice.id,
          rating: serviceEvaluation.rating,
          comment: serviceEvaluation.comment,
          riskLevel: serviceEvaluation.riskLevel,
          managerId: manager?.id ?? "integracao-delphi",
          managerName: manager?.nome ?? "Integração Delphi",
          managerEmail: manager?.email ?? "integracao@delphi.local",
          qualifica: serviceEvaluation.qualifica === undefined ? null : serviceEvaluation.qualifica === "SIM"
        }
      });
    }

    await tx.noteStatusHistory.create({ data: { invoiceId: invoice.id, actorId: manager?.id, actorName: manager?.nome ?? "Integração Delphi", actorEmail: manager?.email ?? "integracao@delphi.local", previousStatus: existing.status, newStatus: invoice.status, reason } });
    const actorName = manager?.nome ?? "Integração Delphi";
    const actionType = existing.status !== invoice.status ? "STATUS_CHANGED" : "NOTE_UPDATED";
    const actionDescription = isChangingApprovedStatus && invoice.status === "AGUARDANDO_APROVACAO" ? `${actorName} cancelou a aprovação da nota`
      : isChangingApprovedStatus ? `${actorName} alterou uma nota aprovada para ${invoice.status.replaceAll("_", " ")}`
      : invoice.status === "APROVADO" ? `${actorName} aprovou a nota e registrou a avaliação do serviço`
      : invoice.status === "RECUSADO" ? `${actorName} recusou a nota`
      : existing.status !== invoice.status ? `${actorName} alterou o status da nota` : `${actorName} atualizou os dados da nota`;
    await tx.noteAuditLog.create({ data: { invoiceId: invoice.id, actorId: manager?.id, actorName, actorEmail: manager?.email ?? "integracao@delphi.local", actionType, actionDescription, previousStatus: existing.status, newStatus: invoice.status, reason, comment: serviceEvaluation ? `Avaliação ${serviceEvaluation.rating}/5 | Risco ${serviceEvaluation.riskLevel} | Qualifica: ${serviceEvaluation.qualifica === "SIM" ? "Sim" : "Não"}` : undefined, beforeData: JSON.parse(JSON.stringify(existing)), afterData: JSON.parse(JSON.stringify(invoice)) } });
    return { invoice, notifyReopened: Boolean(execution && reportedInconsistency && !deferredConflict) };
  }, payloadToSave.status === "APROVADO" ? approvalTransactionOptions : undefined);

  if (!result) return NextResponse.json({ error: "A nota mudou ou está em um workflow. Atualize a página." }, { status: 409 });
  const { invoice: updated, notifyReopened } = result;
  if (notifyReopened) {
    try { await processWorkflowNotifications(); } catch { /* O aviso permanece pendente para processamento. */ }
  }

  if (reapprovedFromError) {
    const invoiceWithContacts = await prisma.invoice.findUnique({
      where: { id: updated.id },
      include: {
        fornecedor: {
          include: {
            notificationConfig: true,
            managerSuppliers: {
              include: {
                manager: { select: { email: true } }
              }
            }
          }
        }
      }
    });

    if (invoiceWithContacts?.fornecedor) {
      const recipients = Array.from(
        new Set([
          ...invoiceWithContacts.fornecedor.managerSuppliers.map((ms) => ms.manager.email),
          ...(invoiceWithContacts.fornecedor.notificationConfig?.emailsExtras ?? [])
        ].filter(Boolean))
      );

      if (recipients.length) {
        await sendApprovalRequestEmail({
          invoiceNumber: invoiceWithContacts.numeroNota,
          codigoIdentificador: invoiceWithContacts.codigoIdentificador,
          supplierName: invoiceWithContacts.fornecedor.nome,
          recipients,
          invoiceId: invoiceWithContacts.id,
          extraMessage: "Nota reprovada por erro de processamento e reenviada para aprovação."
        });
      }
    }
  }

  if (includeXml) {
    return NextResponse.json(updated);
  }

  return NextResponse.json(serializeInvoiceResponse(updated, includeXml));
}

