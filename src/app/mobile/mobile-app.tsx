"use client";

import { ApprovalAlert } from "@/app/components/approval-alert";
import { validateApproval } from "@/lib/approval-validation";
import { submitApproval } from "@/lib/approval-request";
import { type ReactNode, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { InvoiceRejectionDialog } from "@/app/components/invoice-rejection-dialog";
import { WorkflowApprovalFields, type ApprovalEvaluation, type ApprovalFieldPolicy } from "@/app/components/workflow-approval-fields";
import { workflowFields, type DocumentType } from "@/lib/workflow/field-catalog";
import { paymentDateAtSaoPauloNoon } from "@/lib/payment-date";
import type { PaginationMetadata } from "@/lib/pagination";
import { disableDevicePush } from "./device";
import { useMobileUpdate } from "./use-mobile-update";

type Manager = { id: string; nome: string; role: string };
type Execution = { id: string; revision: number };
type Note = Record<string, unknown> & {
  id: string; numeroNota: string; documentType: DocumentType | null; status: string;
  fornecedor: { nome: string } | null;
  workflowExecution: null | Execution & { status: string; tasks: { managerId: string; step: { name: string; fields: ApprovalFieldPolicy[] } }[] };
  adminReview: { status: string } | null;
};
type Listing = { items: Note[]; pagination: PaginationMetadata };
type Context = {
  canComplete: boolean; execution: Execution;
  currentStep: {
    name: string;
    fields: ApprovalFieldPolicy[];
    requiresPurchaseOrder: boolean;
    nextGroupSelection?: { required: boolean; nextStepName: string; options: { id: string; name: string }[] } | null;
  };
  invoice: Record<string, unknown> & { serviceEvaluation?: Omit<ApprovalEvaluation, "qualifica"> & { qualifica: boolean | null } };
};

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...options });
  if (res.status === 401 && !url.startsWith("/api/auth/")) window.location.reload();
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || "Não foi possível concluir. Tente novamente.");
  return data;
}

function send(body: unknown, method = "POST") {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export default function MobileApp({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<Manager | null>(null);
  const [busy, setBusy] = useState(true);
  const [editingLogin, setEditingLogin] = useState(false);
  const [note, setNote] = useState<Note>();
  useMobileUpdate(busy || !!note || (!user && editingLogin));
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/me", { signal: controller.signal, cache: "no-store" }).then(async res => {
      if (res.status === 401) return;
      if (!res.ok) throw new Error();
      setUser((await res.json()).manager);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Falha ao verificar a sessão. Entre novamente.");
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  async function authenticate(form?: FormData) {
    setBusy(true);
    setError("");
    try {
      if (form) {
        const data = await request<{ manager: Manager }>("/api/auth/login", send(Object.fromEntries(form)));
        setUser(data.manager);
      } else {
        await disableDevicePush();
        await request("/api/auth/logout", { method: "POST" });
        window.location.replace("/mobile");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha na conexão.");
    } finally { setBusy(false); }
  }

  return <main className="mx-auto min-h-screen max-w-xl space-y-5 break-words px-4 py-6 text-on-surface">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0"><h1 className="text-2xl font-bold text-primary">Aprovações</h1>
        {user && <p className="text-sm text-slate-600">{user.nome}</p>}</div>
      {user && <button className="btn-secondary !w-auto shrink-0" disabled={busy} onClick={() => void authenticate()}>Sair</button>}
    </header>
    {error && <p role="alert" className="text-rose-800">{error}</p>}
    {!user ? <form className="space-y-5 rounded-xl border bg-white p-5" onInput={() => setEditingLogin(true)} onSubmit={e => {
      e.preventDefault();
      void authenticate(new FormData(e.currentTarget));
    }}>
      <label className="approval-field">E-mail<input className="approval-field-control" name="email" autoComplete="username" type="email" required /></label>
      <label className="approval-field">Senha<input className="approval-field-control" type="password" autoComplete="current-password" name="senha" required /></label>
      <button disabled={busy} className="btn-primary w-full">{busy ? "Verificando…" : "Entrar"}</button>
    </form> : user.role !== "GESTOR" && user.role !== "ADMIN" ? <p>Use o site completo para acessar sua conta.</p>
      : <Inbox user={user} note={note} setNote={setNote}>{children}</Inbox>}
  </main>;
}

function Inbox({ user, children, note, setNote }: {
  user: Manager;
  children: ReactNode;
  note?: Note;
  setNote: (note: Note | undefined) => void;
}) {
  const [target, setTarget] = useState(() => new URLSearchParams(window.location.search).get("invoiceId"));
  const [page, setPage] = useState(1);
  const admin = user.role === "ADMIN";
  const [tab, setTab] = useState(0);
  const labels = admin ? ["Minhas pendências", "Aprovadas", "Processadas"] : ["Pendentes", "Todas"];
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Listing>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), compact: "true" });
    if (admin && tab > 0) params.set("status", tab === 1 ? "APROVADO" : "PROCESSADO");
    else params.set("myApprovals", String(tab === 0));
    if (target) params.set("invoiceId", target);
    setResult(undefined);
    setError("");
    request<Listing>("/api/notas/minhas?" + params, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setResult(data);
      if (target) setNote(data.items.find(item => item.id === target));
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [target, page, admin, tab, refresh, setNote]);

  function back(message = "") {
    if (target) window.history.replaceState(window.history.state, "", "/mobile");
    setTarget(null);
    setNote(undefined);
    setNotice(message);
    if (message) setRefresh(n => n + 1);
    window.scrollTo(0, 0);
  }

  if (note) return <Decision note={note} user={user} back={back} />;
  const pagination = result?.pagination;
  return <>
    {target ? <button className="btn-secondary" onClick={() => back()}>Voltar à lista</button> :
      <div className="flex gap-2">
        {admin ? (
          <select aria-label="Lista de notas" className="approval-field-control min-w-0 flex-1" value={tab}
            onChange={event => { setPage(1); setTab(Number(event.target.value)); setNotice(""); }}>
            {labels.map((label, i) => <option key={label} value={i}>{label}</option>)}
          </select>
        ) : labels.map((label, i) => <button key={label} aria-pressed={tab === i}
          className={"flex-1 !px-2 " + (tab === i ? "btn-primary" : "btn-secondary")}
          onClick={() => { setPage(1); setTab(i); setNotice(""); }}>{label}</button>)}
        <button aria-label="Atualizar notas" className="btn-secondary !w-auto shrink-0" onClick={() => { setRefresh(n => n + 1); setNotice(""); }}><RefreshCw size={18} /></button>
      </div>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{notice}</p>}
    {error ? <p role="alert" className="text-rose-800">{error}</p> : !result ? <p role="status">Carregando notas…</p>
      : !result.items.length ? <p>{target ? "Nota indisponível nesta consulta." : admin && tab > 0 ? (tab === 1 ? "Nenhuma nota aprovada." : "Nenhuma nota processada.") : tab === 0 ? "Nenhuma nota pendente." : "Nenhuma nota encontrada."}</p>
      : <ul className="divide-y rounded-xl border bg-white">{result.items.map(item =>
        <li key={item.id}><button className="flex w-full items-center justify-between gap-2 p-4 text-left" onClick={() => { setNote(item); window.scrollTo(0, 0); }}>
          <span className="min-w-0 space-y-1"><Summary note={item} /></span>
          <span className="shrink-0 text-2xl text-primary" aria-hidden>›</span>
        </button></li>)}</ul>}
    {pagination && pagination.totalPages > 1 && <nav className="flex flex-wrap items-center justify-between gap-2 [&>button]:w-auto">
      <button className="btn-secondary" disabled={!pagination.hasPreviousPage} onClick={() => { setPage(pagination.page - 1); window.scrollTo(0, 0); }}>Anterior</button>
      {pagination.page} / {pagination.totalPages}
      <button className="btn-secondary" disabled={!pagination.hasNextPage} onClick={() => { setPage(pagination.page + 1); window.scrollTo(0, 0); }}>Próxima</button>
    </nav>}
    {children}
  </>;
}

function visible(note: Note, key: string) {
  const flow = note.workflowExecution;
  return !flow || flow.status === "COMPLETED" || flow.tasks[0]?.step.fields.some(f => f.fieldKey === key && f.mode !== "HIDDEN");
}

function display(key: string, value: unknown) {
  if (key.startsWith("valor") || key === "referenceValue") return Number(value).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (key.startsWith("data")) return String(value).slice(0, 10).split("-").reverse().join("/");
  return String(value);
}

function Summary({ note }: { note: Note }) {
  return <>
    <span className="block text-xs font-semibold text-primary">{note.documentType ?? "NFSE"} · Nº {note.numeroNota}</span>
    <strong className="block">{note.fornecedor?.nome ?? "Fornecedor pendente"}</strong>
    {visible(note, "valorParaAprovacao") && note.valorParaAprovacao != null && <span className="block font-semibold tabular-nums">{display("valorParaAprovacao", note.valorParaAprovacao)}</span>}
    <span className="block text-sm text-slate-600">{note.workflowExecution?.tasks[0]?.step.name ?? note.status.replaceAll("_", " ").toLowerCase()}</span>
  </>;
}

const legacyFields: ApprovalFieldPolicy[] = ["dataPagamento", "ordemCompra", "ocContrato", "numeroParcelas", "serviceEvaluation"]
  .map(fieldKey => ({ fieldKey, mode: "EDITABLE", required: !["ordemCompra", "ocContrato"].includes(fieldKey) }));

function Decision({ note, user, back }: { note: Note; user: Manager; back: (message?: string) => void }) {
  const flow = note.workflowExecution;
  const canDecide = user.role === "GESTOR" || user.role === "ADMIN";
  const active = canDecide && flow?.status === "ACTIVE" && flow.tasks.some(task => task.managerId === user.id);
  const legacy = canDecide && (!flow || flow.status === "COMPLETED") && (!note.documentType || note.documentType === "NFSE")
    && ["AGUARDANDO_APROVACAO", "DADOS_INCONSISTENTES", "RECUSADO"].includes(note.status);
  const [context, setContext] = useState<Context>();
  const groups = context?.currentStep.nextGroupSelection;
  const [nextGroupId, setNextGroupId] = useState("");
  const [key] = useState(() => crypto.randomUUID());
  const [values, setValues] = useState<Record<string, string>>({ numeroParcelas: "1" });
  const [evaluation, setEvaluation] = useState<ApprovalEvaluation>({ rating: null, riskLevel: "", qualifica: "", comment: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [reject, setReject] = useState(false);
  const url = "/api/notas/" + encodeURIComponent(note.id);
  const policies = context?.currentStep.fields ?? legacyFields;
  const requiresOrder = context?.currentStep.requiresPurchaseOrder ?? true;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    request<Context>(url + "/workflow", { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      if (!data.canComplete || !data.currentStep || data.execution.id !== flow?.id || data.execution.revision !== flow.revision)
        throw new Error("A tarefa mudou. Volte à lista e atualize as notas.");
      const initial: Record<string, string> = {};
      for (const { fieldKey } of data.currentStep.fields) {
        const value = String(data.invoice[fieldKey] ?? "");
        initial[fieldKey] = fieldKey === "dataPagamento" ? value.slice(0, 10) : value;
      }
      setValues(initial);
      const saved = data.invoice.serviceEvaluation;
      if (saved) setEvaluation({ ...saved, comment: saved.comment ?? "", qualifica: saved.qualifica == null ? "" : saved.qualifica ? "SIM" : "NAO" });
      setContext(data);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [active, flow, url]);

  async function approve() {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      const fields: Record<string, unknown> = {};
      const problem = validateApproval({
        screen: "mobile", flow: legacy ? "direto" : "etapa", documentType: note.documentType,
        policies: policies.filter(policy => policy.mode === "EDITABLE"),
        getValue: name => values[name] ?? "", evaluation, requiresOrder, groups, nextGroupId
      });
      if (problem) {
        setError(problem);
        return;
      }
      for (const policy of policies) {
        if (policy.mode !== "EDITABLE") continue;
        const name = policy.fieldKey;
        const value = values[name]?.trim();
        if (name === "serviceEvaluation") {
          const { rating, riskLevel, qualifica, comment } = evaluation;
          if (!policy.required && !rating && !riskLevel && !qualifica && !comment.trim()) continue;
          fields[name] = { rating, riskLevel, comment: comment.trim() || "Avaliação registrada", ...(qualifica && { qualifica }) };
        } else if (name === "dataPagamento") fields[name] = value ? paymentDateAtSaoPauloNoon(value).toISOString() : null;
        else if (name === "numeroParcelas") {
          if (value) fields[name] = Number(value);
        } else fields[name] = value || null;
      }
      if (context) await submitApproval(url + "/workflow/complete", send({
        executionId: context.execution.id, revision: context.execution.revision, idempotencyKey: key,
        ...(groups?.required ? { nextGroupId } : {}), fields
      }), "mobile");
      else if (legacy) await submitApproval(url, send({ status: "APROVADO", ...fields }, "PATCH"), "mobile");
      else return;
      back("Aprovação registrada.");
    } catch (e) { setError(e instanceof Error ? e.message : "Falha ao aprovar."); }
    finally { setSaving(false); }
  }

  return <>
    <button className="btn-secondary" disabled={saving} onClick={() => back()}>← Voltar à lista</button>
    <article className="space-y-2 rounded-xl border bg-white p-4">
      <Summary note={note} />
      <dl className="space-y-2 border-t pt-3 text-sm">
        {workflowFields(note.documentType ?? "NFSE").map(({ key: field, label }) => {
          const value = context?.invoice[field] ?? note[field];
          if (!visible(note, field) || field === "valorParaAprovacao" || value == null || typeof value === "object") return null;
          return <div key={field}><dt className="text-slate-600">{label}</dt><dd className="whitespace-pre-line font-medium">{display(field, value)}</dd></div>;
        })}
      </dl>
    </article>
    {note.statusProcessamento === "ERRO" && <p role="alert" className="text-rose-800">Erro no processamento.{canDecide && " Revise os dados antes de aprovar."}</p>}
    {active && !context && !error && <p role="status">Carregando aprovação…</p>}
    {error && !context && !legacy && <p role="alert" className="text-rose-800">{error}</p>}
    {(legacy || context) && (!note.adminReview || note.adminReview.status === "LIBERADA") &&
      <form noValidate onSubmit={event => { event.preventDefault(); void approve(); }}>
        <fieldset disabled={saving} className="min-w-0 space-y-4 rounded-xl border bg-white p-4">
          {requiresOrder && <p className="text-sm">Informe a ordem de compra ou de contrato.</p>}
          <WorkflowApprovalFields documentType={note.documentType} policies={policies} values={values}
            onValueChange={(name, value) => setValues(prev => ({ ...prev, [name]: value }))}
            evaluation={evaluation} onEvaluationChange={update => setEvaluation(prev => ({ ...prev, ...update }))} />
          {groups?.required && <label className="approval-field">
            Grupo para {groups.nextStepName}
            <select className="approval-field-control w-full" required value={nextGroupId} onChange={e => setNextGroupId(e.target.value)}>
              <option value="">{groups.options.length ? "Escolha o grupo" : "Sem grupos disponíveis"}</option>
              {groups.options.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
            {!groups.options.length && <span role="alert">Solicite ao administrador um grupo ativo com gestores.</span>}
          </label>}
          <ApprovalAlert message={error} />
          <div className="flex flex-wrap gap-2">
            {(note.status === "AGUARDANDO_APROVACAO" || (legacy && note.status === "DADOS_INCONSISTENTES")) &&
              <button className="btn-secondary flex-1 !text-rose-800" type="button" onClick={() => setReject(true)}>Reprovar</button>}
            <button className="btn-primary flex-1" type="submit">{saving ? "Aprovando…" : "Aprovar"}</button>
          </div>
        </fieldset>
      </form>}
    {reject && <InvoiceRejectionDialog invoice={note} execution={context?.execution} onCancel={() => setReject(false)} onRejected={() => back("Nota reprovada.")} />}
  </>;
}
