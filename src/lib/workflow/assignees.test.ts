import test from "node:test";
import assert from "node:assert/strict";
import type { Prisma } from "@prisma/client";
import { createWorkflowStepAssignments, uniqueActiveWorkflowAssignees } from "./assignees.ts";

const manager = (id: string, role = "GESTOR", ativo = true) => ({ id, nome: id, email: `${id}@empresa.com`, role, ativo });

test("deduplica responsáveis e mantém apenas contas ativas de ADMIN ou GESTOR", () => {
  const result = uniqueActiveWorkflowAssignees([
    manager("gestor-1"),
    manager("gestor-1"),
    manager("admin", "ADMIN"),
    manager("inativo", "GESTOR", false),
    manager("fornecedor", "FORNECEDOR")
  ]);
  assert.deepEqual(result.map(({ id }) => id), ["gestor-1", "admin"]);
});

const input = { invoiceId: "nota", executionId: "fluxo", stepId: "etapa", assignees: [manager("a"), manager("b"), manager("c")] };
type Task = { managerId: string; managerEmail: string };
type Notice = { taskId: string; recipient: string; deduplicationKey: string };

test("grava três tarefas e avisos em dois lotes mesmo se o banco devolver outra ordem", async () => {
  const calls: string[] = [];
  const tx = {
    invoiceWorkflowTask: {
      createManyAndReturn({ data }: { data: Task[] }) {
        calls.push("tarefas");
        return data.map(row => ({ ...row, id: "t-" + row.managerId })).reverse();
      }
    },
    workflowNotification: {
      createMany({ data }: { data: Notice[] }) {
        calls.push("avisos");
        assert.equal(data.length, 3);
        for (const { taskId, recipient, deduplicationKey } of data) {
          assert.equal(recipient, taskId.slice(2) + "@empresa.com");
          assert.equal(deduplicationKey, "assignment:" + taskId);
        }
      }
    }
  } as unknown as Prisma.TransactionClient;
  const tasks = await createWorkflowStepAssignments(tx, input);
  assert.deepEqual(tasks.map(task => task.id), ["t-a", "t-b", "t-c"]);
  assert.deepEqual(calls, ["tarefas", "avisos"]);
});

test("reativa tarefa de grupo e propaga falha do lote de avisos para a transação", async () => {
  let checked = false;
  const tx = {
    invoiceWorkflowTask: {
      upsert({ update }: { update: Prisma.InvoiceWorkflowTaskUncheckedUpdateInput }) {
        assert.equal(update.completedAt, null);
        assert.equal(update.revokedAt, null);
        assert.equal(update.assignmentGroupId, "g");
        return { id: "existente", managerId: "a", managerEmail: "a@empresa.com" };
      }
    },
    workflowNotification: {
      createMany({ data }: { data: Notice[] }) {
        assert.equal(data[0].deduplicationKey, "assignment:existente:group:3");
        checked = true;
        throw new Error("falha simulada");
      }
    }
  } as unknown as Prisma.TransactionClient;
  await assert.rejects(createWorkflowStepAssignments(tx, {
    ...input, assignees: [manager("a")], assignmentGroup: { id: "g", name: "Grupo" }, assignmentRevision: 3
  }), /falha simulada/);
  assert.ok(checked);
});
