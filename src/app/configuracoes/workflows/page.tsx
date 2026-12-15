"use client";

import { useCallback, useEffect, useState } from "react";
import { AppLayout } from "@/components/ui-kit";
import { MainHeader } from "@/app/components/main-header";
import { DOCUMENT_TYPE_LABEL } from "@/app/components/fiscal-document-labels";
import { isDocumentType, type DocumentType } from "@/lib/workflow/field-catalog";
import { createNfseWorkflowExample } from "@/lib/workflow/settings-presets";

type Field = { key: string; label: string; editable: boolean };
type Policy = { key: string; mode: "HIDDEN" | "READ_ONLY" | "EDITABLE"; required: boolean };
type ResponsibilityMode = "SUPPLIER_MANAGERS" | "SELECTED_USERS";
type Step = { name: string; responsibilityMode: ResponsibilityMode; managerIds: string[]; nextGroupIds: string[]; consultationScope: "ASSIGNED" | "ALL"; requiresPurchaseOrder: boolean; fields: Policy[] };
type Manager = { id: string; nome: string; ativo: boolean; role: string };
type ApprovalGroup = { id: string; name: string; active: boolean; members: Array<{ manager: Manager }> };
type Version = { id: string; number: number; status: string; revision: number; steps: Array<{ id: string; position: number; name: string; responsibilityMode: ResponsibilityMode; responsibleManagers: Array<{ manager: { id: string; nome: string } }>; allowedNextGroups: Array<{ group: { id: string; name: string; active: boolean } }>; consultationScope: "ASSIGNED" | "ALL"; requiresPurchaseOrder: boolean; fields: Array<{ fieldKey: string; mode: Policy["mode"]; required: boolean }> }> };
type Workflow = { id: string; activeVersionId: string | null; versions: Version[] };
type PendingInvoice = { id: string; numeroNota: string; status: string; observacaoValidacao: string | null; fornecedor: { nome: string } | null; workflowExecution?: unknown };
type Notification = { id: string; recipient: string; status: string; task: { step: { name: string }; execution: { invoice: { numeroNota: string } } }; attempts: Array<{ error: string | null }> };
type AuditEvent = { id: string; action: string; actorName: string; createdAt: string; versionId: string | null };
type Attempt = { id: string; status: string; error: string | null; createdAt: string };

export default function WorkflowSettingsPage() {
  const [documentType, setDocumentType] = useState<DocumentType>("NFSE");
  return <WorkflowTypeSettings key={documentType} documentType={documentType} onTypeChange={setDocumentType} />;
}

function WorkflowTypeSettings({ documentType, onTypeChange }: { documentType: DocumentType; onTypeChange: (value: DocumentType) => void }) {
  const isNfse = documentType === "NFSE";
  const [fields, setFields] = useState<Field[]>([]);
  const [managers, setManagers] = useState<Manager[]>([]);
  const [groups, setGroups] = useState<ApprovalGroup[]>([]);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupMemberIds, setNewGroupMemberIds] = useState<string[]>([]);
  const [editingGroup, setEditingGroup] = useState<{ id: string; name: string; active: boolean; memberIds: string[] } | null>(null);
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [feedback, setFeedback] = useState<{ text: string; tone: "success" | "error" | "info" } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingToWorkflow, setSendingToWorkflow] = useState(false);
  const [pendingInvoices, setPendingInvoices] = useState<PendingInvoice[]>([]);
  const [inconsistentInvoices, setInconsistentInvoices] = useState<PendingInvoice[]>([]);
  const [selectedInvoices, setSelectedInvoices] = useState<string[]>([]);
  const [selectedInconsistentInvoices, setSelectedInconsistentInvoices] = useState<string[]>([]);
  const [inconsistentDestinations, setInconsistentDestinations] = useState<Record<string, string>>({});
  const [invoicePage, setInvoicePage] = useState(1);
  const [invoicePages, setInvoicePages] = useState(1);
  const [inconsistentPage, setInconsistentPage] = useState(1);
  const [inconsistentPages, setInconsistentPages] = useState(1);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [audit, setAudit] = useState<AuditEvent[] | null>(null);
  const [attempts, setAttempts] = useState<{ notificationId: string; items: Attempt[]; page: number; totalPages: number } | null>(null);
  const [section, setSection] = useState<"configurar" | "notas" | "avisos" | "grupos">("configurar");
  const [versionsExpanded, setVersionsExpanded] = useState(false);
  const workflowChecks = [
    { label: "Etapas com nome e responsável", done: steps.length > 0 && steps.every((step) => Boolean(step.name.trim() && (step.responsibilityMode === "SUPPLIER_MANAGERS" || step.managerIds.length > 0))) },
    ...(isNfse ? [
      { label: "Avaliação obrigatória em uma etapa", done: steps.some((step) => step.fields.some((field) => field.key === "serviceEvaluation" && field.mode === "EDITABLE" && field.required)) },
      { label: "Data obrigatória e OC ou contrato editável no fluxo", done: steps.some((step) => step.fields.some((field) => field.key === "dataPagamento" && field.mode === "EDITABLE" && field.required)) && steps.some((step) => step.requiresPurchaseOrder && step.fields.some((field) => ["ordemCompra", "ocContrato"].includes(field.key) && field.mode === "EDITABLE")) },
      { label: "Data de pagamento editável na última etapa", done: Boolean(steps.at(-1)?.fields.some((field) => field.key === "dataPagamento" && field.mode === "EDITABLE")) }
    ] : [{ label: "OC ou contrato editáveis nas etapas que os exigem", done: steps.every((step) => !step.requiresPurchaseOrder || step.fields.some((field) => ["ordemCompra", "ocContrato"].includes(field.key) && field.mode === "EDITABLE")) }])
  ];
  const activeVersion = workflow?.versions.find((version) => version.id === workflow.activeVersionId);

  const refresh = useCallback(async (page: number, inconsistentPageNumber = 1) => {
    const typeQuery = `documentType=${documentType}`;
    const [catalogResponse, managersResponse, workflowResponse, invoicesResponse, inconsistentResponse, notificationsResponse, groupsResponse] = await Promise.all([
      fetch(`/api/workflows/field-catalog?${typeQuery}`), fetch("/api/gestores"), fetch(`/api/workflows?${typeQuery}`),
      fetch(`/api/notas/minhas?${typeQuery}&status=AGUARDANDO_APROVACAO&workflowStatus=WAITING&pageSize=100&page=${page}`),
      isNfse ? fetch(`/api/notas/minhas?${typeQuery}&status=DADOS_INCONSISTENTES&workflowStatus=WAITING&pageSize=100&page=${inconsistentPageNumber}`) : null,
      fetch("/api/workflows/notifications"), fetch("/api/workflow-groups")
    ]);
    const responses = [catalogResponse, managersResponse, workflowResponse, invoicesResponse, inconsistentResponse, notificationsResponse, groupsResponse];
    if (responses.some((response) => response?.status === 401 || response?.status === 403)) throw new Error("O acesso à configuração exige uma sessão de administrador.");
    if (responses.some((response) => response && !response.ok)) throw new Error("Não foi possível carregar a configuração.");
    const catalog = await catalogResponse.json();
    const users: Manager[] = await managersResponse.json();
    const data = await workflowResponse.json();
    const invoices = await invoicesResponse.json();
    const inconsistent = inconsistentResponse ? await inconsistentResponse.json() : null;
    const notificationData = await notificationsResponse.json();
    const groupData = await groupsResponse.json();
    setFields(catalog.fields);
    setManagers(users.filter((user) => user.ativo && (user.role === "ADMIN" || user.role === "GESTOR")));
    setGroups(groupData.groups);
    setWorkflow(data.workflow);
    setNotifications(notificationData.items);
    setPendingInvoices((invoices.items as PendingInvoice[]).filter((invoice) => !invoice.workflowExecution));
    setInconsistentInvoices(inconsistent?.items ?? []);
    setInvoicePage(invoices.pagination.page);
    setInvoicePages(invoices.pagination.totalPages);
    setInconsistentPage(inconsistent?.pagination.page ?? 1);
    setInconsistentPages(inconsistent?.pagination.totalPages ?? 1);
  }, [documentType, isNfse]);

  const showFeedback = useCallback((text: string, tone: "success" | "error" | "info" = "success") => {
    setFeedback({ text, tone });
  }, []);
  function clearFeedback() { setFeedback(null); }

  function changeType(value: string) {
    if (!isDocumentType(value) || value === documentType) return;
    if (steps.length && !window.confirm("Trocar o tipo de documento descarta as alterações ainda não salvas nesta tela. Deseja continuar?")) return;
    onTypeChange(value);
  }

  useEffect(() => { refresh(1).catch((error) => showFeedback(error.message, "error")).finally(() => setLoading(false)); }, [refresh, showFeedback]);

  function updateStep(index: number, update: Partial<Step>) {
    setSteps((current) => current.map((step, i) => i === index ? { ...step, ...update } : step));
  }
  function addStep() {
    setSteps((current) => [...current, { name: "", responsibilityMode: "SELECTED_USERS", managerIds: [], nextGroupIds: [], consultationScope: "ASSIGNED", requiresPurchaseOrder: false, fields: fields.map((field) => ({ key: field.key, mode: "READ_ONLY", required: false })) }]);
  }
  function createExample() {
    setSteps(createNfseWorkflowExample(fields).map((step) => ({ ...step, nextGroupIds: step.nextGroupIds ?? [] })));
    showFeedback("Exemplo criado. Escolha os responsáveis e ajuste os campos de cada etapa.", "info");
  }
  function copyVersion(version: Version) {
    setSteps(version.steps.map((step) => ({ name: step.name, responsibilityMode: step.responsibilityMode, managerIds: step.responsibleManagers.map(({ manager }) => manager.id), nextGroupIds: step.allowedNextGroups.map(({ group }) => group.id), consultationScope: step.consultationScope, requiresPurchaseOrder: step.requiresPurchaseOrder, fields: fields.map((field) => {
      const existing = step.fields.find((policy) => policy.fieldKey === field.key);
      return { key: field.key, mode: existing?.mode ?? "HIDDEN", required: existing?.required ?? false };
    }) })));
    setSection("configurar");
    showFeedback(`Versão ${version.number} copiada. Revise as etapas e salve para criar um novo rascunho.`, "info");
  }
  function updatePolicy(index: number, key: string, changes: Partial<Policy>) {
    const next = steps[index].fields.map((field) => field.key === key ? { ...field, ...changes } : field);
    updateStep(index, { fields: next });
  }
  function moveStep(index: number, offset: number) {
    setSteps((current) => { const next = [...current]; const target = index + offset; if (target < 0 || target >= next.length) return current; [next[index], next[target]] = [next[target], next[index]]; return next; });
  }
  async function createDraft() {
    const invalidStep = steps.findIndex((step) => !step.name.trim() || (step.responsibilityMode === "SELECTED_USERS" && !step.managerIds.length));
    if (invalidStep >= 0) { showFeedback(`Na etapa ${invalidStep + 1}, preencha o nome e escolha o responsável.`, "error"); return; }
    if (steps.at(-1)?.nextGroupIds.length) { showFeedback("A última etapa não pode encaminhar para uma próxima etapa.", "error"); return; }
    setSaving(true); clearFeedback();
    try {
      const response = await fetch("/api/workflows", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentType, steps }) });
      const data = await response.json();
      if (!response.ok) throw new Error([data.error, ...(data.details?.formErrors ?? []), ...Object.values(data.details?.fieldErrors ?? {}).flat()].filter(Boolean).join(" ") || "Não foi possível salvar o rascunho.");
      setSteps([]);
      await refresh(invoicePage); setVersionsExpanded(true); showFeedback(`Rascunho ${data.version.number} criado. Revise a versão e publique quando estiver pronto.`);
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao salvar.", "error"); } finally { setSaving(false); }
  }
  function startEditGroup(group: ApprovalGroup) {
    setEditingGroup({ id: group.id, name: group.name, active: group.active, memberIds: group.members.map(({ manager }) => manager.id) });
  }
  async function saveGroup(groupId?: string) {
    const form = groupId ? editingGroup : { name: newGroupName, active: true, memberIds: newGroupMemberIds };
    if (!form || !form.name.trim()) { showFeedback("Informe o nome do grupo.", "error"); return; }
    if (!form.memberIds.length) { showFeedback("Selecione ao menos um membro.", "error"); return; }
    setSaving(true); clearFeedback();
    try {
      const response = await fetch(groupId ? `/api/workflow-groups/${groupId}` : "/api/workflow-groups", { method: groupId ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: form.name, memberIds: form.memberIds, ...(groupId ? { active: form.active } : {}) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível salvar o grupo.");
      setNewGroupName(""); setNewGroupMemberIds([]); setEditingGroup(null);
      await refresh(invoicePage, inconsistentPage); showFeedback(`Grupo ${data.group.name} salvo.`);
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao salvar o grupo.", "error"); } finally { setSaving(false); }
  }
  async function publish(version: Version) {
    if (!workflow) return;
    setSaving(true); clearFeedback();
    try {
      const response = await fetch(`/api/workflows/${workflow.id}/versions/${version.id}/publish`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ revision: version.revision }) });
      const data = await response.json();
      if (!response.ok) throw new Error([...(data.details?.formErrors ?? []), ...Object.values(data.details?.fieldErrors ?? {}).flat()].filter(Boolean).join(" ") || data.error || "Não foi possível publicar.");
      await refresh(invoicePage); showFeedback(`Versão ${version.number} publicada.`);
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao publicar.", "error"); } finally { setSaving(false); }
  }
  async function enrollSelected() {
    setSaving(true); setSendingToWorkflow(true); clearFeedback();
    try {
      const response = await fetch("/api/workflows/enroll", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ selections: selectedInvoices.map((invoiceId) => ({ invoiceId, ...(inconsistentDestinations[invoiceId] ? { stepId: inconsistentDestinations[invoiceId] } : {}) })) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível encaminhar as notas.");
      const failed = data.results.filter((result: { success: boolean }) => !result.success);
      showFeedback(`${data.results.length - failed.length} nota(s) encaminhada(s). ${failed.map((item: { invoiceId: string; error: string }) => `${item.invoiceId}: ${item.error}`).join(" ")}`, failed.length ? "info" : "success");
      const failedIds = failed.map((item: { invoiceId: string }) => item.invoiceId);
      setSelectedInvoices(failedIds);
      setSelectedInconsistentInvoices((current) => current.filter((id) => failedIds.includes(id)));
      setInconsistentDestinations((current) => Object.fromEntries(Object.entries(current).filter(([id]) => failedIds.includes(id))));
      await refresh(invoicePage, inconsistentPage);
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao encaminhar.", "error"); } finally { setSendingToWorkflow(false); setSaving(false); }
  }
  async function processNotifications() {
    setSaving(true); clearFeedback();
    try {
      const response = await fetch("/api/workflows/notifications/process", { method: "POST" });
      if (!response.ok) throw new Error("Não foi possível processar os avisos.");
      await refresh(invoicePage); showFeedback("Fila de avisos processada. Confira o resultado de cada envio.");
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao processar avisos.", "error"); } finally { setSaving(false); }
  }
  async function retryNotification(item: Notification) {
    if (item.status === "UNCERTAIN" && !window.confirm("O aviso anterior pode ter sido entregue. Confirma que deseja tentar novamente?")) return;
    const reason = window.prompt("Informe o motivo do reenvio:")?.trim();
    if (!reason) return;
    setSaving(true); clearFeedback();
    try {
      const response = await fetch(`/api/workflows/notifications/${item.id}/retry`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason, confirmPossibleDuplicate: item.status === "UNCERTAIN" }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Não foi possível solicitar o reenvio.");
      await refresh(invoicePage); showFeedback("Reenvio solicitado. Confira o resultado na lista.");
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao reenviar.", "error"); } finally { setSaving(false); }
  }
  async function loadAudit() {
    if (!workflow) return;
    try {
      const response = await fetch(`/api/workflows/${workflow.id}/audit`);
      if (!response.ok) throw new Error("Não foi possível carregar a auditoria.");
      const data = await response.json(); setAudit(data.events);
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao carregar auditoria.", "error"); }
  }
  async function loadAttempts(notificationId: string, page = 1) {
    try {
      const response = await fetch(`/api/workflows/notifications/${notificationId}/attempts?page=${page}`);
      if (!response.ok) throw new Error("Não foi possível carregar as tentativas.");
      const data = await response.json();
      setAttempts({ notificationId, items: data.items, page: data.pagination.page, totalPages: data.pagination.totalPages });
    } catch (error) { showFeedback(error instanceof Error ? error.message : "Erro ao carregar tentativas.", "error"); }
  }

  return <AppLayout>
    <MainHeader title="Workflow de aprovação" subtitle="Configure as etapas para cada tipo de documento fiscal." />
    <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <label className="block max-w-xs">Tipo de documento
        <select value={documentType} disabled={saving} onChange={(event) => changeType(event.target.value)}>
          {Object.entries(DOCUMENT_TYPE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {feedback && <div role={feedback.tone === "error" ? "alert" : "status"} aria-live={feedback.tone === "error" ? "assertive" : "polite"} className={`sticky top-24 z-30 rounded border p-3 text-sm shadow-card sm:top-2 ${feedback.tone === "error" ? "border-rose-300 bg-rose-50 font-medium text-rose-950" : feedback.tone === "success" ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-slate-300 bg-white text-slate-800"}`}><div className="flex items-start justify-between gap-3"><p>{feedback.text}</p><button type="button" className="shrink-0 rounded px-2 py-1 text-xs font-semibold underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2" onClick={clearFeedback} aria-label="Fechar mensagem">Fechar</button></div></div>}
      {loading ? <p role="status">Carregando configuração de {DOCUMENT_TYPE_LABEL[documentType]}…</p> : !fields.length ? <div className="space-y-3"><p>Não foi possível carregar os dados necessários para configurar o fluxo.</p><button type="button" className="btn-secondary" onClick={() => { setLoading(true); refresh(1).catch((error) => showFeedback(error.message, "error")).finally(() => setLoading(false)); }}>Tentar novamente</button></div> : <>
        <nav aria-label="Áreas do workflow" className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
          {([ ["configurar", "Configurar fluxo"], ["grupos", "Grupos de aprovadores"], ["notas", "Encaminhar notas"], ["avisos", "Acompanhar e-mails"] ] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={section === key} className={section === key ? "btn-primary" : "btn-secondary"} onClick={() => setSection(key)}>{label}</button>)}
        </nav>
        {section === "grupos" && <section className="space-y-5"><div><h2 className="text-xl font-semibold">Grupos de aprovadores</h2><p className="text-sm text-slate-600">Cadastre os grupos usados no encaminhamento do workflow. A composição alterada passa a valer para tarefas abertas quando os gestores forem sincronizados.</p></div>
          <fieldset className="space-y-3 rounded border border-slate-200 bg-white p-4"><legend className="px-2 font-semibold">Novo grupo</legend><label className="approval-field"><span className="approval-field-label">Nome do grupo</span><input className="approval-field-control" value={newGroupName} onChange={(event) => setNewGroupName(event.target.value)} /></label><fieldset className="space-y-2"><legend className="text-sm font-semibold">Membros ativos</legend><div className="grid gap-2 sm:grid-cols-2">{managers.map((member) => <label key={member.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={newGroupMemberIds.includes(member.id)} onChange={(event) => setNewGroupMemberIds((current) => event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id))} />{member.nome}{member.role === "ADMIN" ? " (ADMIN)" : ""}</label>)}</div></fieldset><button type="button" className="btn-primary" disabled={saving} onClick={() => saveGroup()}>Cadastrar grupo</button></fieldset>
          {groups.length ? <ul className="space-y-3">{groups.map((group) => <li key={group.id} className="rounded border border-slate-200 bg-white p-4">{editingGroup?.id === group.id ? <div className="space-y-3"><label className="approval-field"><span className="approval-field-label">Nome do grupo</span><input className="approval-field-control" value={editingGroup.name} onChange={(event) => setEditingGroup({ ...editingGroup, name: event.target.value })} /></label><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editingGroup.active} onChange={(event) => setEditingGroup({ ...editingGroup, active: event.target.checked })} /> Grupo ativo</label><fieldset className="space-y-2"><legend className="text-sm font-semibold">Membros</legend><div className="grid gap-2 sm:grid-cols-2">{managers.map((member) => <label key={member.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editingGroup.memberIds.includes(member.id)} onChange={(event) => setEditingGroup({ ...editingGroup, memberIds: event.target.checked ? [...editingGroup.memberIds, member.id] : editingGroup.memberIds.filter((id) => id !== member.id) })} />{member.nome}{member.role === "ADMIN" ? " (ADMIN)" : ""}</label>)}{group.members.filter(({ manager: member }) => !member.ativo && editingGroup.memberIds.includes(member.id)).map(({ manager: member }) => <label key={member.id} className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked onChange={() => setEditingGroup({ ...editingGroup, memberIds: editingGroup.memberIds.filter((id) => id !== member.id) })} />{member.nome} · Conta inativa (remover)</label>)}</div></fieldset><div className="flex gap-2"><button type="button" className="btn-primary" disabled={saving} onClick={() => saveGroup(group.id)}>Salvar alterações</button><button type="button" className="btn-secondary" onClick={() => setEditingGroup(null)}>Cancelar</button></div></div> : <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">{group.name}{group.active ? "" : " · Inativo"}</h3><p className="text-sm text-slate-600">{group.members.map(({ manager: member }) => member.nome).join(", ") || "Sem membros"}</p></div><button type="button" className="btn-secondary" disabled={saving} onClick={() => startEditGroup(group)}>Editar grupo</button></div>}</li>)}</ul> : <p className="text-sm text-slate-600">Nenhum grupo cadastrado.</p>}
        </section>}
        {section === "avisos" && <section className="space-y-3"><h2 className="text-xl font-semibold">Avisos de atribuição</h2><p className="text-sm text-slate-600">Envios incertos precisam ser conferidos antes de uma nova tentativa. São exibidos os 100 avisos mais recentes.</p>
          {notifications.length ? <ul className="max-h-60 space-y-2 overflow-y-auto rounded border border-slate-200 bg-white p-3">{notifications.map((item) => <li key={item.id} className="border-b border-slate-100 pb-2 text-sm">Nota {item.task.execution.invoice.numeroNota} · {item.task.step.name} · {item.recipient} · {({ PENDING: "Pendente", PROCESSING: "Em envio", ACCEPTED: "Aceito pelo provedor", SIMULATED: "Simulado", FAILED: "Falhou", UNCERTAIN: "Resultado incerto" } as Record<string, string>)[item.status] ?? item.status}{item.attempts[0]?.error && <span> · {item.attempts[0].error}</span>}{["FAILED", "UNCERTAIN", "SIMULATED"].includes(item.status) && <button type="button" className="btn-secondary ml-2" disabled={saving} onClick={() => retryNotification(item)}>Reenviar</button>}</li>)}</ul> : <p className="text-sm text-slate-600">Nenhum aviso registrado.</p>}
          <button type="button" className="btn-secondary" disabled={saving} onClick={processNotifications}>Processar avisos pendentes</button>
          {notifications.length > 0 && <label className="approval-field"><span className="approval-field-label">Consultar tentativas de um aviso</span><select className="approval-field-control" value={attempts?.notificationId ?? ""} onChange={(event) => { if (event.target.value) void loadAttempts(event.target.value); else setAttempts(null); }}><option value="">Selecione um aviso</option>{notifications.map((item) => <option key={item.id} value={item.id}>Nota {item.task.execution.invoice.numeroNota} · {item.task.step.name} · {item.recipient}</option>)}</select></label>}
          {attempts && <div className="space-y-2"><ul className="space-y-1 text-sm">{attempts.items.map((attempt) => <li key={attempt.id}>{new Date(attempt.createdAt).toLocaleString("pt-BR")} · {attempt.status}{attempt.error ? ` · ${attempt.error}` : ""}</li>)}</ul><div className="flex items-center gap-2"><button type="button" className="btn-secondary" disabled={attempts.page <= 1} onClick={() => loadAttempts(attempts.notificationId, attempts.page - 1)}>Anterior</button><span className="text-sm">Página {attempts.page} de {attempts.totalPages}</span><button type="button" className="btn-secondary" disabled={attempts.page >= attempts.totalPages} onClick={() => loadAttempts(attempts.notificationId, attempts.page + 1)}>Próxima</button></div></div>}
        </section>}
        {section === "notas" && <section className="space-y-5" aria-busy={sendingToWorkflow}><h2 className="text-xl font-semibold">Encaminhar documentos existentes</h2><p className="text-sm text-slate-600">{isNfse ? "Notas pendentes seguem para a primeira etapa. Para notas inconsistentes, confira o motivo e escolha uma etapa de destino." : `Selecione os documentos de ${DOCUMENT_TYPE_LABEL[documentType]} que aguardam encaminhamento para a primeira etapa.`}</p>
          <div className="space-y-3"><h3 className="font-semibold">Notas pendentes</h3><p className="text-sm text-slate-600">São exibidas até 100 notas por página.</p>
          {pendingInvoices.length ? <ul className="max-h-60 space-y-2 overflow-y-auto rounded border border-slate-200 bg-white p-3">{pendingInvoices.map((invoice) => <li key={invoice.id}><label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={saving || !invoice.fornecedor} checked={selectedInvoices.includes(invoice.id)} onChange={(event) => setSelectedInvoices((current) => event.target.checked ? [...current, invoice.id] : current.filter((id) => id !== invoice.id))} /> Nota {invoice.numeroNota} · {invoice.fornecedor?.nome ?? "Fornecedor pendente"}</label></li>)}</ul> : <p className="text-sm text-slate-600">Nenhuma nota pendente disponível nesta página.</p>}
          <div className="flex items-center gap-2"><button type="button" className="btn-secondary" disabled={saving || invoicePage <= 1} onClick={() => refresh(invoicePage - 1, inconsistentPage).catch((error) => showFeedback(error.message, "error"))}>Anterior</button><span className="text-sm">Página {invoicePage} de {invoicePages}</span><button type="button" className="btn-secondary" disabled={saving || invoicePage >= invoicePages} onClick={() => refresh(invoicePage + 1, inconsistentPage).catch((error) => showFeedback(error.message, "error"))}>Próxima</button></div></div>
          {isNfse && <div className="space-y-3"><h3 className="font-semibold">Notas com dados inconsistentes</h3><p className="text-sm text-slate-600">Confira o motivo registrado e selecione para qual etapa encaminhar. São exibidas até 100 notas por página.</p>
          {inconsistentInvoices.length ? <ul className="max-h-96 space-y-3 overflow-y-auto rounded border border-slate-200 bg-white p-3">{inconsistentInvoices.map((invoice) => <li key={invoice.id} className="rounded border border-slate-100 p-3"><label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" disabled={saving || !invoice.fornecedor} checked={selectedInvoices.includes(invoice.id)} onChange={(event) => { setSelectedInvoices((current) => event.target.checked ? [...current, invoice.id] : current.filter((id) => id !== invoice.id)); setSelectedInconsistentInvoices((current) => event.target.checked ? [...current, invoice.id] : current.filter((id) => id !== invoice.id)); }} /> Nota {invoice.numeroNota} · {invoice.fornecedor?.nome ?? "Fornecedor pendente"}</label><p className="mt-2 text-sm text-slate-700"><span className="font-semibold">Motivo enviado:</span> {invoice.observacaoValidacao?.trim() || "Motivo não registrado."}</p><label className="approval-field mt-2"><span className="approval-field-label">Etapa de destino para a nota {invoice.numeroNota}</span><select className="approval-field-control" value={inconsistentDestinations[invoice.id] ?? ""} disabled={saving || !activeVersion} onChange={(event) => setInconsistentDestinations((current) => ({ ...current, [invoice.id]: event.target.value }))}><option value="">Selecione uma etapa</option>{activeVersion?.steps.map((step) => <option value={step.id} key={step.id}>Etapa {step.position} · {step.name}</option>)}</select></label></li>)}</ul> : <p className="text-sm text-slate-600">Nenhuma nota inconsistente disponível nesta página.</p>}
          <div className="flex items-center gap-2"><button type="button" className="btn-secondary" disabled={saving || inconsistentPage <= 1} onClick={() => refresh(invoicePage, inconsistentPage - 1).catch((error) => showFeedback(error.message, "error"))}>Anterior</button><span className="text-sm">Página {inconsistentPage} de {inconsistentPages}</span><button type="button" className="btn-secondary" disabled={saving || inconsistentPage >= inconsistentPages} onClick={() => refresh(invoicePage, inconsistentPage + 1).catch((error) => showFeedback(error.message, "error"))}>Próxima</button></div></div>}
          {selectedInconsistentInvoices.some((id) => !inconsistentDestinations[id]) && <p className="text-sm text-amber-800" role="status">Escolha uma etapa para cada nota inconsistente selecionada.</p>}
          {sendingToWorkflow && <div role="status" aria-live="polite" className="space-y-3 rounded border border-sky-200 bg-sky-50 p-4">
            <p className="text-sm font-medium text-sky-950">Encaminhando {selectedInvoices.length} nota(s) para o workflow. Isso pode levar alguns instantes.</p>
            <div aria-hidden="true" className="space-y-2 animate-pulse motion-reduce:animate-none">
              <div className="h-3 w-2/3 rounded bg-sky-200" />
              <div className="h-3 w-full rounded bg-sky-100" />
              <div className="h-3 w-4/5 rounded bg-sky-100" />
            </div>
          </div>}
          <button type="button" className="btn-secondary" disabled={saving || !selectedInvoices.length || !workflow?.activeVersionId || selectedInconsistentInvoices.some((id) => !inconsistentDestinations[id])} onClick={enrollSelected}>{sendingToWorkflow ? "Encaminhando…" : "Encaminhar selecionadas"}</button>
        </section>}
        {section === "configurar" && <><section className="space-y-3 rounded border border-slate-200 bg-white p-4"><div><h2 className="text-xl font-semibold">Workflow de {DOCUMENT_TYPE_LABEL[documentType]}</h2><p className="text-sm text-slate-600">Monte as etapas na ordem de aprovação, escolha quem atua em cada uma e configure os campos que cada responsável pode preencher.</p></div>
          {workflow?.versions.length ? <details open={versionsExpanded} onToggle={(event) => setVersionsExpanded(event.currentTarget.open)} className="rounded border border-slate-200 bg-slate-50 p-3"><summary className="cursor-pointer font-semibold">Versões e publicação <span className="text-sm font-normal text-slate-600">· {workflow.versions.length} versão(ões){workflow.activeVersionId ? " · há uma versão vigente" : ""}</span></summary><ul className="mt-3 space-y-2">{workflow.versions.map((version) => <li key={version.id} className="flex flex-wrap items-center justify-between gap-3 rounded border border-slate-200 bg-white p-3"><span>Versão {version.number} · {workflow.activeVersionId === version.id ? "Vigente" : version.status === "DRAFT" ? "Rascunho" : "Publicada"}</span><div className="flex flex-wrap gap-2"><button type="button" className="btn-secondary" disabled={saving} onClick={() => copyVersion(version)}>Copiar para editar</button>{version.status === "DRAFT" && <button type="button" className="btn-secondary" disabled={saving} onClick={() => publish(version)}>Publicar</button>}</div></li>)}</ul>
            {workflow && <button type="button" className="btn-secondary mt-3" onClick={loadAudit}>Consultar auditoria</button>}{audit && <ul className="mt-3 space-y-1 text-sm">{audit.map((event) => <li key={event.id}>{new Date(event.createdAt).toLocaleString("pt-BR")} · {event.actorName} · {event.action === "DRAFT_CREATED" ? "Criou rascunho" : event.action === "VERSION_PUBLISHED" ? "Publicou versão" : event.action}</li>)}</ul>}
          </details> : <p className="text-sm text-slate-600">Ainda não há versões. Configure as etapas abaixo e salve o primeiro rascunho.</p>}
        </section>
        <section className="space-y-4"><div><h2 className="text-xl font-semibold">Configure as etapas</h2><p className="text-sm text-slate-600">Cada etapa tem uma pessoa responsável. Use “Subir” e “Descer” para definir a ordem em que a nota será encaminhada.</p></div>
          {!steps.length && isNfse && <div className="rounded border border-slate-200 bg-slate-50 p-4"><p className="text-sm text-slate-700">Comece com um exemplo: o gestor avalia o serviço e, em seguida, outro responsável informa a compra e a data de pagamento.</p><button type="button" className="btn-secondary mt-3" onClick={createExample}>Usar exemplo de duas etapas</button></div>}
          {steps.length > 0 && <div className="rounded border border-slate-200 bg-slate-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-semibold">Pronto para publicar?</p><span className="text-xs text-slate-600">{steps.length} etapa(s)</span></div><ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">{workflowChecks.map((check) => <li key={check.label} className={check.done ? "text-emerald-800" : "text-slate-700"}><span aria-hidden="true">{check.done ? "✓" : "○"}</span> <span className="sr-only">{check.done ? "Concluído: " : "Pendente: "}</span>{check.label}</li>)}</ul>{isNfse && <p className="mt-2 text-xs text-slate-600">A data de pagamento também deve ficar editável na etapa final para permitir correção se o prazo passar.</p>}</div>}
          {steps.map((step, index) => <fieldset key={index} className="space-y-4 rounded border border-slate-300 bg-white p-4"><legend className="max-w-full px-2 font-semibold">Etapa {index + 1}{step.name.trim() ? ` · ${step.name.trim()}` : " · Nova etapa"}</legend>
            <div className="grid gap-3 sm:grid-cols-2"><label className="approval-field"><span className="approval-field-label">Nome da etapa</span><input className="approval-field-control" value={step.name} onChange={(event) => updateStep(index, { name: event.target.value })} /></label>
              <label className="approval-field"><span className="approval-field-label">Modo de responsabilidade</span><select className="approval-field-control" value={step.responsibilityMode} onChange={(event) => updateStep(index, { responsibilityMode: event.target.value as ResponsibilityMode, managerIds: [] })}><option value="SELECTED_USERS">Lista de usuários do sistema</option><option value="SUPPLIER_MANAGERS">Gestores vinculados ao fornecedor</option></select></label>
              <label className="approval-field"><span className="approval-field-label">Notas que pode consultar</span><select className="approval-field-control" value={step.consultationScope} onChange={(event) => updateStep(index, { consultationScope: event.target.value as Step["consultationScope"] })}><option value="ASSIGNED">Somente atribuídas</option><option value="ALL">Todas</option></select></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={step.requiresPurchaseOrder} onChange={(event) => updateStep(index, { requiresPurchaseOrder: event.target.checked })} /> Exigir OC ou contrato nesta etapa</label></div>
            {index < steps.length - 1 && <fieldset className="space-y-2 rounded border border-sky-200 bg-sky-50 p-3"><legend className="px-1 text-sm font-semibold">Grupos permitidos para a próxima etapa: {steps[index + 1].name.trim() || `Etapa ${index + 2}`}</legend><p className="text-xs text-slate-700">Ao concluir esta etapa, o aprovador escolhe um grupo. O workflow cria uma tarefa para cada membro elegível; não é necessário vínculo com o fornecedor da nota.</p>{groups.filter((group) => group.active || step.nextGroupIds.includes(group.id)).length ? <div className="grid gap-2 sm:grid-cols-2">{groups.filter((group) => group.active || step.nextGroupIds.includes(group.id)).map((group) => <label key={group.id} className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!group.active && !step.nextGroupIds.includes(group.id)} checked={step.nextGroupIds.includes(group.id)} onChange={(event) => updateStep(index, { nextGroupIds: event.target.checked ? [...step.nextGroupIds, group.id] : step.nextGroupIds.filter((id) => id !== group.id) })} />{group.name}{group.active ? ` · ${group.members.length} membro(s)` : " · Inativo (remova para publicar)"}</label>)}</div> : <p className="text-sm text-slate-600">Cadastre um grupo ativo na seção “Grupos de aprovadores”.</p>}</fieldset>}
            {step.responsibilityMode === "SELECTED_USERS" ? <fieldset className="space-y-2 rounded border border-slate-200 p-3"><legend className="px-1 text-sm font-semibold">Usuários responsáveis</legend><p className="text-xs text-slate-600">Selecione uma ou mais pessoas. Qualquer responsável poderá concluir a etapa.</p><div className="grid gap-2 sm:grid-cols-2">{managers.map((manager) => <label key={manager.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={step.managerIds.includes(manager.id)} onChange={(event) => updateStep(index, { managerIds: event.target.checked ? [...step.managerIds, manager.id] : step.managerIds.filter((id) => id !== manager.id) })} />{manager.nome}{manager.role === "ADMIN" ? " (ADMIN)" : ""}</label>)}</div>{!step.managerIds.length && <p className="text-xs text-rose-700" role="alert">Selecione ao menos um usuário.</p>}</fieldset> : <p className="rounded border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950">As tarefas serão atribuídas aos gestores ativos e administradores vinculados ao fornecedor de cada nota. Se houver mais de um, qualquer um poderá concluir a etapa.</p>}
            <details className="rounded border border-slate-200 p-3"><summary className="cursor-pointer font-semibold">Configurar campos desta etapa <span className="text-sm font-normal text-slate-600">· {step.fields.filter((field) => field.mode === "EDITABLE").length} editável(is), {step.fields.filter((field) => field.mode === "HIDDEN").length} oculto(s)</span></summary><p className="mt-2 text-sm text-slate-600">Escolha o que o responsável pode ver ou preencher. Marque “Obrigatório” apenas para campos editáveis.</p><div className="mt-3 space-y-2">{fields.map((field) => { const policy = step.fields.find((item) => item.key === field.key)!; return <div key={field.key} className="grid items-center gap-2 border-t border-slate-100 py-2 sm:grid-cols-[1fr_12rem_9rem]"><span className="text-sm">{field.label}</span><label className="text-sm"><span className="sr-only">Visibilidade de {field.label}</span><select className="approval-field-control" value={policy.mode} onChange={(event) => { const mode = event.target.value as Policy["mode"]; updatePolicy(index, field.key, { mode, required: mode === "EDITABLE" && policy.required }); }}><option value="HIDDEN">Oculto</option><option value="READ_ONLY">Somente leitura</option>{field.editable && <option value="EDITABLE">Editável</option>}</select></label><label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={policy.mode !== "EDITABLE"} checked={policy.required} onChange={(event) => updatePolicy(index, field.key, { required: event.target.checked })} /> Obrigatório</label></div>; })}</div></details>
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3"><button type="button" className="btn-secondary" disabled={index === 0} onClick={() => moveStep(index, -1)}>Subir etapa</button><button type="button" className="btn-secondary" disabled={index === steps.length - 1} onClick={() => moveStep(index, 1)}>Descer etapa</button><button type="button" className="btn-secondary" onClick={() => setSteps((current) => current.filter((_, i) => i !== index))}>Remover etapa</button></div>
          </fieldset>)}
          <div className="sticky bottom-2 z-20 flex flex-wrap items-center gap-3 rounded border border-slate-200 bg-white/95 p-3 shadow-card backdrop-blur"><button type="button" className="btn-secondary" onClick={addStep}>Adicionar etapa</button><button type="button" className="btn-primary" disabled={saving || !steps.length} onClick={createDraft}>{saving ? "Salvando…" : "Salvar rascunho"}</button><p className="text-xs text-slate-600">Depois de salvar, publique a versão no painel acima.</p></div>
        </section></>}
      </>}
    </main>
  </AppLayout>;
}


