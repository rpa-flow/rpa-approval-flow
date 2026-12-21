import { canAccessPostings } from "@/lib/posting-access";
import { contractCalendar, isContractOwner } from "@/lib/contract-access";
import { NextResponse } from "next/server";
import { getAllowedSupplierIds, getSessionManager } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const manager = await getSessionManager();

  if (!manager) {
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  const includeSuppliers = new URL(request.url).searchParams.get("includeSuppliers") !== "false";
  const isAdmin = manager.role === "ADMIN";
  const suppliers = includeSuppliers && (isAdmin || manager.managerSuppliers.length)
    ? await prisma.supplier.findMany({
        where: isAdmin ? {} : { id: { in: getAllowedSupplierIds(manager) } },
        select: { id: true, nome: true },
        orderBy: isAdmin ? { nome: "asc" } : undefined
      })
    : [];
  if (!isAdmin) suppliers.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));

  const donoContrato = isContractOwner(manager);
  let pagamentoContratoPendente = false;
  if (donoContrato) {
    const { month, showReminder } = contractCalendar();
    if (showReminder) {
      try {
        pagamentoContratoPendente = Boolean(await prisma.contractPayment.findFirst({
          where: { paidAt: null, month: { lte: month } }, select: { month: true }
        }));
      } catch {
        console.error("Falha ao consultar pendências do contrato.");
      }
    }
  }

  return NextResponse.json({
    authenticated: true,
    manager: {
      donoContrato,
      pagamentoContratoPendente,
      id: manager.id,
      nome: manager.nome,
      email: manager.email,
      role: manager.role,
      acessoLancamentos: canAccessPostings(manager),
      acessoRelatorios: manager.acessoRelatorios,
      suppliers: suppliers.map((supplier) => ({
        supplierId: supplier.id,
        supplierName: supplier.nome
      }))
    }
  });
}
