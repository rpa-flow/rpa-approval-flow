import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionManager } from "@/lib/auth";
import { canAccessPostings } from "@/lib/posting-access";
import { prisma } from "@/lib/prisma";
import { supplierSchema } from "@/lib/validations";

const schema = z.object({
  invoiceId: z.string().min(1),
  supplierId: z.string().min(1),
  previousCode: z.string().nullable(),
  codigoExterno: supplierSchema.shape.codigoExterno.unwrap()
}).strict();

export async function PATCH(request: Request) {
  const manager = await getSessionManager();
  if (!canAccessPostings(manager)) {
    return NextResponse.json({ error: "Acesso restrito ao SA." }, { status: manager ? 403 : 401 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Informe um código externo de até 120 caracteres." }, { status: 400 });
  }

  const { invoiceId, supplierId, previousCode, codigoExterno } = parsed.data;
  try {
    const result = await prisma.supplier.updateMany({
      where: {
        id: supplierId,
        codigoExterno: previousCode,
        invoices: { some: { id: invoiceId, status: "APROVADO" } }
      },
      data: { codigoExterno }
    });
    if (!result.count) {
      return NextResponse.json({ error: "A nota ou o fornecedor mudou. Atualize a lista e tente novamente." }, { status: 409 });
    }
    return NextResponse.json({ codigoExterno });
  } catch {
    return NextResponse.json({ error: "Não foi possível salvar o código externo." }, { status: 500 });
  }
}
