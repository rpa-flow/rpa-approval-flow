"use client";

import { useEffect, useState } from "react";
type EmailManager = { id: string; nome: string; email: string; role?: "ADMIN" | "GESTOR" };
type InvoiceStatus = "AGUARDANDO_APROVACAO" | "APROVADO" | "RECUSADO" | "PROCESSADO" | "EXPIRADA" | "DADOS_INCONSISTENTES";
const STATUS_OPTIONS: Array<{ value: InvoiceStatus; label: string }> = [
  { value: "AGUARDANDO_APROVACAO", label: "Aguardando aprovação" },
  { value: "APROVADO", label: "Aprovado" },
  { value: "RECUSADO", label: "Recusado" },
  { value: "PROCESSADO", label: "Processado" },
  { value: "EXPIRADA", label: "Expirada" },
  { value: "DADOS_INCONSISTENTES", label: "Dados inconsistentes" }
];

export type PostingAction = "PROCESSADO" | "DADOS_INCONSISTENTES";

export function InvoiceCommunication({ invoice, isCompletedWorkflow, action, setMessage, setMessageType, loadData, onBusy }: {
  invoice: { id: string; status: InvoiceStatus; codigoDelphi?: string | null; version?: string; lastApprover?: EmailManager | null };
  isCompletedWorkflow: boolean;
  action?: PostingAction;
  setMessage: (message: string) => void;
  setMessageType: (type: "success" | "error") => void;
  loadData: () => Promise<void>;
  onBusy?: (busy: boolean) => void;
}) {
  const initialStatus = action ?? (isCompletedWorkflow ? "PROCESSADO" : STATUS_OPTIONS.find(option => option.value !== invoice.status)?.value ?? "AGUARDANDO_APROVACAO");
  const [communication, setCommunication] = useState({ status: initialStatus, reason: "", message: "" });
  const [codigoDelphiProcessing, setCodigoDelphiProcessing] = useState(invoice.codigoDelphi ?? "");
  const [emailManagers, setEmailManagers] = useState<EmailManager[]>([]);
  const [selectedRecipients, setSelectedRecipients] = useState<EmailManager[]>(() =>
    action === "DADOS_INCONSISTENTES" && invoice.lastApprover?.email.trim() ? [invoice.lastApprover] : []
  );
  const [recipientDraft, setRecipientDraft] = useState("");
  const [isRecipientPickerOpen, setIsRecipientPickerOpen] = useState(false);
  const [communicationImage, setCommunicationImage] = useState<File | null>(null);
  const [isSendingCommunication, setIsSendingCommunication] = useState(false);

  useEffect(() => {
        void fetch("/api/gestores?forStatusEmail=1")
          .then(async (response) => { if (response.ok) setEmailManagers(await response.json() as EmailManager[]); })
          .catch(() => setEmailManagers([]));
  }, []);

  async function sendStatusCommunication() {
    onBusy?.(true);
    setIsSendingCommunication(true);
    setMessage("");

    const formData = new FormData();
    if (action && invoice.version) formData.set("postingVersion", invoice.version);
    formData.set("status", communication.status);
    const isProcessingCompletedWorkflow = isCompletedWorkflow && communication.status === "PROCESSADO";
    if (isProcessingCompletedWorkflow) formData.set("codigoDelphi", codigoDelphiProcessing.trim());
    const pendingRecipient = recipientDraft.trim();
    const recipientEmails = [
      ...selectedRecipients.map((recipient) => recipient.email),
      ...(pendingRecipient ? [pendingRecipient] : [])
    ];
    if (!isProcessingCompletedWorkflow) {
      formData.set("recipients", recipientEmails.join(";"));
      formData.set("reason", communication.reason);
      formData.set("message", communication.message);
      if (communicationImage) formData.set("image", communicationImage);
    }

    try {
      const res = await fetch(`/api/notas/${invoice.id}/comunicacao`, { method: "POST", body: formData });
      const result = await res.json().catch(() => null);
      if (!res.ok) {
        setMessageType("error");
        setMessage(result?.error ?? "Não foi possível alterar o status e enviar o e-mail.");
        if (result?.statusChanged) await loadData();
        return;
      }

      setMessageType("success");
      setMessage(isProcessingCompletedWorkflow ? "Nota marcada como processada com o código Delphi informado." : result?.email?.simulated ? "Status alterado. O e-mail foi simulado porque o Microsoft Graph não está configurado." : "Status alterado e e-mail enviado com sucesso.");
      setCommunication((current) => ({ ...current, reason: "", message: "" }));
      setSelectedRecipients([]);
      setRecipientDraft("");
      setCommunicationImage(null);
      await loadData();
    } catch {
      setMessageType("error");
      setMessage("Não foi possível comunicar com o servidor. Recarregue a página e tente novamente.");
    } finally {
      onBusy?.(false);
      setIsSendingCommunication(false);
    }
  }
  const recipientSuggestions = emailManagers
    .filter((manager) => !selectedRecipients.some((recipient) => recipient.email.toLowerCase() === manager.email.toLowerCase()))
    .filter((manager) => `${manager.nome} ${manager.email}`.toLowerCase().includes(recipientDraft.trim().toLowerCase()))
    .slice(0, 6);
  const recipientDraftIsValidEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientDraft.trim());

  function addRecipient(recipient: EmailManager) {
    setSelectedRecipients((current) => current.some((item) => item.email.toLowerCase() === recipient.email.toLowerCase()) ? current : [...current, recipient]);
    setRecipientDraft("");
    setIsRecipientPickerOpen(false);
  }

  function addTypedRecipient() {
    const email = recipientDraft.trim().replace(/[;,]+$/, "");
    if (!email) return;
    const manager = emailManagers.find((item) => item.email.toLowerCase() === email.toLowerCase());
    addRecipient(manager ?? { id: email.toLowerCase(), nome: email, email });
  }

  return <section className="card space-y-4 border-blue-200 bg-blue-50/40 ring-1 ring-blue-100">
    {!action && <>
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-blue-700">Somente administradores</p>
            <h3 className="section-title">{isCompletedWorkflow ? "Finalizar nota" : "Alterar status e comunicar"}</h3>
            <p className="section-description">{isCompletedWorkflow ? "A aprovação foi concluída. Para processar, informe o código Delphi. Se houver inconsistência, comunique os responsáveis e reabra o último step para conferência do gestor." : "Atualize o status e envie os dados da nota aos responsáveis. Os destinatários podem ser gestores ou outros contatos."}</p>
          </div>
          <label className="approval-field"><span className="approval-field-label">Novo status</span><select className="approval-field-control" value={communication.status} onChange={(event) => setCommunication((current) => ({ ...current, status: event.target.value as InvoiceStatus }))}>{STATUS_OPTIONS.filter((option) => (option.value !== invoice.status || option.value === communication.status) && (!isCompletedWorkflow || ["PROCESSADO", "DADOS_INCONSISTENTES"].includes(option.value))).map((option) => <option key={option.value} value={option.value} disabled={option.value === invoice.status}>{option.label}</option>)}</select></label>
    </>}
          {isCompletedWorkflow && communication.status === "PROCESSADO" && <label className="approval-field"><span className="approval-field-label">Código Delphi</span><input className="approval-field-control" value={codigoDelphiProcessing} onChange={(event) => setCodigoDelphiProcessing(event.target.value)} maxLength={120} required placeholder="Informe o código do lançamento no Delphi" /></label>}
          {!(isCompletedWorkflow && communication.status === "PROCESSADO") && <>
          <div className="approval-field space-y-2">
            <label className="approval-field-label" htmlFor="status-email-recipients">Para</label>
            <div className="relative">
              <div className="flex min-h-11 flex-wrap items-center gap-1.5 rounded-md border border-border bg-white px-2 py-1.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
                {selectedRecipients.map((recipient) => <span key={recipient.email} className="inline-flex max-w-full items-center gap-1 rounded bg-slate-100 px-2 py-1 text-xs text-slate-800">
                  <span className="truncate" title={`${recipient.nome} <${recipient.email}>`}>{recipient.nome === recipient.email ? recipient.email : `${recipient.nome} <${recipient.email}>`}</span>
                  <button type="button" aria-label={`Remover ${recipient.email}`} className="rounded px-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900" onClick={() => setSelectedRecipients((current) => current.filter((item) => item.email.toLowerCase() !== recipient.email.toLowerCase()))}>×</button>
                </span>)}
                <input id="status-email-recipients" className="min-w-40 flex-1 border-0 bg-transparent px-1 py-1 text-sm outline-none placeholder:text-slate-400 focus:ring-0" value={recipientDraft} onFocus={() => setIsRecipientPickerOpen(true)} onBlur={() => window.setTimeout(() => setIsRecipientPickerOpen(false), 120)} onChange={(event) => { setRecipientDraft(event.target.value); setIsRecipientPickerOpen(true); }} onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === "," || event.key === ";") { event.preventDefault(); if (recipientSuggestions.length && recipientDraft.trim()) addRecipient(recipientSuggestions[0]); else addTypedRecipient(); }
                  if (event.key === "Backspace" && !recipientDraft && selectedRecipients.length) setSelectedRecipients((current) => current.slice(0, -1));
                  if (event.key === "Escape") setIsRecipientPickerOpen(false);
                }} placeholder={selectedRecipients.length ? "Adicionar destinatário..." : "Digite um nome ou e-mail"} role="combobox" aria-autocomplete="list" aria-expanded={isRecipientPickerOpen && recipientSuggestions.length > 0} aria-controls="status-email-suggestions" />
              </div>
              {isRecipientPickerOpen && recipientDraft.trim() && <div id="status-email-suggestions" role="listbox" className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-white py-1 shadow-lg">
                {recipientSuggestions.map((manager) => <button type="button" role="option" aria-selected="false" key={manager.id} className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-slate-50 focus:bg-slate-50 focus:outline-none" onMouseDown={(event) => event.preventDefault()} onClick={() => addRecipient(manager)}>
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-50 text-xs font-semibold text-brand">{manager.nome.trim().charAt(0).toLocaleUpperCase()}</span>
                  <span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-900">{manager.nome}{manager.role === "ADMIN" ? " (ADMIN)" : ""}</span><span className="block truncate text-xs text-slate-500">{manager.email}</span></span>
                </button>)}
                {/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientDraft.trim()) && !recipientSuggestions.some((manager) => manager.email.toLowerCase() === recipientDraft.trim().toLowerCase()) && <button type="button" role="option" aria-selected="false" className="w-full border-t border-slate-100 px-3 py-2 text-left text-sm text-brand hover:bg-slate-50" onMouseDown={(event) => event.preventDefault()} onClick={addTypedRecipient}>Adicionar <strong>{recipientDraft.trim()}</strong></button>}
              </div>}
            </div>
            <span className="text-xs text-slate-500">Digite para buscar uma pessoa ou informe um endereço externo. Pressione Enter ou vírgula para adicionar.</span>
          </div>
          <label className="approval-field"><span className="approval-field-label">Motivo da alteração</span><textarea className="approval-field-control" value={communication.reason} onChange={(event) => setCommunication((current) => ({ ...current, reason: event.target.value }))} rows={3} maxLength={500} placeholder="Explique por que o status está sendo alterado" required /></label>
          <label className="approval-field"><span className="approval-field-label">Mensagem adicional <span className="text-xs font-normal text-slate-500">(opcional)</span></span><textarea className="approval-field-control" value={communication.message} onChange={(event) => setCommunication((current) => ({ ...current, message: event.target.value }))} rows={3} maxLength={2000} placeholder="Inclua orientações para os destinatários" /></label>
          <label className="approval-field"><span className="approval-field-label">Imagem no corpo do e-mail <span className="text-xs font-normal text-slate-500">(opcional, até 5 MB)</span></span><input className="approval-field-control" type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(event) => setCommunicationImage(event.target.files?.[0] ?? null)} />{communicationImage && <span className="text-xs font-semibold text-blue-700">Selecionada: {communicationImage.name}</span>}</label>
          <p className="text-xs text-slate-500">O e-mail incluirá número, código, fornecedor, valor, emissão, status anterior, novo status e motivo.</p>
          </>}
          <button type="button" className="btn-primary w-full" onClick={sendStatusCommunication} disabled={isSendingCommunication || communication.status === invoice.status || (isCompletedWorkflow && communication.status === "PROCESSADO" ? !codigoDelphiProcessing.trim() : (!selectedRecipients.length && !recipientDraftIsValidEmail) || (Boolean(recipientDraft.trim()) && !recipientDraftIsValidEmail) || !communication.reason.trim())}>{isSendingCommunication ? "Salvando..." : isCompletedWorkflow && communication.status === "DADOS_INCONSISTENTES" ? "Sinalizar inconsistência e enviar e-mail" : isCompletedWorkflow ? "Marcar como processada" : "Alterar status e enviar e-mail"}</button>
  </section>;
}
