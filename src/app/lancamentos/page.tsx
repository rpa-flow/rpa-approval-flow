import { notFound, redirect } from "next/navigation";
import { getSessionManager } from "@/lib/auth";
import { canAccessPostings } from "@/lib/posting-access";
import { prisma } from "@/lib/prisma";
import { MainHeader } from "@/app/components/main-header";
import { AppLayout } from "@/components/ui-kit";
import { PostingTable } from "./posting-table";

export const dynamic = "force-dynamic";

type Row = {
  lastApprover: { id: string; nome: string; email: string } | null;
  id: string;
  dataPagamento: Date | null;
  dataEmissao: Date | null;
  supplierId: string;
  supplierName: string;
  supplierCnpj: string | null;
  codigoExterno: string | null;
  serie: string | null;
  numeroNota: string;
  valorTotalRetido: string | null;
  valorLiquido: string | null;
  valorServico: string | null;
  municipioIncidencia: string | null;
  prestadorCnpj: string | null;
  ocContrato: string | null;
  ordemCompra: string | null;
  tomadorCnpj: string | null;
  empresa: string | null;
  codigoDelphi: string | null;
  dataAtualizacao: Date;
  documentType: string | null;
  workflow: string | null;
};

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const date = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });

export default async function PostingsPage() {
  const manager = await getSessionManager();
  if (!manager) redirect("/login?redirect=/lancamentos");
  if (!canAccessPostings(manager)) notFound();

  const rows = await prisma.$queryRaw<Row[]>`
    SELECT (
      SELECT json_build_object('id', m.id, 'nome', m.nome, 'email', m.email)
      FROM public."Manager" m
      WHERE m.ativo AND m.role IN ('ADMIN', 'GESTOR') AND m.id = (
        SELECT h."actorId"
        FROM public."NoteStatusHistory" h
        WHERE h."invoiceId" = i.id AND h."newStatus" = 'APROVADO'
          AND h."previousStatus" IS DISTINCT FROM 'APROVADO'
        ORDER BY h."createdAt" DESC, h.id DESC
        LIMIT 1
      )
    ) AS "lastApprover",
      s.id AS "supplierId", s.nome AS "supplierName", s.cnpj AS "supplierCnpj",
      i.id, i."dataPagamento", i."dataEmissao", s."codigoExterno",
      substring(i."xmlOriginal"::text FROM '<serie>([^<]+)</serie>') AS serie,
      i."numeroNota", i."valorTotalRetido"::text, i."valorLiquido"::text, i."valorServico"::text,
      i."prestadorCnpj", i."municipioIncidencia", i."ocContrato", i."ordemCompra",
      COALESCE(i."tomadorCnpj", c.cnpj) AS "tomadorCnpj",
      COALESCE(NULLIF(trim(c."displayName"), ''), NULLIF(trim(legacy."displayName"), ''),
               NULLIF(trim(i."tomadorNome"), '')) AS empresa,
      i."codigoDelphi", i."dataAtualizacao", i."documentType"::text, w.status::text AS workflow
    FROM public."Invoice" i
    JOIN public."Supplier" s ON i."fornecedorId" = s.id
    LEFT JOIN public."Company" c ON c.id = i."companyId"
    LEFT JOIN public."Company" legacy ON i."companyId" IS NULL AND legacy.cnpj = i."tomadorCnpj"
    LEFT JOIN public."InvoiceWorkflow" w ON w."currentInvoiceId" = i.id
    WHERE i.status = 'APROVADO'
    ORDER BY i."tomadorCnpj", i."dataPagamento", s."codigoExterno", i.id
    LIMIT 1000
  `;

  return <AppLayout>
    <MainHeader title="Lançamentos" subtitle="Notas aprovadas por tomador, pagamento e fornecedor" />
    <PostingTable rows={rows.map(row => ({
      id: row.id, numeroNota: row.numeroNota, codigoDelphi: row.codigoDelphi,
      lastApprover: row.lastApprover,
      supplier: { id: row.supplierId, name: row.supplierName, cnpj: row.supplierCnpj, code: row.codigoExterno },
      version: row.dataAtualizacao.toISOString(),
      completed: row.workflow === "COMPLETED",
      restricted: Boolean((row.documentType && row.documentType !== "NFSE") ||
        (row.workflow && row.workflow !== "COMPLETED")),
      tomadorCnpj: row.tomadorCnpj,
      cells: [
        row.empresa ?? "Empresa não informada", row.dataPagamento && date.format(row.dataPagamento), row.codigoExterno,
        row.numeroNota, row.serie, row.dataEmissao && date.format(row.dataEmissao),
        row.valorLiquido === null ? null : money.format(Number(row.valorLiquido)),
        row.valorServico === null ? null : money.format(Number(row.valorServico)),
        row.prestadorCnpj, row.municipioIncidencia,
        row.valorTotalRetido === null ? null : money.format(Number(row.valorTotalRetido)),
        row.ocContrato, row.ordemCompra, row.id
      ]
    }))} />
  </AppLayout>;
}
