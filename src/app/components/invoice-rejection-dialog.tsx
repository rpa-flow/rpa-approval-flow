"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  invoice: { id: string; numeroNota: string };
  execution?: { id: string; revision: number };
  onCancel: () => void;
  onRejected: () => void;
};

export function InvoiceRejectionDialog({ invoice, execution, onCancel, onRejected }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  async function submit() {
    const observation = reason.trim();
    if (!observation || saving) return;
    setSaving(true);
    setError("");

    try {
      const response = await fetch(`/api/notas/${invoice.id}${execution ? "/workflow/reject" : ""}`, {
        method: execution ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(execution
          ? { executionId: execution.id, revision: execution.revision, reason: observation }
          : { status: "RECUSADO", reason: observation, observacaoValidacao: observation })
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        setError(data?.error ?? "Não foi possível reprovar a nota.");
        return;
      }
    } catch {
      setError("Não foi possível comunicar com o servidor. Tente novamente.");
      return;
    } finally {
      setSaving(false);
    }

    onRejected();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="invoice-rejection-title"
      aria-describedby="invoice-rejection-description"
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-md bg-surface-container-lowest p-5 shadow-elevated backdrop:bg-slate-950/50 sm:p-6"
      onCancel={(event) => { event.preventDefault(); if (!saving) onCancel(); }}
    >
      <h2 id="invoice-rejection-title" className="section-title">Reprovar nota {invoice.numeroNota}</h2>
      <p id="invoice-rejection-description" className="section-description">O motivo da reprovação ficará registrado no histórico.</p>
      <form aria-busy={saving} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <label className="approval-field mt-4">
          <span className="approval-field-label">Motivo da reprovação (obrigatório)</span>
          <textarea autoFocus className="approval-field-control" rows={4} maxLength={500} required disabled={saving} value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        {error && <p className="mt-3 rounded-md bg-rose-50 p-3 text-sm text-rose-900" role="alert">{error}</p>}
        <div className="form-actions mt-5">
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>Cancelar</button>
          <button type="submit" className="btn-primary !bg-rose-700 hover:!bg-rose-800" disabled={saving || !reason.trim()}>
            {saving ? "Registrando…" : "Confirmar reprovação"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
