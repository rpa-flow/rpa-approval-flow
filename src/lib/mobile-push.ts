import { createECDH } from "node:crypto";
import type { MobileSubscription, Prisma } from "@prisma/client";
import * as webpush from "web-push";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { invoicesAvailableForApproval } from "@/lib/invoice-admin-review-access";

export function pushConfig() {
  const { WEB_PUSH_PUBLIC_KEY: publicKey, WEB_PUSH_PRIVATE_KEY: privateKey, WEB_PUSH_SUBJECT: subject } = process.env;
  return publicKey?.trim() && privateKey?.trim() && subject?.trim()
    ? { publicKey: publicKey.trim(), privateKey: privateKey.trim(), subject: subject.trim() }
    : null;
}

// Diagnóstico restrito ao teste do SA. Nunca retornar chaves ou mensagens brutas do provedor.
export function pushConfigIssue({ publicKey, privateKey, subject }: NonNullable<ReturnType<typeof pushConfig>>) {
  if (!/^mailto:[^@\s]+@[^@\s]+$/i.test(subject) &&
      !(subject.startsWith("https://") && z.string().url().safeParse(subject).success)) {
    return "WEB_PUSH_SUBJECT inválido. Use mailto:email@dominio.com ou uma URL HTTPS.";
  }
  if (!/^[\w-]{87}$/.test(publicKey) || Buffer.from(publicKey, "base64url")[0] !== 4) {
    return "Formato inválido em WEB_PUSH_PUBLIC_KEY.";
  }
  const curve = createECDH("prime256v1");
  try {
    if (!/^[\w-]{43}$/.test(privateKey)) return "Formato inválido em WEB_PUSH_PRIVATE_KEY.";
    curve.setPrivateKey(Buffer.from(privateKey, "base64url"));
  } catch {
    return "Chave inválida em WEB_PUSH_PRIVATE_KEY.";
  }
  if (curve.getPublicKey().toString("base64url") !== publicKey) {
    return "As chaves pública e privada do Web Push não correspondem ao mesmo par.";
  }
  return null;
}

// Only known browser push services. Never follow user-provided redirects.
export const pushEndpoint = z.string().max(2048).url().refine(value => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return false;
    return ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(url.hostname)
      || /^([a-z0-9-]+\.)+notify\.windows\.com$/.test(url.hostname);
  } catch { return false; }
});

export async function processMobilePush(limit: number) {
  const vapidDetails = pushConfig();
  if (!vapidDetails) return;
  const where: Prisma.InvoiceWorkflowTaskWhereInput = {
    pushPending: true, completedAt: null, revokedAt: null,
    manager: { ativo: true, role: { in: ["GESTOR", "ADMIN"] }, mobileSubscriptions: { some: {} } },
    execution: { status: "ACTIVE" as const, currentInvoiceId: { not: null }, invoice: invoicesAvailableForApproval() }
  };
  const tasks = await prisma.invoiceWorkflowTask.findMany({
    where, orderBy: { assignedAt: "asc" }, take: Math.max(1, Math.min(limit, 20)),
    select: {
      id: true, assignedAt: true, execution: { select: { currentInvoiceId: true } },
      manager: { select: { mobileSubscriptions: true } }
    }
  });
  // Claim each assignment once, including when email delivery is retried.
  await Promise.allSettled(tasks.map(async task => {
    const claim = await prisma.invoiceWorkflowTask.updateMany({
      where: { ...where, id: task.id, assignedAt: task.assignedAt }, data: { pushPending: false }
    });
    if (!claim.count) return;
    const payload = JSON.stringify({ invoiceId: task.execution.currentInvoiceId });
    await Promise.allSettled(task.manager.mobileSubscriptions.map(async device => {
      if (device.updatedAt > task.assignedAt) return;
      await deliverPush(device, payload, vapidDetails);
    }));
  }));
}

export async function deliverPush(device: MobileSubscription, payload: string, vapidDetails: NonNullable<ReturnType<typeof pushConfig>>) {
  const { endpoint, p256dh, auth } = device;
  if (!pushEndpoint.safeParse(endpoint).success) return "invalid";
  try {
    await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, payload,
      { vapidDetails, timeout: 3000, TTL: 3600 });
    return "accepted";
  } catch (error) {
    if (error instanceof webpush.WebPushError && [404, 410].includes(error.statusCode)) {
      await prisma.mobileSubscription.deleteMany({ where: { id: device.id, updatedAt: device.updatedAt } });
      return "invalid";
    }
    if (error instanceof webpush.WebPushError) {
      const status = error.statusCode;
      const hint = status === 401 || status === 403
        ? "Confira as credenciais VAPID e se a inscrição usa a chave pública atual."
        : status === 429 || status >= 500 ? "Tente novamente mais tarde." : "Confira a inscrição do aparelho.";
      console.warn("Envio Web Push recusado", { status });
      return { error: "Provedor Web Push respondeu HTTP " + status + ". " + hint };
    }
    const timeout = error instanceof Error && error.message === "Socket timeout";
    const network = error instanceof Error && "code" in error &&
      ["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT"].includes(String(error.code));
    const category = timeout ? "timeout" : network ? "network" : "send";
    console.warn("Falha no Web Push", { category });
    return { error: timeout ? "O provedor não respondeu a tempo. Confira se o aviso chegou antes de repetir."
      : network ? "Falha de conexão entre o servidor e o provedor Web Push."
      : "Falha no servidor ao preparar ou enviar o aviso. Não houve confirmação do provedor." };
  }
}
