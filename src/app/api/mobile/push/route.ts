import { isSa } from "@/lib/posting-access";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getSessionManager } from "@/lib/auth";
import { pushConfig, pushEndpoint } from "@/lib/mobile-push";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const subscription = z.object({
  endpoint: pushEndpoint,
  keys: z.object({
    auth: z.string().regex(/^[\w-]{22}$/),
    p256dh: z.string().regex(/^[\w-]{87}$/).refine(s => Buffer.from(s, "base64url")[0] === 4)
  })
});

function respond(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function handle(request: Request) {
  try {
    const manager = await getSessionManager();
    if (!manager) return respond({ error: "Sessão expirada." }, 401);
    if (manager.role !== "GESTOR" && manager.role !== "ADMIN") return respond({ error: "Acesso restrito aos responsáveis por aprovações." }, 403);
    const managerId = manager.id;
    const config = pushConfig();
    if (request.method === "GET") {
      const id = request.headers.get("x-push-id");
      const subscribed = Boolean(id && /^[a-f0-9]{64}$/.test(id) &&
        await prisma.mobileSubscription.findFirst({ where: { id, managerId }, select: { id: true } }));
      return respond({ publicKey: config?.publicKey ?? null, subscribed, canTest: isSa(manager) });
    }
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        request.headers.get("sec-fetch-site") === "cross-site") {
      return respond({ error: "Requisição inválida." }, 400);
    }
    const body = await request.json().catch(() => null);
    const endpoint = pushEndpoint.safeParse(body?.endpoint);
    if (!endpoint.success) return respond({ error: "Endereço de notificação inválido." }, 400);
    const id = createHash("sha256").update(endpoint.data).digest("hex");
    if (request.method === "DELETE") {
      await prisma.mobileSubscription.deleteMany({ where: { id, managerId } });
      return respond({ subscribed: false });
    }
    if (!config) return respond({ error: "Notificações indisponíveis." }, 503);
    const parsed = subscription.safeParse(body);
    if (!parsed.success) return respond({ error: "Inscrição inválida." }, 400);
    const data = { managerId, endpoint: parsed.data.endpoint, ...parsed.data.keys };
    await prisma.mobileSubscription.upsert({ where: { id }, create: { id, ...data }, update: data });
    return respond({ subscribed: true });
  } catch {
    return respond({ error: "Não foi possível acessar as notificações." }, 500);
  }
}

export { handle as GET, handle as POST, handle as DELETE };
