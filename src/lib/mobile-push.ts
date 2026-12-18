import type { MobileSubscription, Prisma } from "@prisma/client";
import * as webpush from "web-push";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { invoicesAvailableForApproval } from "@/lib/invoice-admin-review-access";

export function pushConfig() {
  const { WEB_PUSH_PUBLIC_KEY: publicKey, WEB_PUSH_PRIVATE_KEY: privateKey, WEB_PUSH_SUBJECT: subject } = process.env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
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
    console.warn("Falha ao entregar aviso mobile.");
    return "failed";
  }
}
