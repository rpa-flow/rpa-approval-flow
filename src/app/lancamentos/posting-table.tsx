"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { MoreHorizontal } from "lucide-react";
import { DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useRouter } from "next/navigation";
import { InvoiceCommunication, type PostingAction } from "@/app/components/invoice-communication";

import { RetentionBreakdown } from "@/components/retention-hint";
import type { RetentionDetails } from "@/lib/retention-details";

type Action = PostingAction | "FORNECEDOR" | "RETENCOES";
type Posting = {
  lastApprover: { id: string; nome: string; email: string } | null;
  supplier: { id: string; name: string; cnpj: string | null; code: string | null };
  id: string;
  numeroNota: string;
  codigoDelphi: string | null;
  version: string;
  completed: boolean;
  restricted: boolean;
  tomadorCnpj: string | null;
  cells: (string | null)[];
};
const columns = ["Empresa tomadora", "Pagamento", "Cód. fornecedor", "Nota", "Série", "Emissão",
  "Valor líquido", "Valor serviço", "CNPJ prestador", "Município de incidência", "Retenções", "OC contrato", "Ordem de compra"];

export function PostingTable({ rows }: { rows: Posting[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selection, select] = useState<{ row: Posting; action: Action } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [type, setType] = useState<"error" | "success">("success");
  const [search, setSearch] = useState("");
  const [menu, setMenu] = useState<{ row: Posting; anchor: DOMRect } | null>(null);
  const actions = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = actions.current;
    if (!menu || !element) return;
    element.showModal();
    const { anchor } = menu;
    const { offsetWidth: width, offsetHeight: height } = element;
    const below = anchor.bottom + 4;
    const top = below + height <= window.innerHeight - 8 ? below : anchor.top - height - 4;
    element.style.top = Math.max(8, top) + "px";
    element.style.left = Math.max(8, anchor.right - width) + "px";
    const close = () => element.close();
    window.addEventListener("resize", close);
    return () => window.removeEventListener("resize", close);
  }, [menu]);

  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (selection) dialog.current?.showModal();
  }, [selection]);

  function open(row: Posting, action: Action) {
    actions.current?.close();
    setMessage("");
    setCode(row.supplier.code ?? "");
    select({ row, action });
  }
  function refresh() {
    startTransition(() => router.refresh());
  }
  async function saveSupplier({ id, supplier }: Posting) {
    setBusy(true);
    setMessage("");
    setType("error");
    try {
      const response = await fetch("/api/lancamentos/fornecedor", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceId: id, supplierId: supplier.id, previousCode: supplier.code, codigoExterno: code.trim()
        })
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.error ?? "Não foi possível salvar o código externo.");
        return;
      }
      setType("success");
      setMessage(`Código externo de ${supplier.name} atualizado para ${result.codigoExterno}.`);
      dialog.current?.close();
      refresh();
    } catch {
      setMessage("Não foi possível confirmar a alteração. Atualize a lista antes de tentar novamente.");
    } finally {
      setBusy(false);
    }
  }

  const query = search.trim().toLowerCase();
  const filtered = query ? rows.filter(row =>
    row.id.toLowerCase().includes(query) || row.tomadorCnpj?.includes(query) || row.cells.some(cell => cell?.toLowerCase().includes(query))
  ) : rows;
  const feedback = message && <p role={type === "error" ? "alert" : "status"}
    className={type === "error" ? "message feedback-error" : "message"}>{message}</p>;

  return <section className="card mt-4 min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-3">
      <input type="search" aria-label="Buscar nas notas exibidas" placeholder="Buscar empresa, nota, CNPJ, fornecedor, município ou OC"
        className="approval-field-control min-w-0 flex-1 sm:min-w-72" value={search} onChange={e => setSearch(e.target.value)} />
      <span className="section-description">{filtered.length} de {rows.length} notas · limite de 1.000</span>
      <button className="btn-secondary" disabled={pending} onClick={refresh}>{pending ? "Atualizando…" : "Atualizar"}</button>
    </div>
    {!selection && feedback}
    {!filtered.length ? <p role="status">{query ? "Nenhum resultado nesta lista." : "Nenhuma nota aprovada."}</p> :
      <div className="max-h-[70vh] overflow-auto rounded-lg border" tabIndex={0}>
        <table aria-label="Notas aprovadas" className="w-full whitespace-nowrap text-left text-sm tabular-nums">
          <thead className="sticky top-0 z-10 bg-slate-100 text-slate-700">
            <tr>
              {columns.map(name => <th className="p-3" key={name}>{name}</th>)}
              <th className="sticky right-0 border-l bg-slate-100 px-3">Ações</th>
            </tr>
          </thead>
          <tbody>{filtered.map(row => <tr className="group border-t hover:bg-blue-50" key={row.id}>
            {row.cells.map((value, index) => <td key={columns[index]} className="p-3">
              {index === 3 ? <a className="font-semibold text-brand underline" href={`/notas/${row.id}`}>{value}</a> :
                columns[index] === "Retenções" ?
                  <button type="button" className="font-semibold text-brand underline underline-offset-4"
                    aria-label={`Ver retenções da nota ${row.numeroNota} ${value ?? ""}`} disabled={pending}
                    onClick={() => open(row, "RETENCOES")}>{value ?? "Ver retenções"}</button> :
                  value ?? "—"}
            </td>)}
            <td className="sticky right-0 border-l bg-white px-2 text-center group-hover:bg-blue-50">
              <button type="button" disabled={pending} title="Ações da nota" aria-label={`Ações da nota ${row.numeroNota}`}
                aria-haspopup="dialog" aria-expanded={menu?.row.id === row.id}
                className="inline-flex h-10 w-10 items-center justify-center rounded-md text-brand hover:bg-blue-100 focus-visible:ring-2 focus-visible:ring-brand"
                onClick={event => setMenu({ row, anchor: event.currentTarget.getBoundingClientRect() })}>
                <MoreHorizontal size={20} />
              </button>
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
    <dialog ref={actions} aria-label={`Ações da nota ${menu?.row.numeroNota ?? ""}`}
      className="fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] rounded-md p-0 shadow-lg backdrop:bg-transparent"
      onClick={event => { if (event.target === event.currentTarget) actions.current?.close(); }}
      onClose={() => setMenu(null)}>
      {menu && <DropdownMenuContent>
        <p className="px-3 py-1 text-xs text-muted">Nota {menu.row.numeroNota}</p>
        {menu.row.restricted ?
          <a className="block px-3 py-2 text-sm font-semibold text-brand hover:underline" href={`/notas/${menu.row.id}`}>Ver fluxo da nota</a> :
          <>
            <DropdownMenuItem onClick={() => open(menu.row, "PROCESSADO")}>Marcar como processada</DropdownMenuItem>
            <DropdownMenuItem onClick={() => open(menu.row, "DADOS_INCONSISTENTES")}>Dados inconsistentes</DropdownMenuItem>
          </>}
        <DropdownMenuItem onClick={() => open(menu.row, "RETENCOES")}>Ver retenções</DropdownMenuItem>
        <DropdownMenuItem onClick={() => open(menu.row, "FORNECEDOR")}>Editar fornecedor</DropdownMenuItem>
      </DropdownMenuContent>}
    </dialog>
    <dialog ref={dialog} aria-labelledby="posting-title" onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => select(null)} className="m-auto max-h-[90dvh] w-[95vw] max-w-xl space-y-4 overflow-y-auto rounded-xl p-5 backdrop:bg-slate-950/50">
      {selection && <>
        <div className="flex items-center justify-between gap-2">
          <h2 id="posting-title" className="section-title">{selection.action === "RETENCOES" ? "Retenções" : selection.action === "FORNECEDOR" ? "Editar fornecedor" : selection.action === "PROCESSADO" ? "Marcar como processada" : "Dados inconsistentes"} · Nota {selection.row.numeroNota}</h2>
          <button className="btn-secondary" disabled={busy} onClick={() => { setMessage(""); dialog.current?.close(); }}>Fechar</button>
        </div>
        <p className="section-description">Prestador {selection.row.cells[8]} · Líquido {selection.row.cells[6] ?? "—"}</p>
        {feedback}
        {selection.action === "RETENCOES" ? <InvoiceRetentions id={selection.row.id} /> :
          selection.action === "FORNECEDOR" ?
          <form className="space-y-4" onSubmit={event => { event.preventDefault(); void saveSupplier(selection.row); }}>
            <div>
              <p className="font-semibold">{selection.row.supplier.name}</p>
              <p className="section-description">CNPJ do fornecedor {selection.row.supplier.cnpj ?? "não cadastrado"}</p>
            </div>
            <label className="approval-field">
              <span className="approval-field-label">Código externo no RPA</span>
              <input className="approval-field-control" required maxLength={120} disabled={busy}
                value={code} onChange={event => setCode(event.target.value)} />
            </label>
            <p className="section-description">O código será atualizado no cadastro e valerá para todas as notas deste fornecedor.</p>
            <button className="btn-primary w-full" disabled={busy || !code.trim() || code.trim() === selection.row.supplier.code}>
              {busy ? "Salvando…" : "Salvar código externo"}
            </button>
          </form> :
          <InvoiceCommunication invoice={{ ...selection.row, status: "APROVADO" }} action={selection.action}
          isCompletedWorkflow={selection.row.completed} onBusy={setBusy} setMessage={setMessage} setMessageType={setType}
          loadData={async () => { dialog.current?.close(); refresh(); }} />}
      </>}
    </dialog>
  </section>;
}

const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function InvoiceRetentions({ id }: { id: string }) {
  const [data, setData] = useState<{ valorTotalRetido: string | null; retentionDetails: RetentionDetails } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/notas/${encodeURIComponent(id)}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const { valorTotalRetido, retentionDetails } = await response.json();
        if (!controller.signal.aborted) setData({ valorTotalRetido, retentionDetails });
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [id]);

  if (error) return <p role="alert" className="message feedback-error">Não foi possível consultar as retenções. Feche e tente novamente.</p>;
  if (!data) return <p role="status">Consultando retenções…</p>;
  return <div className="space-y-3 text-sm">
    <div className="flex justify-between gap-3 font-semibold">
      <span>Total retido</span>
      <span>{data.valorTotalRetido == null ? "Não informado" : currency.format(Number(data.valorTotalRetido))}</span>
    </div>
    <RetentionBreakdown details={data.retentionDetails} />
  </div>;
}
