import type { Prisma } from "@prisma/client";

export type WorkflowAssignee = { id: string; nome: string; email: string; ativo: boolean; role: string };
export type AssignableWorkflowStep = {
  id: string;
  name: string;
  responsibilityMode: "SUPPLIER_MANAGERS" | "SELECTED_USERS";
  responsibleManagers: Array<{ manager: WorkflowAssignee }>;
};

export function uniqueActiveWorkflowAssignees(candidates: WorkflowAssignee[]): WorkflowAssignee[] {
  const unique = new Map<string, WorkflowAssignee>();
  for (const candidate of candidates) {
    if (candidate.ativo && (candidate.role === "ADMIN" || candidate.role === "GESTOR")) unique.set(candidate.id, candidate);
  }
  return [...unique.values()];
}

/** Resolve the immutable user list or the supplier-linked managers at assignment time. */
export async function resolveStepAssignees(tx: Prisma.TransactionClient, step: AssignableWorkflowStep, supplierId: string | null): Promise<WorkflowAssignee[]> {
  if (!supplierId) return [];
  const candidates = step.responsibilityMode === "SELECTED_USERS"
    ? step.responsibleManagers.map(({ manager }) => manager)
    : (await tx.managerSupplier.findMany({
      where: { supplierId, manager: { ativo: true, role: { in: ["GESTOR", "ADMIN"] } } },
      select: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } }
    })).map(({ manager }) => manager);

  return uniqueActiveWorkflowAssignees(candidates);
}

export async function resolveGroupAssignees(tx: Prisma.TransactionClient, groupId: string) {
  const group = await tx.approvalGroup.findUnique({
    where: { id: groupId },
    include: { members: { include: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } } } }
  });
  if (!group?.active) return { group: null, assignees: [] as WorkflowAssignee[] };
  return { group, assignees: uniqueActiveWorkflowAssignees(group.members.map(({ manager }) => manager)) };
}

export async function createWorkflowStepAssignments(tx: Prisma.TransactionClient, input: {
  executionId: string;
  invoiceId: string;
  stepId: string;
  assignees: WorkflowAssignee[];
  assignmentGroup?: { id: string; name: string } | null;
  assignmentRevision?: number;
}) {
  if (!input.assignees.length) return [];
  const assignedAt = new Date();
  const rows = input.assignees.map(assignee => ({
    executionId: input.executionId, stepId: input.stepId, managerId: assignee.id,
    managerName: assignee.nome, managerEmail: assignee.email, assignedAt,
    pushPending: Boolean(process.env.WEB_PUSH_PRIVATE_KEY), completedAt: null, revokedAt: null,
    assignmentGroupId: input.assignmentGroup?.id ?? null,
    assignmentGroupName: input.assignmentGroup?.name ?? null
  }));
  const select = { id: true, managerId: true, managerEmail: true };
  // A sincronização de grupos pode reativar uma tarefa já existente.
  const tasks = input.assignmentGroup
    ? await Promise.all(rows.map(row => {
        const { executionId, stepId, managerId, ...update } = row;
        return tx.invoiceWorkflowTask.upsert({
          where: { executionId_stepId_managerId: { executionId, stepId, managerId } },
          create: row, update, select
        });
      }))
    : await tx.invoiceWorkflowTask.createManyAndReturn({ data: rows, select });

  await tx.workflowNotification.createMany({
    data: tasks.map(task => ({
      taskId: task.id,
      deduplicationKey: input.assignmentGroup && input.assignmentRevision !== undefined
        ? `assignment:${task.id}:group:${input.assignmentRevision}`
        : `assignment:${task.id}`,
      recipient: task.managerEmail,
      payload: { invoiceId: input.invoiceId, executionId: input.executionId, stepId: input.stepId }
    }))
  });
  // O banco não garante a ordem do RETURNING. nextTaskId deve continuar sendo o primeiro responsável.
  const byManager = new Map(tasks.map(task => [task.managerId, task]));
  return rows.map(row => byManager.get(row.managerId)!);
}
