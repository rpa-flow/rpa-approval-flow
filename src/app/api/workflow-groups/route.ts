import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { getSessionManager } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const groupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  memberIds: z.array(z.string().min(1)).max(200)
}).strict().superRefine((data, ctx) => {
  if (new Set(data.memberIds).size !== data.memberIds.length) ctx.addIssue({ code: "custom", path: ["memberIds"], message: "Há membros duplicados." });
});

async function authorized() {
  const manager = await getSessionManager();
  if (!manager) return { manager: null, response: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };
  if (manager.role !== "ADMIN") return { manager: null, response: NextResponse.json({ error: "Somente ADMIN pode manter grupos." }, { status: 403 }) };
  return { manager, response: null };
}

export async function GET() {
  const auth = await authorized();
  if (auth.response) return auth.response;
  const groups = await prisma.approvalGroup.findMany({
    orderBy: [{ active: "desc" }, { name: "asc" }],
    include: { members: { orderBy: { manager: { nome: "asc" } }, include: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } } } }
  });
  return NextResponse.json({ groups });
}

export async function POST(request: NextRequest) {
  const auth = await authorized();
  if (auth.response || !auth.manager) return auth.response;
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  const parsed = groupSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Grupo inválido.", details: parsed.error.flatten() }, { status: 400 });
  const ids = [...new Set(parsed.data.memberIds)];
  const eligible = await prisma.manager.count({ where: { id: { in: ids }, ativo: true, role: { in: ["ADMIN", "GESTOR"] } } });
  if (eligible !== ids.length) return NextResponse.json({ error: "Todos os membros devem ser usuários ativos com perfil GESTOR ou ADMIN." }, { status: 400 });
  try {
    const group = await prisma.$transaction(async (tx) => {
      const created = await tx.approvalGroup.create({ data: { name: parsed.data.name, members: { create: ids.map((managerId) => ({ managerId })) } }, include: { members: { include: { manager: { select: { id: true, nome: true, email: true, role: true } } } } } });
      await tx.approvalGroupAudit.create({ data: { groupId: created.id, actorId: auth.manager!.id, actorName: auth.manager!.nome, action: "CREATED", afterData: { name: created.name, active: created.active, memberIds: ids } } });
      return created;
    });
    return NextResponse.json({ group }, { status: 201 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return NextResponse.json({ error: "Já existe um grupo com esse nome." }, { status: 409 });
    console.error("[workflow-groups] Falha ao criar grupo", error);
    return NextResponse.json({ error: "Não foi possível criar o grupo." }, { status: 500 });
  }
}

