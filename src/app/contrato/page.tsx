import { notFound, redirect } from "next/navigation";
import { MainHeader } from "@/app/components/main-header";
import { AppLayout } from "@/components/ui-kit";
import { getSessionManager } from "@/lib/auth";
import { contractCalendar, isContractOwner } from "@/lib/contract-access";
import { canAccessPostings } from "@/lib/posting-access";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const date = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
const messages = {
  invalid: "Confira a competência e o valor informado.",
  duplicate: "Já existe uma cobrança para essa competência.",
  paid: "Pagamento registrado.",
  created: "Cobrança cadastrada.",
  changed: "Cobrança inexistente ou já paga.",
  error: "Não foi possível salvar. Tente novamente."
};

async function savePayment(form: FormData) {
  "use server";
  const manager = await getSessionManager();
  if (!manager || !canAccessPostings(manager)) notFound();
  const month = String(form.get("month"));
  const action = form.get("action");
  const amount = String(form.get("amount")).replace(",", ".");
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) ||
      (action !== "pay" && action !== "create") ||
      (action === "create" && (!/^\d{1,10}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0))) {
    redirect("/contrato?result=invalid");
  }
  let result: keyof typeof messages;
  try {
    if (action === "create") {
      const { count } = await prisma.contractPayment.createMany({
        data: [{ month, amount, createdBy: manager.id }], skipDuplicates: true
      });
      result = count ? "created" : "duplicate";
    } else {
      const { count } = await prisma.contractPayment.updateMany({
        where: { month, paidAt: null },
        data: { paidAt: new Date(contractCalendar().today), paidBy: manager.id }
      });
      result = count ? "paid" : "changed";
    }
  } catch {
    result = "error";
  }
  redirect("/contrato?result=" + result);
}

export default async function ContractPage({ searchParams }: { searchParams: { result?: string } }) {
  const manager = await getSessionManager();
  if (!manager) redirect("/login?redirect=/contrato");
  const sa = canAccessPostings(manager);
  if (!sa && !isContractOwner(manager)) notFound();
  const rows = await prisma.contractPayment.findMany({
    select: { month: true, amount: true, paidAt: true }, orderBy: { month: "desc" }
  });
  const result = searchParams.result as keyof typeof messages;
  return <AppLayout>
    <MainHeader title="Contrato" />
    <h1 className="text-2xl font-semibold">Pagamentos do contrato</h1>
    {sa && <form action={savePayment} className="flex flex-wrap items-end gap-3 rounded-md border border-border p-4">
      <input type="hidden" name="action" value="create" />
      <label className="grid gap-1">Competência
        <input required type="month" name="month" defaultValue={contractCalendar().month} />
      </label>
      <label className="grid gap-1">Valor (R$)
        <input required name="amount" inputMode="decimal" placeholder="0,00" maxLength={13} />
      </label>
      <button type="submit">Cadastrar cobrança</button>
    </form>}
    {sa && Object.prototype.hasOwnProperty.call(messages, result) && <p role="status">{messages[result]}</p>}
    {!rows.length ? <p>Nenhuma cobrança cadastrada.</p> :
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead><tr>{["Competência", "Valor", "Situação", "Data da baixa", ...(sa ? ["Ação"] : [])].map(title =>
            <th key={title} className="p-3">{title}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.month} className="border-t border-border">
            <td className="p-3">{row.month.split("-").reverse().join("/")}</td>
            <td className="p-3">{money.format(row.amount.toNumber())}</td>
            <td className="p-3">{row.paidAt ? "Pago" : "Pendente"}</td>
            <td className="p-3">{row.paidAt ? date.format(row.paidAt) : "—"}</td>
            {sa && <td className="p-3">{!row.paidAt && <form action={savePayment}>
              <input type="hidden" name="month" value={row.month} />
              <input type="hidden" name="action" value="pay" />
              <button type="submit" aria-label={`Confirmar pagamento de ${row.month}`}>Confirmar pagamento</button>
            </form>}</td>}
          </tr>)}</tbody>
        </table>
      </div>}
  </AppLayout>;
}
