import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getAllowedSupplierIds, getSessionManager } from "@/lib/auth";
import { buildInvoiceWhere } from "@/lib/invoice-query";
import { getPaginationMetadata, getPaginationParams } from "@/lib/pagination";
import { prisma } from "@/lib/prisma";
import { globalWorkflowTypes } from "@/lib/workflow/access";

function shouldIncludeXml(request: NextRequest) {
  return request.nextUrl.searchParams.get("includeXml") === "true";
}

export async function GET(request: NextRequest) {
  const manager = await getSessionManager();

  if (!manager) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const includeXml = shouldIncludeXml(request);
  const { page: requestedPage, pageSize } = getPaginationParams(request.nextUrl.searchParams);
  const globalAccess = manager.role === "GESTOR" ? await globalWorkflowTypes(manager.id) : [];
  const showMyApprovals = request.nextUrl.searchParams.get("myApprovals") === "true";
  const allNotesParams = new URLSearchParams(request.nextUrl.searchParams);
  allNotesParams.delete("myApprovals");
  const allNotesWhere = buildInvoiceWhere(manager, allNotesParams, globalAccess);
  const approvalParams = new URLSearchParams(allNotesParams);
  approvalParams.set("myApprovals", "true");
  const myApprovalsWhere = buildInvoiceWhere(manager, approvalParams, globalAccess);
  const supplierWhere: Prisma.SupplierWhereInput =
    manager.role === "ADMIN"
      ? {}
      : manager.role === "FORNECEDOR"
        ? { invoices: { some: { criadoPorId: manager.id } } }
        : { id: { in: getAllowedSupplierIds(manager) } };

  const managerWhere: Prisma.ManagerWhereInput =
    manager.role === "ADMIN"
      ? { ativo: true }
      : manager.role === "FORNECEDOR"
        ? { managerSuppliers: { some: { supplier: { invoices: { some: { criadoPorId: manager.id } } } } }, ativo: true }
        : { managerSuppliers: { some: { supplierId: { in: getAllowedSupplierIds(manager) } } }, ativo: true };

  const compact = request.nextUrl.searchParams.get("compact") === "true";
  const includeOptions = !compact && request.nextUrl.searchParams.get("includeOptions") !== "false";
  const [allNotesTotal, myApprovalsTotal, supplierOptions, managerOptions] = await Promise.all([
    compact && showMyApprovals ? undefined : prisma.invoice.count({ where: allNotesWhere }),
    compact && !showMyApprovals ? undefined : prisma.invoice.count({ where: myApprovalsWhere }),
    !includeOptions ? undefined : prisma.supplier.findMany({
      where: supplierWhere,
      select: { id: true, nome: true },
      orderBy: { nome: "asc" }
    }),
    !includeOptions ? undefined : prisma.manager.findMany({
      where: managerWhere,
      select: { id: true, nome: true },
      orderBy: { nome: "asc" },
      distinct: ["nome"]
    })
  ]);

  const total = (showMyApprovals ? myApprovalsTotal : allNotesTotal) ?? 0;
  const pagination = getPaginationMetadata(total, requestedPage, pageSize);
  const activeTaskSelect = { managerId: true, managerName: true, assignedAt: true, step: { select: { name: true, fields: { select: { fieldKey: true, mode: true } } } } } as const;
  const invoices = await prisma.invoice.findMany({
    where: showMyApprovals ? myApprovalsWhere : allNotesWhere,
    select: {
      id: true,
      codigoIdentificador: true,
      documentType: true,
      referenceValue: true, fiscalStatus: true, company: { select: { cnpj: true, displayName: true } },
      numeroNota: true,
      nDfse: true,
      fornecedorId: true,
      status: true,
      processada: true,
      statusProcessamento: true,
      dataAtualizacao: true,
      createdAt: true,
      tentativasNotificacao: true,
      ultimoLembreteEm: true,
      gestoresSincronizadosIds: true,
      xmlOriginal: includeXml,
      localEmissao: true,
      localPrestacao: true,
      municipioIncidencia: true,
      itemTributacaoNac: true,
      itemTributacaoMun: true,
      nbsDescricao: true,
      descricaoServico: true,
      dataProcessamento: true,
      dataEmissao: true,
      dataCompetencia: true,
      dataPagamento: true,
      ordemCompra: true,
      ocContrato: true,
      numeroParcelas: true,
      dataLancamentoDelphi: true,
      codigoDelphi: true,
      statusIntegracaoDelphi: true,
      situacaoNotaFiscal: true,
      responsavelValidacao: true,
      dataValidacao: true,
      observacaoValidacao: true,
      prestadorCnpj: true,
      prestadorNome: true,
      prestadorEmail: true,
      tomadorCnpj: true,
      tomadorNome: true,
      tomadorEmail: true,
      valorBaseCalculo: true,
      valorIssqn: true,
      valorTotalRetido: true,
      valorLiquido: true,
      valorServico: true,
      aliquota: true,
      criadoPorId: true,
      adminReview: { select: { status: true, motivos: true, valorConfirmado: true } },
      workflowExecution: { select: { id: true, revision: true, status: true, tasks: { where: { completedAt: null, revokedAt: null }, select: activeTaskSelect, orderBy: { assignedAt: "asc" } } } },
      fornecedor: {
        select: {
          id: true,
          nome: true,
          cnpj: true,
          codigoExterno: true,
          managerSuppliers: {
            select: {
              manager: {
                select: { nome: true }
              }
            }
          }
        }
      }
    },
    orderBy: showMyApprovals
      ? [{ dataAtualizacao: "asc" }, { id: "asc" }]
      : [{ dataAtualizacao: "desc" }, { dataEmissao: "desc" }],
    skip: (pagination.page - 1) * pageSize,
    take: pageSize
  });


  const companyCnpjs = Array.from(new Set(invoices
    .filter((invoice) => invoice.company?.displayName == null)
    .map((invoice) => invoice.tomadorCnpj)
    .filter((cnpj): cnpj is string => Boolean(cnpj))));
  const companies = companyCnpjs.length
    ? await prisma.company.findMany({
      where: { cnpj: { in: companyCnpjs }, active: true },
      select: { cnpj: true, displayName: true }
    })
    : [];
  const companiesByCnpj = new Map(companies.map((company) => [company.cnpj, company]));

  return NextResponse.json(
    {
      items: invoices.map((invoice) => {
        const company = invoice.tomadorCnpj ? companiesByCnpj.get(invoice.tomadorCnpj) : undefined;
        const { adminReview, company: linkedCompany, ...invoiceFields } = invoice;
        const invoiceWithCompany = {
          ...invoiceFields,
          adminReview,
          valorParaAprovacao: adminReview?.status === "LIBERADA" && adminReview.valorConfirmado !== null
            ? Number(adminReview.valorConfirmado)
            : invoice.documentType && invoice.documentType !== "NFSE" ? invoice.referenceValue?.toNumber() ?? null : Number(invoice.valorServico ?? invoice.valorLiquido ?? invoice.valorBaseCalculo ?? 0),
          origemValorParaAprovacao: adminReview?.status === "LIBERADA" && adminReview.valorConfirmado !== null
            ? "VALIDACAO_ADMINISTRATIVA"
            : "XML",
          empresa: {
            cnpj: linkedCompany?.cnpj ?? invoice.tomadorCnpj,
            nomeExibicao: linkedCompany?.displayName ?? company?.displayName ?? null
          }
        };

        if (includeXml) return invoiceWithCompany;
        const { xmlOriginal, ...rest } = invoiceWithCompany;
        return rest;
      }),
      pagination,
      allNotesTotal,
      myApprovalsTotal,
      supplierOptions,
      managerOptions
    }
  );
}

