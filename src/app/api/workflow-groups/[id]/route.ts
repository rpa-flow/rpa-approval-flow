import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { getSessionManager } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const schema = z.object({ name: z.string().trim().min(1).max(120), active: z.boolean(), memberIds: z.array(z.string().min(1)).max(200) }).strict().superRefine((data, ctx) => {
  if (new Set(data.memberIds).size !== data.memberIds.length) ctx.addIssue({ code: "custom", path: ["memberIds"], message: "Há membros duplicados." });
});

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const manager = await getSessionManager();
  if (!manager) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (manager.role !== "ADMIN") return NextResponse.json({ error: "Somente ADMIN pode manter grupos." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "JSON inválido." }, { status: 400 }); }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Grupo inválido.", details: parsed.error.flatten() }, { status: 400 });
  const ids = [...new Set(parsed.data.memberIds)];
  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ApprovalGroup" WHERE id = ${params.id} FOR UPDATE`;
      const current = await tx.approvalGroup.findUnique({ where: { id: params.id }, include: { members: { select: { managerId: true } } } });
      if (!current) return null;
      const beforeIds = current.members.map((member) => member.managerId).sort();
      const afterIds = [...ids].sort();
      const existingIds = new Set(beforeIds);
      const validMembers = await tx.manager.findMany({ where: { id: { in: afterIds }, role: { in: ["ADMIN", "GESTOR"] } }, select: { id: true, ativo: true } });
      if (validMembers.length !== afterIds.length || validMembers.some((member) => !member.ativo && !existingIds.has(member.id))) throw new Error("INVALID_MEMBERS");
      const removedIds = beforeIds.filter((id) => !afterIds.includes(id));
      await tx.approvalGroup.update({ where: { id: current.id }, data: { name: parsed.data.name, active: parsed.data.active } });
      if (removedIds.length) await tx.approvalGroupMember.deleteMany({ where: { groupId: current.id, managerId: { in: removedIds } } });
      const newIds = afterIds.filter((id) => !existingIds.has(id));
      if (newIds.length) await tx.approvalGroupMember.createMany({ data: newIds.map((managerId) => ({ groupId: current.id, managerId })) });
      const updated = await tx.approvalGroup.findUniqueOrThrow({ where: { id: current.id }, include: { members: { orderBy: { manager: { nome: "asc" } }, include: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } } } } });
      await tx.approvalGroupAudit.create({ data: { groupId: current.id, actorId: manager.id, actorName: manager.nome, action: "UPDATED", beforeData: { name: current.name, active: current.active, memberIds: beforeIds }, afterData: { name: updated.name, active: updated.active, memberIds: afterIds } } });
      return updated;
    });
    if (!result) return NextResponse.json({ error: "Grupo não encontrado." }, { status: 404 });
    return NextResponse.json({ group: result });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_MEMBERS") return NextResponse.json({ error: "Novos membros devem ser usuários ativos com perfil GESTOR ou ADMIN; mantenha ou remova os membros inativos já cadastrados." }, { status: 400 });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return NextResponse.json({ error: "Já existe um grupo com esse nome." }, { status: 409 });
    console.error("[workflow-groups] Falha ao atualizar grupo", error);
    return NextResponse.json({ error: "Não foi possível atualizar o grupo." }, { status: 500 });
  }
}

