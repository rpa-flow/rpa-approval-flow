import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import type { ZodError } from "zod";

const guidance: Record<string, string> = {
  ordemCompra: "Informe apenas números na ordem de compra, com até 120 dígitos.",
  ocContrato: "Informe apenas números na ordem de contrato, com até 120 dígitos.",
  numeroParcelas: "Informe um número inteiro de parcelas maior que zero.",
  dataPagamento: "Selecione uma data de pagamento válida.",
  observacaoValidacao: "Limite a observação a 500 caracteres.",
  serviceEvaluation: "Confira a pontuação, a qualificação e o risco da avaliação. Use até 1.000 caracteres no comentário.",
  nextGroupId: "Selecione o grupo da próxima etapa."
};

export function invalidApproval(error: ZodError) {
  const field = error.issues[0].path.filter(key => key !== "fields")[0];
  const known = typeof field === "string" && Object.hasOwn(guidance, field);
  return NextResponse.json({
    error: known ? guidance[field] : "Os dados da aprovação são inválidos. Atualize a nota e confira os campos obrigatórios.",
    reason: known ? field : "FORMATO",
    details: error.flatten()
  }, { status: 400 });
}

export async function withApprovalDiagnostics(flow: string, run: () => Promise<Response>) {
  const reference = randomUUID().replaceAll("-", "").slice(0, 12);
  try {
    const response = await run();
    if (response.ok) return response;
    const data = await response.clone().json();
    console.warn("[notas]", { flow, reference, status: response.status, reason: data.reason ?? "REGRA" });
    response.headers.set("x-approval-reference", reference);
    return response;
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "string" && /^P[0-9]{4}$/.test(error.code) ? error.code : "INTERNO";
    console.error("[notas]", { flow, reference, code, location: error instanceof Error ? error.stack?.split("\n").filter(line => /^    at /.test(line)).slice(0, 4) : undefined });
    return NextResponse.json({ error: "Confira o histórico da nota antes de tentar novamente.", reference }, { status: 500 });
  }
}
