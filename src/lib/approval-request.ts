const uncertain = "Não foi possível confirmar a aprovação. Consulte o histórico da nota antes de tentar novamente.";

export async function submitApproval(url: string, options: RequestInit, screen: "painel" | "detalhe" | "mobile") {
  let response: Response | undefined;
  let message = uncertain;
  let reason = "REDE";
  let reference = "";
  try {
    response = await fetch(url, options);
    reason = "RESPOSTA_INVALIDA";
    const data = await response.json().catch(() => null);
    if (response.ok && !response.redirected && data && typeof data === "object" && !data.error) return data as { completed?: boolean };
    const id = response.headers.get("x-approval-reference") ?? data?.reference;
    if (/^[a-f0-9]{12}$/.test(id)) reference = id;
    if (response.status === 401 || response.redirected) {
      reason = "SESSAO";
      message = "Entre novamente e confira a situação da nota antes de aprovar.";
    } else if (response.status === 503 && data?.reason === "TRANSACAO_NAO_CONFIRMADA") {
      reason = "TRANSACAO_NAO_CONFIRMADA";
      message = "O servidor não confirmou a gravação. Atualize a nota e confira o histórico. Só tente novamente se a mesma etapa continuar pendente para você.";
    } else if (response.status >= 500) {
      reason = "SERVIDOR";
      message = "Falha no servidor. " + uncertain;
    } else if (!response.ok && typeof data?.error === "string") {
      reason = /^[a-zA-Z_]{1,32}$/.test(data.reason ?? "") ? data.reason : "REGRA";
      message = data.error.replace(/workflow/gi, "aprovação");
      if (response.status === 409 || response.status === 403) message += " Confira a etapa e os responsáveis nos detalhes da nota.";
    }
  } catch {
    message = "Verifique sua conexão. " + uncertain;
  }

  if (process.env.NEXT_PUBLIC_LOGROCKET_ENABLED === "true" && process.env.NEXT_PUBLIC_LOGROCKET_APP_ID) {
    const status = String(response?.status ?? 0);
    const flow = options.method === "PATCH" ? "direto" : "etapa";
    void import("logrocket").then(({ default: logger }) => {
      logger.captureException(new Error("Falha na aprovação: " + reason), {
        tags: { screen, flow, status, reason, reference }
      });
    }).catch(() => undefined);
  }
  throw new Error(message + (reference ? " Código para o suporte: " + reference : ""));
}
