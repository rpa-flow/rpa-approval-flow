import { approvalTransactionOptions, invalidApproval, withApprovalDiagnostics } from "@/lib/approval-response";
import { createHash } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getSessionManager } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isPaymentDateKeyAllowed, paymentDateAtSaoPauloNoon, utcDateKey } from "@/lib/payment-date";
import { processWorkflowNotifications } from "@/lib/workflow/notifications";
import { createWorkflowStepAssignments, resolveGroupAssignees, resolveStepAssignees } from "@/lib/workflow/assignees";
import { fiscalWorkflowProblem } from "@/lib/workflow/fiscal-eligibility";

const fieldsSchema = z.object({
  ordemCompra: z.string().trim().regex(/^\d+$/).max(120).nullable().optional(),
  ocContrato: z.string().trim().regex(/^\d+$/).max(120).nullable().optional(),
  numeroParcelas: z.number().int().min(1).optional(),
  dataPagamento: z.string().datetime().nullable().optional(),
  observacaoValidacao: z.string().max(500).nullable().optional(),
  serviceEvaluation: z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(1000).optional(), riskLevel: z.enum(["BAIXO", "MEDIO", "ALTO"]), qualifica: z.enum(["SIM", "NAO"]).optional() }).strict().optional()
}).strict();
const bodySchema = z.object({ executionId: z.string().min(1).optional(), revision: z.number().int().positive(), idempotencyKey: z.string().min(1).max(120), nextGroupId: z.string().min(1).optional(), fields: fieldsSchema }).strict();

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  return withApprovalDiagnostics("etapa", () => handlePOST(request, { params }));
}

async function handlePOST(request: NextRequest, { params }: { params: { id: string } }) {
  const manager = await getSessionManager();
  if (!manager) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return invalidApproval(parsed.error);
  const input = parsed.data;
  const payloadHash = createHash("sha256").update(JSON.stringify(input.nextGroupId === undefined ? { revision: input.revision, fields: input.fields } : { revision: input.revision, fields: input.fields, nextGroupId: input.nextGroupId })).digest("hex");
  {
    const outcome = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${params.id} FOR UPDATE`;
      const invoice = await tx.invoice.findUnique({
        where: { id: params.id },
        select: {
          id: true, documentType: true, fornecedorId: true, status: true,
          processada: true, statusProcessamento: true,
          ordemCompra: true, ocContrato: true, numeroParcelas: true,
          observacaoValidacao: true, dataPagamento: true, serviceEvaluation: true,
          adminReview: { select: { status: true } },
          workflowExecution: {
            select: {
              id: true, status: true, revision: true, versionId: true,
              tasks: {
                where: { completedAt: null },
                select: {
                  managerId: true, stepId: true,
                  step: {
                    select: {
                      versionId: true, name: true, position: true, requiresPurchaseOrder: true,
                      fields: { select: { fieldKey: true, mode: true, required: true } },
                      allowedNextGroups: { select: { group: { select: { id: true, name: true, active: true } } } }
                    }
                  }
                }
              }
            }
          }
        }
      });
      if (!invoice?.workflowExecution) return { code: 404, reason: "SEM_FLUXO", error: "Workflow não encontrado." };
      const execution = invoice.workflowExecution;
      const fiscal = invoice.documentType === "NFE" || invoice.documentType === "CTE";
      const needsCycleId = fiscal || (!input.executionId && await tx.invoiceWorkflow.count({ where: { invoiceId: invoice.id } }) > 1);
      if ((needsCycleId || input.executionId) && input.executionId !== execution.id) return { code: 409, reason: "CICLO_ALTERADO", error: "O ciclo mudou. Atualize a nota." };
      const previous = await tx.workflowCommand.findUnique({ where: { executionId_idempotencyKey: { executionId: execution.id, idempotencyKey: input.idempotencyKey } } });
      if (previous) {
        if (previous.actorId !== manager.id || previous.payloadHash !== payloadHash || previous.action !== "COMPLETE") return { code: 409, reason: "OPERACAO_REUTILIZADA", error: "Chave de operação já usada com outros dados." };
        return { code: 200, result: previous.result };
      }
      if (execution.status !== "ACTIVE" || execution.revision !== input.revision || !execution.tasks.length) return { code: 409, reason: "ETAPA_ALTERADA", error: "A etapa mudou. Atualize a nota." };
      const task = execution.tasks.find((candidate) => candidate.managerId === manager.id);
      if (!task || task.step.versionId !== execution.versionId || !manager.ativo || manager.role === "FORNECEDOR" || execution.tasks.some((candidate) => candidate.stepId !== task.stepId)) return { code: 403, reason: "RESPONSAVEL", error: "Somente um responsável atual pode concluir esta etapa." };
      if (invoice.adminReview && invoice.adminReview.status !== "LIBERADA") return { code: 409, reason: "REVISAO_ADMIN", error: "Nota retida para revisão administrativa." };
      if (fiscal) {
        const problem = await fiscalWorkflowProblem(tx, invoice.id);
        if (problem) return { code: 409, reason: "FISCAL", error: problem };
      }
      const next = await tx.approvalWorkflowStep.findFirst({
        where: { versionId: execution.versionId, position: { gt: task.step.position } },
        orderBy: { position: "asc" },
        select: {
          id: true, name: true, responsibilityMode: true,
          responsibleManagers: {
            select: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } }
          }
        }
      });
      const isReopenedInconsistentLastStep = invoice.status === "DADOS_INCONSISTENTES"
        && invoice.processada
        && invoice.statusProcessamento === "ERRO"
        && !next;
      const isPendingApproval = invoice.status === "AGUARDANDO_APROVACAO" && !invoice.processada && invoice.statusProcessamento === "PENDENTE";
      if (!isPendingApproval && !isReopenedInconsistentLastStep) return { code: 409, reason: "SITUACAO", error: "A situação da nota não permite concluir a etapa." };
      const policies = new Map(task.step.fields.map((field) => [field.fieldKey, field]));
      for (const key of Object.keys(input.fields)) if (policies.get(key)?.mode !== "EDITABLE") return { code: 403, reason: "CAMPO_BLOQUEADO", error: `O campo ${key} não pode ser alterado nesta etapa.` };
      const data: Prisma.InvoiceUpdateInput = {};
      const { serviceEvaluation, dataPagamento, ...otherFields } = input.fields;
      Object.assign(data, otherFields);
      if (dataPagamento !== undefined) data.dataPagamento = dataPagamento === null ? null : paymentDateAtSaoPauloNoon(utcDateKey(new Date(dataPagamento)));
      const values = { ...invoice, ...otherFields, dataPagamento: data.dataPagamento === undefined ? invoice.dataPagamento : data.dataPagamento as Date | null };
      for (const field of task.step.fields.filter((item) => item.required)) {
        const value = field.fieldKey === "serviceEvaluation" ? serviceEvaluation : values[field.fieldKey as keyof typeof values];
        if (value === null || value === undefined || value === "") return { code: 400, reason: "CAMPO_OBRIGATORIO", error: `Preencha o campo obrigatório: ${field.fieldKey}.` };
      }
      if (task.step.requiresPurchaseOrder && !values.ordemCompra?.trim() && !values.ocContrato?.trim()) return { code: 400, reason: "ORDEM", error: "Informe ordem de compra ou contrato." };
      const allowedGroups = task.step.allowedNextGroups;
      if (allowedGroups.length && (!input.nextGroupId || !allowedGroups.some(({ group }) => group.id === input.nextGroupId && group.active))) return { code: 400, reason: "GRUPO_OBRIGATORIO", error: "Escolha um grupo ativo permitido para a próxima etapa." };
      if (!allowedGroups.length && input.nextGroupId) return { code: 400, reason: "GRUPO_INDEVIDO", error: "Esta etapa não permite escolher grupo para o próximo encaminhamento." };
      const chosenGroup = input.nextGroupId ? allowedGroups.find(({ group }) => group.id === input.nextGroupId)?.group : null;
      if (chosenGroup) await tx.$queryRaw`SELECT id FROM "ApprovalGroup" WHERE id = ${chosenGroup.id} FOR UPDATE`;
      const groupResolution = chosenGroup ? await resolveGroupAssignees(tx, chosenGroup.id) : null;
      const nextAssignees = !next ? [] : groupResolution ? groupResolution.assignees : await resolveStepAssignees(tx, next, invoice.fornecedorId);
      if (next && !nextAssignees.length) return { code: 409, reason: "SEM_RESPONSAVEIS", error: groupResolution ? `O grupo ${groupResolution.group?.name ?? "selecionado"} não tem membros ativos elegíveis.` : `A próxima etapa (${next.name}) não tem responsáveis ativos para este fornecedor.` };
      const now = new Date();
      if (!next && !fiscal) {
        if (!values.ordemCompra?.trim() && !values.ocContrato?.trim()) return { code: 400, reason: "ORDEM", error: "Informe ordem de compra ou contrato." };
        if (!values.dataPagamento || !isPaymentDateKeyAllowed(utcDateKey(values.dataPagamento), now)) return { code: 400, reason: "DATA_PAGAMENTO", error: "A data de pagamento não é válida para a aprovação final." };
        if (!serviceEvaluation && !invoice.serviceEvaluation) return { code: 400, reason: "AVALIACAO", error: "A avaliação do serviço é obrigatória." };
        Object.assign(data, { status: "APROVADO", processada: false, statusProcessamento: "PROCESSANDO", dataValidacao: now, responsavelValidacao: manager.nome, tentativasNotificacao: 0, ultimoLembreteEm: null });
      }
      if (!next && fiscal) Object.assign(data, { status: "APROVADO", dataValidacao: now, responsavelValidacao: manager.nome });
      const changed = await tx.invoiceWorkflow.updateMany({ where: { id: execution.id, status: "ACTIVE", revision: input.revision }, data: { revision: { increment: 1 }, ...(next ? {} : { status: "COMPLETED", completedAt: now }) } });
      if (!changed.count) return { code: 409, reason: "ETAPA_ALTERADA", error: "A etapa mudou. Atualize a nota." };
      await tx.invoice.update({ where: { id: invoice.id }, data, select: { id: true } });
      if (serviceEvaluation) {
        const evaluationData = { ...serviceEvaluation, comment: serviceEvaluation.comment?.trim() || invoice.serviceEvaluation?.comment || "Avaliação registrada", qualifica: serviceEvaluation.qualifica === undefined ? null : serviceEvaluation.qualifica === "SIM", managerId: manager.id, managerName: manager.nome, managerEmail: manager.email };
        await tx.serviceEvaluation.upsert({ select: { id: true }, where: { invoiceId: invoice.id }, create: { invoiceId: invoice.id, ...evaluationData }, update: evaluationData });
      }
      await tx.invoiceWorkflowTask.updateMany({ where: { executionId: execution.id, stepId: task.stepId, completedAt: null }, data: { completedAt: now } });
      let nextTaskId: string | null = null;
      if (next) {
        const nextTasks = await createWorkflowStepAssignments(tx, { executionId: execution.id, invoiceId: invoice.id, stepId: next.id, assignees: nextAssignees, assignmentGroup: groupResolution?.group ? { id: groupResolution.group.id, name: groupResolution.group.name } : null, assignmentRevision: input.revision + 1 });
        nextTaskId = nextTasks[0]?.id ?? null;
      } else {
        await tx.noteStatusHistory.create({ select: { id: true }, data: { invoiceId: invoice.id, actorId: manager.id, actorName: manager.nome, actorEmail: manager.email, previousStatus: invoice.status, newStatus: "APROVADO" } });
      }
      const result = { executionId: execution.id, revision: input.revision + 1, completed: !next, nextTaskId };
      const beforeFields = Object.fromEntries(Object.keys(input.fields).map((key) => [key, key === "serviceEvaluation" ? invoice.serviceEvaluation : invoice[key as keyof typeof invoice]]));
      await tx.noteAuditLog.create({ select: { id: true }, data: { invoiceId: invoice.id, actorId: manager.id, actorName: manager.nome, actorEmail: manager.email, actionType: "WORKFLOW_STEP_COMPLETED", actionDescription: `Etapa ${task.step.name} concluída por ${manager.nome}`, previousStatus: invoice.status, newStatus: next ? invoice.status : "APROVADO", beforeData: JSON.parse(JSON.stringify({ stepId: task.stepId, assignedManagerIds: execution.tasks.map((item) => item.managerId), fields: beforeFields })) as Prisma.InputJsonValue, afterData: { ...result, fields: input.fields, ...(chosenGroup ? { nextGroup: { id: chosenGroup.id, name: chosenGroup.name }, assignedManagerIds: nextAssignees.map((item) => item.id) } : {}) } as Prisma.InputJsonValue } });
      await tx.workflowCommand.create({ select: { id: true }, data: { executionId: execution.id, idempotencyKey: input.idempotencyKey, actorId: manager.id, action: "COMPLETE", payloadHash, result } });
      return { code: 200, result };
    }, approvalTransactionOptions);
    if (outcome.code === 200 && outcome.result && typeof outcome.result === "object" && "nextTaskId" in outcome.result && outcome.result.nextTaskId) {
      try { await processWorkflowNotifications(); } catch { /* O envio pendente permanece registrado. */ }
    }
    return NextResponse.json(outcome.error ? { error: outcome.error, reason: outcome.reason } : outcome.result, { status: outcome.code });
  }
}
