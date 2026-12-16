import { prisma } from "@/lib/prisma";
import { createWorkflowStepAssignments, uniqueActiveWorkflowAssignees } from "@/lib/workflow/assignees";

type SyncGroupInput = {
  invoiceId: string;
  executionId: string;
  revision: number;
  status: "ACTIVE" | "BLOCKED";
  stepId: string;
  groupId: string;
  actor: { id: string; nome: string; email: string };
};

/** Reconcile only the still-current group assignment; completed workflow steps are never reopened. */
export async function syncGroupAssignments(input: SyncGroupInput): Promise<"changed" | "unchanged" | "stale"> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${input.invoiceId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ApprovalGroup" WHERE id = ${input.groupId} FOR UPDATE`;
    const execution = await tx.invoiceWorkflow.findUnique({
      where: { id: input.executionId },
      include: { tasks: { where: { stepId: input.stepId, assignmentGroupId: input.groupId }, select: { managerId: true, completedAt: true, revokedAt: true } } }
    });
    if (!execution || execution.revision !== input.revision || execution.status !== input.status || execution.invoiceId !== input.invoiceId) return "stale";
    if (input.status === "ACTIVE" && !execution.tasks.some((task) => !task.completedAt)) return "stale";

    const group = await tx.approvalGroup.findUnique({
      where: { id: input.groupId },
      include: { members: { include: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } } } }
    });
    const assignees = group?.active ? uniqueActiveWorkflowAssignees(group.members.map(({ manager }) => manager)) : [];
    const desiredIds = new Set(assignees.map(({ id }) => id));
    const pending = execution.tasks.filter((task) => !task.completedAt);
    const pendingIds = new Set(pending.map(({ managerId }) => managerId));
    const removedIds = pending.filter(({ managerId }) => !desiredIds.has(managerId)).map(({ managerId }) => managerId);
    const completedIds = new Set(execution.tasks.filter((task) => task.completedAt && !task.revokedAt).map(({ managerId }) => managerId));
    const addedAssignees = (input.status === "BLOCKED" ? assignees : assignees.filter(({ id }) => !pendingIds.has(id))).filter(({ id }) => !completedIds.has(id));
    const eligiblePendingCount = pending.filter(({ managerId }) => desiredIds.has(managerId)).length + addedAssignees.length;
    const changed = input.status === "BLOCKED" ? addedAssignees.length > 0 : removedIds.length > 0 || addedAssignees.length > 0 || (pending.length > 0 && !group?.active);
    if (!changed) return "unchanged";

    const now = new Date();
    if (removedIds.length) await tx.invoiceWorkflowTask.updateMany({
      where: { executionId: input.executionId, stepId: input.stepId, assignmentGroupId: input.groupId, completedAt: null, managerId: { in: removedIds } },
      data: { completedAt: now, revokedAt: now }
    });
    const nextStatus = eligiblePendingCount > 0 ? "ACTIVE" : "BLOCKED";
    const updated = await tx.invoiceWorkflow.updateMany({
      where: { id: input.executionId, revision: input.revision, status: input.status },
      data: { status: nextStatus, revision: { increment: 1 } }
    });
    if (!updated.count) return "stale";
    if (addedAssignees.length) await createWorkflowStepAssignments(tx, {
      executionId: input.executionId,
      invoiceId: input.invoiceId,
      stepId: input.stepId,
      assignees: addedAssignees,
      assignmentGroup: { id: input.groupId, name: group!.name },
      assignmentRevision: input.revision + 1
    });
    await tx.noteAuditLog.create({ data: {
      invoiceId: input.invoiceId,
      actorId: input.actor.id,
      actorName: input.actor.nome,
      actorEmail: input.actor.email,
      actionType: "MANAGERS_SYNCED",
      actionDescription: nextStatus === "ACTIVE" ? "Membros da etapa por grupo sincronizados com a composição atual do grupo." : "Workflow bloqueado porque o grupo da etapa não tem membros ativos elegíveis.",
      beforeData: { executionId: input.executionId, stepId: input.stepId, groupId: input.groupId, managerIds: [...pendingIds] },
      afterData: { executionId: input.executionId, stepId: input.stepId, groupId: input.groupId, groupName: group?.name ?? null, managerIds: assignees.map(({ id }) => id), status: nextStatus }
    } });
    return "changed";
  });
}

