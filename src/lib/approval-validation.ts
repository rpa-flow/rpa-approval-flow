import { minimumPaymentDate } from "./payment-date";
import { workflowFields, type DocumentType } from "./workflow/field-catalog";

type Screen = "painel" | "detalhe" | "mobile";
type Policy = { fieldKey: string; required: boolean };
type Evaluation = { rating: number | null; riskLevel: string; qualifica: string; comment?: string };

type ApprovalInput = {
  screen: Screen;
  flow: "direto" | "etapa";
  documentType?: DocumentType | null;
  policies: Policy[];
  getValue: (field: string) => string;
  evaluation: Evaluation;
  requiresOrder: boolean;
  groups?: { required: boolean; options: readonly unknown[] } | null;
  nextGroupId?: string;
};

export function validateApproval(input: ApprovalInput) {
  const { screen, flow, policies, evaluation, groups, getValue } = input;
  const catalog = workflowFields(input.documentType ?? "NFSE");
  function fail(field: string, reason: "OBRIGATORIO" | "FORMATO" | "DATA_MINIMA" | "SEM_GRUPOS", message: string) {
    if (process.env.NEXT_PUBLIC_LOGROCKET_ENABLED === "true" && process.env.NEXT_PUBLIC_LOGROCKET_APP_ID) {
      const known = catalog.some(item => item.key === field) ||
        ["rating", "qualifica", "riskLevel", "nextGroupId", "ordemOuContrato"].includes(field);
      const tags = { screen, flow, field: known ? field : "outro", reason };
      void import("logrocket").then(({ default: logger }) => {
        logger.captureException(new Error("Validação de aprovação: " + tags.field + " / " + reason), { tags });
      }).catch(() => undefined);
    }
    return message;
  }

  if (groups?.required && !groups.options.length)
    return fail("nextGroupId", "SEM_GRUPOS", "Nenhum grupo disponível para a próxima etapa. Peça ao administrador que confira os grupos e seus membros.");
  if (groups?.required && !input.nextGroupId)
    return fail("nextGroupId", "OBRIGATORIO", "Selecione o grupo que receberá a próxima etapa.");

  for (const { fieldKey, required } of policies) {
    if (fieldKey === "serviceEvaluation") {
      const { rating, qualifica, riskLevel, comment } = evaluation;
      if (!required && !rating && !qualifica && !riskLevel && !comment?.trim()) continue;
      if (!rating) return fail("rating", "OBRIGATORIO", "Selecione a pontuação do serviço de 1 a 5.");
      if (flow === "direto" && !qualifica) return fail("qualifica", "OBRIGATORIO", "Em “Qualifica?”, selecione Sim ou Não.");
      if (!riskLevel) return fail("riskLevel", "OBRIGATORIO", "Selecione a classificação de risco do serviço.");
      continue;
    }
    const value = getValue(fieldKey).trim();
    const label = catalog.find(item => item.key === fieldKey)?.label ?? fieldKey;
    if (!value) {
      if (required) return fail(fieldKey, "OBRIGATORIO", `Preencha o campo “${label}”.`);
      continue;
    }
    if (fieldKey === "dataPagamento") {
      const date = new Date(value + "T12:00:00Z");
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
        return fail(fieldKey, "FORMATO", "Informe uma data de pagamento válida.");
      const min = minimumPaymentDate();
      if (value.slice(0, 10) < min)
        return fail(fieldKey, "DATA_MINIMA", `Escolha uma data de pagamento a partir de ${min.split("-").reverse().join("/")}.`);
    }
    if (fieldKey === "numeroParcelas" && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1))
      return fail(fieldKey, "FORMATO", "Em “Número de parcelas”, informe um número inteiro maior ou igual a 1.");
    if ((fieldKey === "ordemCompra" || fieldKey === "ocContrato") && !/^\d{1,120}$/.test(value))
      return fail(fieldKey, "FORMATO", `Em “${label}”, informe somente números, com até 120 dígitos.`);
  }
  if (input.requiresOrder && !getValue("ordemCompra").trim() && !getValue("ocContrato").trim())
    return fail("ordemOuContrato", "OBRIGATORIO", "Preencha a ordem de compra ou a ordem de contrato. Basta informar uma delas.");
  return "";
}

export function validateDirectApproval(screen: Screen, evaluation: Evaluation, values: Record<string, string>) {
  return validateApproval({
    screen, flow: "direto", evaluation, requiresOrder: true,
    getValue: key => values[key] ?? "",
    policies: [
      { fieldKey: "serviceEvaluation", required: true },
      { fieldKey: "dataPagamento", required: true },
      { fieldKey: "numeroParcelas", required: true },
      { fieldKey: "ordemCompra", required: false },
      { fieldKey: "ocContrato", required: false }
    ]
  });
}
