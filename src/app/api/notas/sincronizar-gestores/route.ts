import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionManager } from "@/lib/auth";
import { invoicesAvailableForApproval, legacyInvoiceTypes } from "@/lib/invoice-admin-review-access";
import { sendApprovalRequestEmail } from "@/lib/email";
import { prisma } from "@/lib/prisma";
import { createWorkflowStepAssignments, resolveStepAssignees } from "@/lib/workflow/assignees";
import { syncGroupAssignments } from "@/lib/workflow/sync-group-assignments";
import { processWorkflowNotifications } from "@/lib/workflow/notifications";

const inputSchema = z.object({ cursor: z.string().min(1).optional() }).strict();
const BATCH_SIZE = 10;

function sameIds(left: string[], right: string[]) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export async function POST(request: NextRequest) {
  const manager = await getSessionManager();
  if (!manager) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (manager.role !== "ADMIN") return NextResponse.json({ error: "Apenas administradores podem sincronizar gestores." }, { status: 403 });

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Payload inválido." }, { status: 400 });
  }

  const parsed = inputSchema.safeParse(payload);
  if (!parsed.success) return NextResponse.json({ error: "Payload inválido.", details: parsed.error.flatten() }, { status: 400 });

  const invoices = await prisma.invoice.findMany({
    where: {
      AND: [
        invoicesAvailableForApproval(),
        { OR: [legacyInvoiceTypes, { workflowExecution: { is: { status: { in: ["ACTIVE", "BLOCKED"] } } } }] },
        { status: "AGUARDANDO_APROVACAO", processada: false, statusProcessamento: "PENDENTE" },
        ...(parsed.data.cursor ? [{ id: { gt: parsed.data.cursor } }] : [])
      ]
    },
    orderBy: { id: "asc" },
    take: BATCH_SIZE + 1,
    select: {
      id: true,
      numeroNota: true,
      codigoIdentificador: true,
      status: true,
      gestoresSincronizadosIds: true,
      workflowExecution: {
        select: {
          id: true,
          revision: true,
          status: true,
          tasks: { select: { id: true, stepId: true, managerId: true, managerName: true, managerEmail: true, assignmentGroupId: true, revokedAt: true, completedAt: true, step: { select: { name: true, responsibilityMode: true, position: true } } } },
          version: { select: { steps: { orderBy: { position: "asc" }, take: 1, select: { id: true, name: true, responsibilityMode: true, responsibleManagers: { select: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } } } } } } }
        }
      },
      fornecedor: {
        select: {
          id: true,
          nome: true,
          managerSuppliers: {
            where: { manager: { role: { in: ["GESTOR", "ADMIN"] }, ativo: true } },
            select: { manager: { select: { id: true, nome: true, email: true, ativo: true, role: true } } }
          }
        }
      }
    }
  });

  const hasMore = invoices.length > BATCH_SIZE;
  const batch = invoices.slice(0, BATCH_SIZE);
  const supplierResults = new Map<string, { supplierId: string; supplierName: string; notesFound: number; changed: number; emailsSent: number; failures: number; skippedNoRecipients: number; unchanged: number }>();
  let emailsSent = 0;
  let failures = 0;
  let skippedNoRecipients = 0;
  let changed = 0;
  let unchanged = 0;

  for (const invoice of batch) {
    const execution = invoice.workflowExecution;
    const pendingGroupTask = execution?.tasks.find((task) => !task.completedAt && task.assignmentGroupId);
    // A blocked group can regain members after its last pending task was revoked.
    let groupTask = pendingGroupTask;
    if (!groupTask && execution?.status === "BLOCKED") {
      const lastPosition = execution.tasks.reduce((max, task) => Math.max(max, task.step.position), 0);
      groupTask = execution.tasks.find((task) => task.step.position === lastPosition && task.revokedAt && task.assignmentGroupId);
    }
    if (execution && groupTask?.assignmentGroupId && (execution.status === "ACTIVE" || execution.status === "BLOCKED")) {
      const result = await syncGroupAssignments({ invoiceId: invoice.id, executionId: execution.id, revision: execution.revision, status: execution.status, stepId: groupTask.stepId, groupId: groupTask.assignmentGroupId, actor: manager });
      if (result === "changed") {
        changed += 1;
        try { await processWorkflowNotifications(); } catch { /* Os avisos permanecem pendentes. */ }
      } else unchanged += 1;
      continue;
    }
    if (!invoice.fornecedor) continue;
    const supplierResult = supplierResults.get(invoice.fornecedor.id) ?? {
      supplierId: invoice.fornecedor.id,
      supplierName: invoice.fornecedor.nome,
      notesFound: 0,
      changed: 0,
      emailsSent: 0,
      failures: 0,
      skippedNoRecipients: 0,
      unchanged: 0
    };
    supplierResult.notesFound += 1;

    const currentWorkflowManagerIds = invoice.fornecedor.managerSuppliers.map((link) => link.manager.id).sort();
    const currentManagerIds = invoice.fornecedor.managerSuppliers.filter((link) => link.manager.role === "GESTOR").map((link) => link.manager.id).sort();
    const previousManagerIds = [...invoice.gestoresSincronizadosIds].sort();
    const pendingTasks = execution?.tasks.filter((task) => !task.completedAt) ?? [];

    if (execution?.status === "BLOCKED" && execution.tasks.length === 0) {
      const firstStep = execution.version.steps[0];
      const assignees = firstStep
        ? await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoice.id} FOR UPDATE`;
            const currentExecution = await tx.invoiceWorkflow.findUnique({
              where: { id: execution.id },
              include: { tasks: true }
            });
            if (!currentExecution || currentExecution.status !== "BLOCKED" || currentExecution.tasks.length > 0) return "changed" as const;
            const currentAssignees = await resolveStepAssignees(tx, firstStep, invoice.fornecedor!.id);
            if (!currentAssignees.length) return "no-assignees" as const;
            const resumed = await tx.invoiceWorkflow.updateMany({
              where: { id: currentExecution.id, status: "BLOCKED", revision: currentExecution.revision },
              data: { status: "ACTIVE", revision: { increment: 1 } }
            });
            if (!resumed.count) return "changed" as const;
            await createWorkflowStepAssignments(tx, {
              executionId: currentExecution.id,
              invoiceId: invoice.id,
              stepId: firstStep.id,
              assignees: currentAssignees
            });
            await tx.invoice.update({ where: { id: invoice.id }, data: { gestoresSincronizadosIds: currentManagerIds } });
            await tx.noteAuditLog.create({ data: {
              invoiceId: invoice.id,
              actorId: manager.id,
              actorName: manager.nome,
              actorEmail: manager.email,
              actionType: "WORKFLOW_RESUMED",
              actionDescription: "Workflow bloqueado retomado durante a sincronização de gestores.",
              afterData: { executionId: currentExecution.id, stepId: firstStep.id, managerIds: currentAssignees.map((assignee) => assignee.id) }
            } });
            return "resumed" as const;
          })
        : "no-assignees";

      if (assignees === "resumed") {
        try { await processWorkflowNotifications(); } catch { /* O aviso permanece pendente para processamento posterior. */ }
        changed += 1;
        supplierResult.changed += 1;
        supplierResults.set(invoice.fornecedor.id, supplierResult);
        continue;
      }
      if (assignees === "changed") {
        unchanged += 1;
        supplierResult.unchanged += 1;
        supplierResults.set(invoice.fornecedor.id, supplierResult);
        continue;
      }
    }

    const untouchedSupplierStep = execution?.status === "ACTIVE"
      && execution.tasks.length > 0
      && execution.tasks.every((task) => !task.completedAt && task.stepId === pendingTasks[0]?.stepId)
      && pendingTasks[0]?.step.responsibilityMode === "SUPPLIER_MANAGERS";
    const currentTaskManagerIds = pendingTasks.map((task) => task.managerId).sort();
    const workflowAssignmentsDiffer = Boolean(untouchedSupplierStep && currentWorkflowManagerIds.length > 0 && !sameIds(currentTaskManagerIds, currentWorkflowManagerIds));

    if (workflowAssignmentsDiffer && execution) {
      const now = new Date();
      const activeStepId = pendingTasks[0].stepId;
      const newAssignees = invoice.fornecedor.managerSuppliers.map(({ manager }) => manager);
      const currentAssigneeIds = new Set(currentTaskManagerIds);
      const addedAssignees = newAssignees.filter((assignee) => !currentAssigneeIds.has(assignee.id));
      const replacedManagerIds = currentTaskManagerIds;
      const reassigned = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoice.id} FOR UPDATE`;
        const changedExecution = await tx.invoiceWorkflow.updateMany({
          where: { id: execution.id, status: "ACTIVE", revision: execution.revision },
          data: { revision: { increment: 1 } }
        });
        if (!changedExecution.count) return false;
        await tx.invoiceWorkflowTask.updateMany({
          where: { executionId: execution.id, stepId: activeStepId, completedAt: null, managerId: { notIn: currentWorkflowManagerIds } },
          data: { completedAt: now }
        });
        await createWorkflowStepAssignments(tx, {
          executionId: execution.id,
          invoiceId: invoice.id,
          stepId: activeStepId,
          assignees: addedAssignees
        });
        await tx.invoice.update({ where: { id: invoice.id }, data: { gestoresSincronizadosIds: currentManagerIds } });
        await tx.noteAuditLog.create({ data: {
          invoiceId: invoice.id,
          actorId: manager.id,
          actorName: manager.nome,
          actorEmail: manager.email,
          actionType: "MANAGERS_SYNCED",
          actionDescription: `Responsáveis da etapa ${pendingTasks[0].step.name} atualizados antes do início das aprovações.`,
          beforeData: { managerIds: replacedManagerIds },
          afterData: { managerIds: currentWorkflowManagerIds, executionId: execution.id, stepId: activeStepId }
        } });
        return true;
      });
      if (reassigned) {
        changed += 1;
        supplierResult.changed += 1;
      } else {
        unchanged += 1;
        supplierResult.unchanged += 1;
      }
      supplierResults.set(invoice.fornecedor.id, supplierResult);
      continue;
    }

    if (sameIds(previousManagerIds, currentManagerIds)) {
      unchanged += 1;
      supplierResult.unchanged += 1;
      supplierResults.set(invoice.fornecedor.id, supplierResult);
      continue;
    }

    changed += 1;
    supplierResult.changed += 1;
    const recipients = Array.from(new Set(invoice.fornecedor.managerSuppliers.filter((link) => link.manager.role === "GESTOR").map((link) => link.manager.email).filter(Boolean)));

    if (recipients.length === 0) {
      await prisma.$transaction([
        prisma.invoice.update({ where: { id: invoice.id }, data: { gestoresSincronizadosIds: currentManagerIds } }),
        prisma.noteNotification.create({ data: { invoiceId: invoice.id, recipients: [], success: false, error: "Nenhum gestor vinculado ao fornecedor." } }),
        prisma.noteAuditLog.create({
          data: {
            invoiceId: invoice.id,
            actorId: manager.id,
            actorName: manager.nome,
            actorEmail: manager.email,
            actionType: "MANAGERS_SYNCED",
            actionDescription: "Gestores da nota sincronizados; nenhum gestor está vinculado ao fornecedor.",
            afterData: { managerIds: currentManagerIds }
          }
        })
      ]);
      skippedNoRecipients += 1;
      supplierResult.skippedNoRecipients += 1;
      supplierResults.set(invoice.fornecedor.id, supplierResult);
      continue;
    }

    try {
      await sendApprovalRequestEmail({
        invoiceNumber: invoice.numeroNota,
        codigoIdentificador: invoice.codigoIdentificador,
        supplierName: invoice.fornecedor.nome,
        recipients,
        invoiceId: invoice.id,
        extraMessage: "Os gestores responsáveis por este fornecedor foram sincronizados com a nota pendente."
      });
      await prisma.$transaction([
        prisma.invoice.update({ where: { id: invoice.id }, data: { gestoresSincronizadosIds: currentManagerIds } }),
        prisma.noteNotification.create({ data: { invoiceId: invoice.id, recipients, success: true } }),
        prisma.noteAuditLog.create({
          data: {
            invoiceId: invoice.id,
            actorId: manager.id,
            actorName: manager.nome,
            actorEmail: manager.email,
            actionType: "MANAGERS_SYNCED",
            actionDescription: "Gestores da nota sincronizados e notificados.",
            afterData: { managerIds: currentManagerIds, recipients }
          }
        })
      ]);
      emailsSent += 1;
      supplierResult.emailsSent += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao enviar e-mail.";
      await prisma.$transaction([
        prisma.noteNotification.create({ data: { invoiceId: invoice.id, recipients, success: false, error: message } }),
        prisma.noteAuditLog.create({
          data: {
            invoiceId: invoice.id,
            actorId: manager.id,
            actorName: manager.nome,
            actorEmail: manager.email,
            actionType: "MANAGERS_SYNC_EMAIL_FAILED",
            actionDescription: "Falha ao notificar os gestores após sincronização.",
            comment: message,
            afterData: { managerIds: currentManagerIds, recipients }
          }
        })
      ]);
      failures += 1;
      supplierResult.failures += 1;
    }

    supplierResults.set(invoice.fornecedor.id, supplierResult);
  }

  return NextResponse.json({
    count: batch.length,
    hasMore,
    nextCursor: hasMore ? batch[batch.length - 1]?.id ?? null : null,
    changed,
    unchanged,
    emailsSent,
    failures,
    skippedNoRecipients,
    suppliers: Array.from(supplierResults.values())
  });
}
