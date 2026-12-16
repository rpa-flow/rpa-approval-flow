import { z } from "zod";
import { workflowFields } from "./field-catalog.ts";

const fieldPolicySchema = z.object({
  key: z.string().min(1),
  mode: z.enum(["HIDDEN", "READ_ONLY", "EDITABLE"]),
  required: z.boolean()
}).strict();

const stepSchema = z.object({
  name: z.string().trim().min(1).max(120),
  responsibilityMode: z.enum(["SUPPLIER_MANAGERS", "SELECTED_USERS"]),
  managerIds: z.array(z.string().min(1)).max(50),
  nextGroupIds: z.array(z.string().min(1)).max(100).default([]),
  consultationScope: z.enum(["ASSIGNED", "ALL"]),
  requiresPurchaseOrder: z.boolean(),
  fields: z.array(fieldPolicySchema)
}).strict();

/** Validação estrutural; permissões e situação dos gestores exigem consulta ao banco. */
export const nfseWorkflowDraftSchema = z.object({
  documentType: z.enum(["NFSE", "NFE", "CTE"]),
  steps: z.array(stepSchema).max(50)
}).strict().superRefine((draft, ctx) => {
  draft.steps.forEach((step, stepIndex) => {
    if (step.responsibilityMode === "SELECTED_USERS" && step.managerIds.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "managerIds"], message: "Selecione ao menos um usuário responsável." });
    }
    if (step.responsibilityMode === "SUPPLIER_MANAGERS" && step.managerIds.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "managerIds"], message: "A etapa por fornecedor não pode incluir usuários selecionados." });
    }
    if (new Set(step.managerIds).size !== step.managerIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "managerIds"], message: "Há usuários duplicados na etapa." });
    }
    if (new Set(step.nextGroupIds).size !== step.nextGroupIds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "nextGroupIds"], message: "Há grupos duplicados na etapa." });
    }
    if (stepIndex === draft.steps.length - 1 && step.nextGroupIds.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "nextGroupIds"], message: "A etapa final não pode encaminhar para grupos." });
    }
    const seen = new Set<string>();
    step.fields.forEach((policy, fieldIndex) => {
      const path = ["steps", stepIndex, "fields", fieldIndex];
      const field = workflowFields(draft.documentType).find(candidate => candidate.key === policy.key);
      if (!field) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "key"], message: "Campo desconhecido." });
      } else if (policy.mode === "EDITABLE" && !field.editable) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "mode"], message: "Este campo não pode ser editado." });
      }
      if (seen.has(policy.key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "key"], message: "Campo duplicado na etapa." });
      }
      seen.add(policy.key);
      if (policy.required && policy.mode !== "EDITABLE") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [...path, "required"], message: "Campo obrigatório deve ser editável." });
      }
    });
    if (step.requiresPurchaseOrder && step.fields.some((field) => (field.key === "ordemCompra" || field.key === "ocContrato") && field.required)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", stepIndex, "fields"], message: "OC e contrato devem formar uma alternativa, sem obrigatoriedade individual." });
    }
  });
});

/** Regras mínimas confirmadas para publicação, além das validações do rascunho. */
export const nfseWorkflowPublishSchema = nfseWorkflowDraftSchema.superRefine((draft, ctx) => {
  if (!draft.steps.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps"], message: "Adicione ao menos uma etapa." });
  }
  if (draft.documentType !== "NFSE") {
    for (const [index, step] of draft.steps.entries()) {
      if (step.requiresPurchaseOrder && !step.fields.some(f => ["ordemCompra", "ocContrato"].includes(f.key) && f.mode === "EDITABLE")) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", index], message: "Habilite a edição da OC ou contrato exigido." });
      }
    }
    return;
  }

  const hasRequiredPaymentDate = draft.steps.some((step) =>
    step.fields.some((field) => field.key === "dataPagamento" && field.mode === "EDITABLE" && field.required)
  );
  // OC e contrato formam uma alternativa obrigatória, não duas obrigações individuais.
  const hasRequiredPurchaseInformation = draft.steps.some((step) => {
    const hasEditablePurchaseField = step.fields.some((field) =>
      (field.key === "ordemCompra" || field.key === "ocContrato") && field.mode === "EDITABLE"
    );
    return step.requiresPurchaseOrder && hasEditablePurchaseField;
  });
  if (!hasRequiredPaymentDate || !hasRequiredPurchaseInformation) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps"], message: "Configure uma data de pagamento obrigatória em uma etapa e, em uma etapa com exigência de OC ou contrato, deixe um desses campos editável." });
  }
  const finalStep = draft.steps[draft.steps.length - 1];
  if (finalStep && !finalStep.fields.some((field) => field.key === "dataPagamento" && field.mode === "EDITABLE")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", draft.steps.length - 1, "fields"], message: "Permita corrigir a data de pagamento na etapa final." });
  }
  if (!draft.steps.some((step) => step.fields.some((field) => field.key === "serviceEvaluation" && field.mode === "EDITABLE" && field.required))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps"], message: "Configure a avaliação obrigatória em uma etapa." });
  }
});

export type NfseWorkflowDraft = z.input<typeof nfseWorkflowDraftSchema>;


