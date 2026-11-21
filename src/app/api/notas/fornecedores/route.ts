import { NextRequest, NextResponse } from "next/server";
import { getAllowedSupplierIds, getSessionManager } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

export async function GET(request: NextRequest) {
  const manager = await getSessionManager();
  if (!manager) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const search = request.nextUrl.searchParams.get("search")?.trim() ?? "";
  const selectedId = request.nextUrl.searchParams.get("selectedId");
  const page = Math.max(1, Number.parseInt(request.nextUrl.searchParams.get("page") ?? "1", 10) || 1);
  const digits = search.replace(/\D/g, "");
  const scope: Prisma.SupplierWhereInput = manager.role === "ADMIN"
    ? {}
    : manager.role === "FORNECEDOR"
      ? { invoices: { some: { criadoPorId: manager.id } } }
      : { id: { in: getAllowedSupplierIds(manager) } };
  const matches: Prisma.SupplierWhereInput = search.length >= 2 ? {
    OR: [
      { nome: { contains: search, mode: "insensitive" } },
      ...(digits.length >= 2 ? [{ cnpj: { contains: digits } }] : []),
      { codigoExterno: { contains: search, mode: "insensitive" } }
    ]
  } : {};
  const where: Prisma.SupplierWhereInput = {
      AND: [
        scope,
        ...(search.length >= 2 ? [matches] : []),
        ...(selectedId ? [{ id: selectedId }] : [])
      ]
    };
  const [items, total] = await Promise.all([
    prisma.supplier.findMany({
      where,
    select: { id: true, nome: true, cnpj: true, codigoExterno: true },
    orderBy: { nome: "asc" },
    skip: selectedId ? 0 : (page - 1) * 20,
    take: selectedId ? 1 : 20
    }),
    prisma.supplier.count({ where })
  ]);
  return NextResponse.json({ items, page, pageSize: 20, total, hasMore: page * 20 < total });
}
