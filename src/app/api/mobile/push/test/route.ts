import { NextResponse } from "next/server";
import { getSessionManager } from "@/lib/auth";
import { deliverPush, pushConfig, pushConfigIssue } from "@/lib/mobile-push";
import { isSa } from "@/lib/posting-access";
import { prisma } from "@/lib/prisma";

export async function POST(request: Request) {
  try {
    const manager = await getSessionManager();
    if (!manager) return NextResponse.json({ error: "Sessão expirada." }, { status: 401 });
    if (!isSa(manager) || request.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "Teste restrito ao SA." }, { status: 403 });
    }
    const id = request.headers.get("x-push-id");
    if (!id || !/^[a-f0-9]{64}$/.test(id)) {
      return NextResponse.json({ error: "Inscrição inválida." }, { status: 400 });
    }
    const config = pushConfig();
    if (!config) return NextResponse.json({ error: "Web Push não configurado." }, { status: 503 });
    const issue = pushConfigIssue(config);
    if (issue) return NextResponse.json({ error: issue }, { status: 503 });
    const device = await prisma.mobileSubscription.findFirst({ where: { id, managerId: manager.id } });
    if (!device) return NextResponse.json({ error: "Inscrição não encontrada." }, { status: 404 });

    const result = await deliverPush(device, JSON.stringify({ test: true }), config);
    if (result === "invalid") return NextResponse.json({ error: "Inscrição expirada." }, { status: 410 });
    if (result !== "accepted") return NextResponse.json(result, { status: 502 });
    return NextResponse.json({ accepted: true });
  } catch {
    return NextResponse.json({ error: "Não foi possível testar os avisos." }, { status: 500 });
  }
}
