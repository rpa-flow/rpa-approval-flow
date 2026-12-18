"use client";

import { useEffect, useState } from "react";
import { deviceStatus, disableDevicePush, enableDevicePush } from "./device";

export default function DeviceControls() {
  const [installed, setInstalled] = useState(false);
  const [status, setStatus] = useState<Awaited<ReturnType<typeof deviceStatus>>>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches ||
      !!(navigator as Navigator & { standalone?: boolean }).standalone;
    setInstalled(standalone);
    const complete = () => setInstalled(true);
    window.addEventListener("appinstalled", complete);
    let active = true;
    if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) {
      deviceStatus().then(value => {
        if (active) setStatus(value);
      }).catch(() => {
        if (active) setNotice("Não foi possível consultar os avisos. Atualize a página para tentar de novo.");
      });
    } else if (standalone) {
      setNotice("Este aparelho não oferece suporte a avisos neste modo.");
    }
    return () => {
      active = false;
      window.removeEventListener("appinstalled", complete);
    };
  }, []);

  async function toggle() {
    if (!status || busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (status.subscribed) {
        if (!await disableDevicePush()) throw new Error();
      } else if (!status.publicKey || !await enableDevicePush(status.publicKey)) {
        setNotice("Permita notificações nas configurações do aparelho ou navegador para receber avisos.");
        return;
      }
      setStatus({ ...status, subscribed: !status.subscribed });
    } catch {
      setNotice("Não foi possível atualizar os avisos. Confira a conexão e tente novamente.");
    } finally {
      setBusy(false);
    }
  }

  if (installed && !status?.publicKey && !status?.subscribed && !notice) return null;
  return (
    <details className="text-sm text-[var(--muted)]">
      <summary className="cursor-pointer py-3 font-semibold text-brand">
        {installed ? "Avisos neste aparelho" : "Instalar aplicativo"}{status?.subscribed && " · Avisos ativos"}
      </summary>
      <div className="space-y-2 pb-3">
        {!installed && <>
          <p><strong>Android</strong> — No menu do Chrome, toque em “Adicionar à tela inicial” e confirme a instalação.</p>
          <p><strong>iPhone</strong> — No Safari, toque em Compartilhar e em “Adicionar à Tela de Início”. Abra pelo ícone para ativar os avisos.</p>
        </>}
        {(status?.publicKey || status?.subscribed) && (
          <button type="button" disabled={busy} onClick={toggle} className="min-h-11 font-bold text-brand disabled:opacity-60">
            {busy ? "Atualizando…" : status.subscribed ? "Desativar avisos" : "Ativar avisos de novas tarefas"}
          </button>
        )}
        <p role="status">{notice}</p>
      </div>
    </details>
  );
}
