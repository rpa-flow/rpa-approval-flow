"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { InvoiceCommunication, type PostingAction } from "@/app/components/invoice-communication";

type Action = PostingAction | "FORNECEDOR";
type Posting = {
  supplier: { id: string; name: string; cnpj: string | null; code: string | null };
  id: string;
  numeroNota: string;
  codigoDelphi: string | null;
  version: string;
  completed: boolean;
  restricted: boolean;
  cells: (string | null)[];
};
const columns = ["CNPJ tomador", "Pagamento", "Cód. fornecedor", "Nota", "Série", "Emissão",
  "Valor líquido", "Valor serviço", "CNPJ prestador", "OC contrato", "Ordem de compra", "ID"];

export function PostingTable({ rows }: { rows: Posting[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selection, select] = useState<{ row: Posting; action: Action } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [type, setType] = useState<"error" | "success">("success");
  const [search, setSearch] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (selection) dialog.current?.showModal();
  }, [selection]);

  function open(row: Posting, action: Action) {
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
  const filtered = query ? rows.filter(row => row.cells.some(cell => cell?.toLowerCase().includes(query))) : rows;
  const feedback = message && <p role={type === "error" ? "alert" : "status"}
    className={type === "error" ? "message feedback-error" : "message"}>{message}</p>;

  return <section className="card mt-4 min-w-0 space-y-4">
    <div className="flex flex-wrap items-center gap-3">
      <input type="search" aria-label="Buscar nas notas exibidas" placeholder="Buscar nota, CNPJ, fornecedor ou OC"
        className="approval-field-control min-w-0 flex-1 sm:min-w-72" value={search} onChange={e => setSearch(e.target.value)} />
      <span className="section-description">{filtered.length} de {rows.length} notas · limite de 1.000</span>
      <button className="btn-secondary" disabled={pending} onClick={refresh}>{pending ? "Atualizando…" : "Atualizar"}</button>
    </div>
    {!selection && feedback}
    {!filtered.length ? <p role="status">{query ? "Nenhum resultado nesta lista." : "Nenhuma nota aprovada."}</p> :
      <div className="max-h-[70vh] overflow-auto rounded-lg border" tabIndex={0}>
        <table aria-label="Notas aprovadas" className="w-full whitespace-nowrap text-left text-sm tabular-nums">
          <thead className="sticky top-0 z-10 bg-slate-100 text-slate-700">
            <tr><th className="sticky left-0 bg-slate-100 p-3">Ações</th>
              {columns.map(name => <th className="p-3" key={name}>{name}</th>)}</tr>
          </thead>
          <tbody>{filtered.map(row => <tr className="border-t hover:bg-blue-50" key={row.id}>
            <td className="sticky left-0 border-r bg-white p-2">
              {row.restricted ? <a className="text-brand underline" href={`/notas/${row.id}`}>Ver fluxo da nota</a> :
                <div className="flex flex-col items-start gap-2 text-xs font-semibold">
                  <button disabled={pending} className="text-blue-800 hover:underline" onClick={() => open(row, "PROCESSADO")}>Marcar processada</button>
                  <button disabled={pending} className="text-orange-800 hover:underline" onClick={() => open(row, "DADOS_INCONSISTENTES")}>Dados inconsistentes</button>
                </div>}
              <button disabled={pending} className="mt-2 block text-xs font-semibold text-brand hover:underline"
                onClick={() => open(row, "FORNECEDOR")}>Editar fornecedor</button>
            </td>
            {row.cells.map((value, index) => <td key={columns[index]} className="p-3">
              {index === 3 ? <a className="font-semibold text-brand underline" href={`/notas/${row.id}`}>{value}</a> : value ?? "—"}
            </td>)}
          </tr>)}</tbody>
        </table>
      </div>}
    <dialog ref={dialog} aria-labelledby="posting-title" onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => select(null)} className="m-auto max-h-[90dvh] w-[95vw] max-w-xl space-y-4 overflow-y-auto rounded-xl p-5 backdrop:bg-slate-950/50">
      {selection && <>
        <div className="flex items-center justify-between gap-2">
          <h2 id="posting-title" className="section-title">{selection.action === "FORNECEDOR" ? "Editar fornecedor" : selection.action === "PROCESSADO" ? "Marcar como processada" : "Dados inconsistentes"} · Nota {selection.row.numeroNota}</h2>
          <button className="btn-secondary" disabled={busy} onClick={() => { setMessage(""); dialog.current?.close(); }}>Fechar</button>
        </div>
        <p className="section-description">Prestador {selection.row.cells[8]} · Líquido {selection.row.cells[6] ?? "—"}</p>
        {feedback}
        {selection.action === "FORNECEDOR" ?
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
