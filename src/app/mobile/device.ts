async function request(method: string, body?: unknown, headers?: HeadersInit) {
  const result = await fetch("/api/mobile/push", {
    method, cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000)
  });
  if (!result.ok) throw new Error("Falha ao atualizar avisos");
  return result;
}

async function subscriptionHeaders() {
  const reg = await navigator.serviceWorker.register("/mobile-sw.js", { scope: "/mobile" });
  const sub = await reg.pushManager.getSubscription();
  const headers = new Headers();
  if (sub) {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub.endpoint));
    headers.set("x-push-id", Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join(""));
  }
  return headers;
}

export async function testDevicePush() {
  const headers = await subscriptionHeaders();
  if (!headers.has("x-push-id")) return { code: 404, message: "" };
  const result = await fetch("/api/mobile/push/test", {
    method: "POST", headers, signal: AbortSignal.timeout(8000)
  });
  const body = await result.json().catch(() => null);
  const message = typeof body?.error === "string" ? body.error : "";
  return { code: result.status, message, accepted: result.ok && body?.accepted === true };
}

export async function deviceStatus() {
  return (await request("GET", undefined, await subscriptionHeaders())).json() as Promise<{
    publicKey: string | null;
    subscribed: boolean;
    canTest: boolean;
  }>;
}

export async function enableDevicePush(key: string) {
  if (await Notification.requestPermission() !== "granted") return false;
  const { pushManager } = await navigator.serviceWorker.ready;
  const old = await pushManager.getSubscription();
  if (old) await old.unsubscribe();
  const sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try {
    await request("POST", sub.toJSON());
    return true;
  } catch (error) {
    await sub.unsubscribe();
    throw error;
  }
}

export async function disableDevicePush() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration("/mobile");
    const sub = await reg?.pushManager?.getSubscription();
    if (sub) {
      await sub.unsubscribe();
      await request("DELETE", { endpoint: sub.endpoint });
    }
    return true;
  } catch {
    return false;
  }
}
