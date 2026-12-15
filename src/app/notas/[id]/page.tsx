"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { RetentionHint } from "@/components/retention-hint";
import type { RetentionDetails } from "@/lib/retention-details";
import { useParams, useRouter } from "next/navigation";
import { MainHeader } from "@/app/components/main-header";
import { AppLayout } from "@/components/ui-kit";
import { getRatingLabel, QualificaHelpText, QualificationProcedureLink, RatingScaleHint } from "@/components/evaluation-guidance";
import { minimumPaymentDate, paymentDateAtSaoPauloNoon } from "@/lib/payment-date";
import { WorkflowApprovalFields, type ApprovalEvaluation, type ApprovalFieldPolicy } from "@/app/components/workflow-approval-fields";
import { FiscalDocumentDetails, type FiscalDocumentDetailsProps } from "@/app/components/fiscal-document-details";
import { DOCUMENT_TYPE_LABEL, FISCAL_STATUS_LABEL, REVIEW_STATUS_LABEL, WORKFLOW_STATUS_LABEL, formatFiscalDecimal } from "@/app/components/fiscal-document-labels";
import { FiscalReviewActions, saveFiscalXml, type FiscalVersion } from "@/app/components/fiscal-review-actions";
import type { ParsedGoodsOrFreight, ProtocolStatus } from "@/lib/fiscal-document-parser";
import { workflowFields, type DocumentType } from "@/lib/workflow/field-catalog";

type Me = { manager: { nome: string; email: string; role: "ADMIN" | "GESTOR" | "FORNECEDOR" } };
type EmailManager = { id: string; nome: string; email: string; role?: "ADMIN" | "GESTOR" };
type RiskLevel = "BAIXO" | "MEDIO" | "ALTO";
type InvoiceStatus = "AGUARDANDO_APROVACAO" | "APROVADO" | "RECUSADO" | "PROCESSADO" | "EXPIRADA" | "DADOS_INCONSISTENTES";
type AuditEvent = { id: string; actionType: string; actionDescription?: string | null; actorName?: string | null; createdAt: string; reason?: string | null; comment?: string | null };
type FiscalData = {
  detail: ParsedGoodsOrFreight["detail"] | null;
  references: Array<{ kind: "NFE" | "SUBSTITUTES_CTE" | "SUBSTITUTED_BY"; targetKey: string; targetInvoiceId: string | null }>;
  versions: FiscalVersion[];
  cycles: Array<{ id: string; status: string; versionId: string; documentVersionId: string | null; createdAt: string; completedAt: string | null }>;
};

type Invoice = {
  id: string;
  numeroNota: string;
  codigoIdentificador: string;
  documentType?: DocumentType | null;
  referenceValue?: string | null;
  fiscalStatus?: ProtocolStatus | null;
  empresa?: { nomeExibicao?: string | null; cnpj?: string | null } | null;
  adminReview?: { status: keyof typeof REVIEW_STATUS_LABEL; motivos: string[] } | null;
  fiscalDocument?: FiscalData | null;
  status: InvoiceStatus;
  statusProcessamento: "PENDENTE" | "PROCESSANDO" | "CONCLUIDO" | "ERRO";
  dataEmissao?: string | null;
  dataCompetencia?: string | null;
  valorServico?: number | null;
  valorParaAprovacao?: number | null;
  origemValorParaAprovacao?: string;
  valorLiquido?: number | null;
  valorBaseCalculo?: number | null;
  valorIssqn?: number | null;
  valorTotalRetido?: number | null;
  retentionDetails?: RetentionDetails;
  aliquota?: number | null;
  tomadorNome?: string | null;
  tomadorCnpj?: string | null;
  tomadorEmail?: string | null;
  prestadorCnpj?: string | null;
  localEmissao?: string | null;
  localPrestacao?: string | null;
  municipioIncidencia?: string | null;
  itemTributacaoNac?: string | null;
  itemTributacaoMun?: string | null;
  nbsDescricao?: string | null;
  descricaoServico?: string | null;
  responsavelValidacao?: string | null;
  dataValidacao?: string | null;
  observacaoValidacao?: string | null;
  codigoDelphi?: string | null;
  ordemCompra?: string | null;
  ocContrato?: string | null;
  numeroParcelas: number;
  dataLancamentoDelphi?: string | null;
  dataPagamento?: string | null;
  fornecedor: { nome: string; cnpj?: string | null; codigoExterno?: string | null; managerSuppliers?: Array<{ manager?: { nome?: string | null } | null }> } | null;
};
type ApprovalInfo = {
  execution: { id: string; status: string; revision: number };
  currentStep: { id: string; name: string; managerId: string; requiresPurchaseOrder: boolean; fields: ApprovalFieldPolicy[]; nextGroupSelection: { required: boolean; nextStepName: string; options: Array<{ id: string; name: string }> } | null } | null;
  canComplete: boolean;
  canReject?: boolean;
  canResume: boolean;
  tasks: Array<{ managerName: string; completedAt: string | null }>;
  invoice?: Record<string, unknown> & { serviceEvaluation?: { rating: number; qualifica: boolean | null; riskLevel: RiskLevel; comment?: string | null } | null };
};

const STATUS_COLORS: Record<InvoiceStatus, string> = {
  AGUARDANDO_APROVACAO: "bg-amber-100 text-amber-800",
  APROVADO: "bg-emerald-100 text-emerald-800",
  RECUSADO: "bg-rose-100 text-rose-800",
  PROCESSADO: "bg-blue-100 text-blue-800",
  EXPIRADA: "bg-slate-100 text-slate-800",
  DADOS_INCONSISTENTES: "bg-orange-100 text-orange-800"
};

const APPROVED_STATUS_CHANGE_OPTIONS: Array<{ value: Exclude<InvoiceStatus, "APROVADO">; label: string; description: string }> = [
  { value: "AGUARDANDO_APROVACAO", label: "Cancelar aprovação", description: "Volta a nota para a fila de aprovação." },
  { value: "RECUSADO", label: "Recusar nota", description: "Marca a nota como recusada por erro identificado após aprovação." },
  { value: "DADOS_INCONSISTENTES", label: "Dados inconsistentes", description: "Sinaliza que a nota precisa de correção de dados." },
  { value: "PROCESSADO", label: "Marcar processada", description: "Confirma manualmente que a nota já foi processada." },
  { value: "EXPIRADA", label: "Expirada", description: "Indica que a aprovação não deve mais seguir o fluxo atual." }
];

const STATUS_OPTIONS: Array<{ value: InvoiceStatus; label: string }> = [
  { value: "AGUARDANDO_APROVACAO", label: "Aguardando aprovação" },
  { value: "APROVADO", label: "Aprovado" },
  { value: "RECUSADO", label: "Recusado" },
  { value: "PROCESSADO", label: "Processado" },
  { value: "EXPIRADA", label: "Expirada" },
  { value: "DADOS_INCONSISTENTES", label: "Dados inconsistentes" }
];

function getManagerNames(invoice: Invoice) {
  return invoice.fornecedor?.managerSuppliers
    ?.map((link) => link.manager?.nome)
    .filter((name): name is string => Boolean(name))
    .join(", ") || null;
}

function getResponsibleName(invoice: Invoice) {
  return invoice.responsavelValidacao || getManagerNames(invoice) || "-";
}

function formatCurrency(value?: number | null) {
  return formatFiscalDecimal(value, true) ?? "—";
}

function formatDate(value?: string | null) {
  return value ? new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" }).format(new Date(value)) : "-";
}

function formatCompetence(value?: string | null) {
  return value
    ? new Intl.DateTimeFormat("pt-BR", { month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(value))
    : "-";
}

function formatDateTime(value?: string | null) {
  return value ? new Date(value).toLocaleString("pt-BR") : "-";
}

function onlyDigits(value: string) {
  return value.replace(/\D/g, "");
}

function DetailItem({ label, value, hint }: { label: string; value?: string | number | null; hint?: ReactNode }) {
  return <div className="rounded-md border border-border bg-surface-container-lowest p-4">
    <p className="text-xs font-bold uppercase text-muted">{label}</p>
    <p className="mt-1 text-sm font-semibold text-text">{value ?? "-"}</p>
    {hint}
  </div>;
}

function DetailTextItem({ label, value }: { label: string; value?: string | null }) {
  return <div className="rounded-md border border-border bg-surface-container-lowest p-4">
    <p className="text-xs font-bold uppercase text-muted">{label}</p>
    <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-text">{value || "-"}</p>
  </div>;
}

const VERSION_LABEL = { CURRENT: "Vigente", CANDIDATE: "Candidata", ARCHIVED: "Arquivada", REJECTED: "Rejeitada" };

function FiscalDetails({ data, documentType }: { data: FiscalData | null | undefined; documentType: "NFE" | "CTE" }) {
  if (!data?.detail) return <p className="text-sm text-muted" role="status">Os detalhes extraídos do XML estão indisponíveis.</p>;
  const references: FiscalDocumentDetailsProps["references"] = data.references.map((reference) => ({
    kind: reference.kind === "SUBSTITUTED_BY" ? "SUBSTITUTED_BY_CTE" : reference.kind,
    targetKey: reference.targetKey, accessibleInvoiceId: reference.targetInvoiceId
  }));
  if (documentType === "NFE" && "items" in data.detail) return <FiscalDocumentDetails documentType="NFE" detail={data.detail} references={references} />;
  if (documentType === "CTE" && "freight" in data.detail) return <FiscalDocumentDetails documentType="CTE" detail={data.detail} references={references} />;
  return <p className="text-sm text-muted" role="status">Os detalhes extraídos do XML estão indisponíveis.</p>;
}

function FiscalHistory({ data }: { data: FiscalData }) {
  if (!data.cycles.length && !data.versions.length) return null;
  return <section className="card space-y-3">
    <h3 className="section-title">Versões e ciclos</h3>
    {data.versions.length > 0 && <details>
      <summary className="cursor-pointer text-sm font-semibold text-brand">Versões do documento ({data.versions.length})</summary>
      <ul className="mt-2 divide-y divide-border text-sm">{data.versions.map((version) => <li key={version.id} className="py-2"><strong>{VERSION_LABEL[version.state]}</strong> · {formatDateTime(version.createdAt)} <span className="block text-muted">Identificador final {version.id.slice(-8)}</span></li>)}</ul>
    </details>}
    {data.cycles.length > 0 && <details>
      <summary className="cursor-pointer text-sm font-semibold text-brand">Ciclos de aprovação ({data.cycles.length})</summary>
      <ol reversed className="mt-2 divide-y divide-border text-sm">{data.cycles.map((cycle, index) => <li key={cycle.id} className="py-2">
        <strong>Ciclo {data.cycles.length - index}</strong> · {cycle.status === "SUPERSEDED" ? "Encerrado por revisão" : WORKFLOW_STATUS_LABEL[cycle.status as keyof typeof WORKFLOW_STATUS_LABEL] ?? cycle.status}
        <span className="block text-muted">De {formatDateTime(cycle.createdAt)}{cycle.completedAt ? ` até ${formatDateTime(cycle.completedAt)}` : ""}</span>
      </li>)}</ol>
    </details>}
  </section>;
}

export default function NotaDetalhePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [approvalInfo, setApprovalInfo] = useState<ApprovalInfo | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [xmlLoading, setXmlLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error">("success");
  const [evaluation, setEvaluation] = useState<ApprovalEvaluation>({ rating: null, qualifica: "", riskLevel: "", comment: "" });
  const [paymentDate, setPaymentDate] = useState("");
  const [purchaseOrder, setPurchaseOrder] = useState("");
  const [contractPurchaseOrder, setContractPurchaseOrder] = useState("");
  const [installmentCount, setInstallmentCount] = useState("1");
  const [isApproving, setIsApproving] = useState(false);
  const [isApprovalModalOpen, setIsApprovalModalOpen] = useState(false);
  const [approvalError, setApprovalError] = useState("");
  const [stepApprovalValues, setStepApprovalValues] = useState<Record<string, string>>({});
  const [nextGroupId, setNextGroupId] = useState("");
  const [stepOperationKey, setStepOperationKey] = useState("");
  const [isLoadingStepApproval, setIsLoadingStepApproval] = useState(false);
  const [rejectionObservation, setRejectionObservation] = useState("");
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [rejectionError, setRejectionError] = useState("");
  const [isRejecting, setIsRejecting] = useState(false);
  const [isResumingApproval, setIsResumingApproval] = useState(false);
  const [statusChange, setStatusChange] = useState<{ status: Exclude<InvoiceStatus, "APROVADO">; reason: string }>({ status: "AGUARDANDO_APROVACAO", reason: "" });
  const [isChangingStatus, setIsChangingStatus] = useState(false);
  const [communication, setCommunication] = useState({ status: "AGUARDANDO_APROVACAO" as InvoiceStatus, reason: "", message: "" });
  const [codigoDelphiProcessing, setCodigoDelphiProcessing] = useState("");
  const [emailManagers, setEmailManagers] = useState<EmailManager[]>([]);
  const [selectedRecipients, setSelectedRecipients] = useState<EmailManager[]>([]);
  const [recipientDraft, setRecipientDraft] = useState("");
  const [isRecipientPickerOpen, setIsRecipientPickerOpen] = useState(false);
  const [communicationImage, setCommunicationImage] = useState<File | null>(null);
  const [isSendingCommunication, setIsSendingCommunication] = useState(false);

  const loadData = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    try {
      const [meRes, workflowRes, invoiceRes, historyRes] = await Promise.all([
        fetch("/api/auth/me"),
        fetch(`/api/notas/${params.id}/workflow`),
        fetch(`/api/notas/${params.id}`),
        fetch(`/api/notas/${params.id}/historico`)
      ]);
      if (!meRes.ok) {
        router.push(`/login?redirect=${encodeURIComponent(`/notas/${params.id}`)}`);
        return;
      }
      const meData = await meRes.json() as Me;
      setMe(meData);
      if (meData.manager.role === "ADMIN") {
        void fetch("/api/gestores?forStatusEmail=1")
          .then(async (response) => { if (response.ok) setEmailManagers(await response.json() as EmailManager[]); })
          .catch(() => setEmailManagers([]));
      }

      setApprovalInfo(null);
      let completedWorkflow = false;
      if (workflowRes.ok) {
        const workflowData = await workflowRes.json() as ApprovalInfo;
        completedWorkflow = workflowData.execution.status === "COMPLETED";
        setApprovalInfo(workflowData);
      } else if (workflowRes.status !== 404 && workflowRes.status !== 403) {
        setMessageType("error");
        setMessage("Não foi possível carregar os dados da aprovação.");
        setLoading(false);
        return;
      }

      if (invoiceRes.status === 401 || historyRes.status === 401) {
        router.push(`/login?redirect=${encodeURIComponent(`/notas/${params.id}`)}`);
        return;
      }

      if (invoiceRes.status === 403 || historyRes.status === 403) {
        setInvoice(null);
        setMessageType("error");
        setMessage("Você não tem acesso a esta nota fiscal.");
        setLoading(false);
        return;
      }

      if (!invoiceRes.ok) {
        setInvoice(null);
        setMessageType("error");
        setMessage("Nota fiscal não encontrada.");
        setLoading(false);
        return;
      }

      const loadedInvoice = await invoiceRes.json();
      setInvoice(loadedInvoice);
      if (historyRes.ok) setEvents(await historyRes.json());
      setPaymentDate("");
      setPurchaseOrder(loadedInvoice.ordemCompra ?? "");
      setContractPurchaseOrder(loadedInvoice.ocContrato ?? "");
      setInstallmentCount(String(loadedInvoice.numeroParcelas ?? 1));
      setCodigoDelphiProcessing(loadedInvoice.codigoDelphi ?? "");
      setCommunication((current) => ({
        ...current,
        status: completedWorkflow ? "PROCESSADO" : STATUS_OPTIONS.find((option) => option.value !== loadedInvoice.status)?.value ?? "AGUARDANDO_APROVACAO"
      }));
      setLoading(false);
    } catch {
      setMessageType("error");
      setMessage("Não foi possível carregar a nota. Verifique sua conexão e tente novamente.");
      setLoading(false);
    }
  }, [params.id, router]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    const anchor = window.location.hash.slice(1);
    if (!loading && invoice && ["revogar-aprovacao", "revisao-fiscal"].includes(anchor)) {
      document.getElementById(anchor)?.scrollIntoView({ block: "start" });
    }
  }, [invoice, loading]);

  async function downloadCurrentXml() {
    if (!invoice) return;
    setXmlLoading(true);
    setMessage("");
    try {
      const response = await fetch(`/api/notas/${encodeURIComponent(invoice.id)}?includeXml=true`);
      if (response.status === 403) throw new Error("Seu perfil não pode acessar o XML deste documento.");
      if (!response.ok) throw new Error("Não foi possível baixar o XML.");
      const data = await response.json() as { xmlOriginal?: string | null };
      if (!data.xmlOriginal) throw new Error("O XML deste documento está indisponível.");
      saveFiscalXml(data.xmlOriginal, invoice.codigoIdentificador);
    } catch (error) {
      setMessageType("error");
      setMessage(error instanceof Error ? error.message : "Falha ao baixar o XML.");
    } finally { setXmlLoading(false); }
  }

  async function recusarNota() {
    if (!invoice || !canReject) return;

    const observation = rejectionObservation.trim();
    if (!observation) {
      setRejectionError("Informe a observação para recusar a nota.");
      return;
    }

    setIsRejecting(true);
    setMessage("");

    try {
      const res = await fetch(`/api/notas/${invoice.id}${canRejectWorkflow ? "/workflow/reject" : ""}`, {
        method: canRejectWorkflow ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(canRejectWorkflow ? { executionId: approvalInfo?.execution.id, revision: approvalInfo?.execution.revision, reason: observation } : {
          status: "RECUSADO",
          reason: observation,
          observacaoValidacao: observation
        })
      });

      if (!res.ok) {
        const error = await res.json().catch(() => null);
        setRejectionError(error?.error ?? "Não foi possível reprovar a nota.");
        return;
      }

      setIsRejectModalOpen(false);
      setRejectionError("");
      setMessageType("success");
      setMessage("Nota reprovada com sucesso.");
      setRejectionObservation("");
      await loadData();
    } catch {
      setRejectionError("Não foi possível comunicar com o servidor para reprovar a nota. Recarregue a página e tente novamente.");
    } finally {
      setIsRejecting(false);
    }
  }

  async function abrirModalAprovacao() {
    if (isFiscal && !hasOpenApproval) return;
    setApprovalError("");
    setEvaluation({ rating: null, qualifica: "", riskLevel: "", comment: "" });
    setStepApprovalValues({});
    setNextGroupId("");
    setStepOperationKey("");
    setIsApprovalModalOpen(true);

    if (!hasOpenApproval) {
      setPaymentDate("");
      return;
    }

    setIsLoadingStepApproval(true);
    try {
      const response = await fetch(`/api/notas/${params.id}/workflow`);
      const context = await response.json() as ApprovalInfo;
      if (!response.ok || !context.canComplete || !context.currentStep || !context.invoice) {
        throw new Error("Esta aprovação não está mais atribuída a você. Atualize a página.");
      }
      const values: Record<string, string> = {};
      for (const policy of context.currentStep.fields) {
        if (policy.fieldKey === "serviceEvaluation") continue;
        const value = context.invoice[policy.fieldKey];
        values[policy.fieldKey] = policy.fieldKey === "dataPagamento" && value
          ? String(value).slice(0, 10)
          : value === null || value === undefined ? "" : String(value);
      }
      const savedEvaluation = context.invoice.serviceEvaluation;
      if (savedEvaluation) {
        setEvaluation({ rating: savedEvaluation.rating as ApprovalEvaluation["rating"], qualifica: savedEvaluation.qualifica === null ? "" : savedEvaluation.qualifica ? "SIM" : "NAO", riskLevel: savedEvaluation.riskLevel, comment: savedEvaluation.comment ?? "" });
      }
      setApprovalInfo(context);
      setStepApprovalValues(values);
      setStepOperationKey(window.crypto.randomUUID());
    } catch (error) {
      setIsApprovalModalOpen(false);
      setMessageType("error");
      setMessage(error instanceof Error ? error.message : "Não foi possível abrir esta aprovação.");
    } finally {
      setIsLoadingStepApproval(false);
    }
  }

  async function aprovarComAvaliacao() {
    if (hasOpenApproval) {
      await concluirAprovacaoDaEtapa();
      return;
    }
    if (!invoice || !evaluation.rating || !evaluation.qualifica || !evaluation.riskLevel) {
      setApprovalError("Preencha a pontuação, o campo Qualifica, a classificação de risco e a data de pagamento para aprovar a nota.");
      return;
    }

    if (!paymentDate) {
      setApprovalError("Informe a data de pagamento para aprovar a nota.");
      return;
    }

    if (paymentDate < minimumPaymentDate()) {
      setApprovalError(`A data de pagamento deve ser a partir de ${minimumPaymentDate().split("-").reverse().join("/")}.`);
      return;
    }

    if (!installmentCount || Number(installmentCount) < 1) {
      setApprovalError("Informe um número de parcelas maior ou igual a 1.");
      return;
    }

    setIsApproving(true);
    setApprovalError("");

    try {
      const res = await fetch(`/api/notas/${invoice.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: "APROVADO",
          dataPagamento: paymentDateAtSaoPauloNoon(paymentDate).toISOString(),
          ordemCompra: purchaseOrder.trim() || null,
          ocContrato: contractPurchaseOrder.trim() || null,
          numeroParcelas: Number(installmentCount),
          serviceEvaluation: {
            rating: evaluation.rating,
            comment: "Qualificação registrada",
            riskLevel: evaluation.riskLevel,
            qualifica: evaluation.qualifica
          }
        })
      });

      if (!res.ok) {
        const error = await res.json().catch(() => null);
        setApprovalError(error?.error ?? "Não foi possível aprovar a nota. Confira os campos obrigatórios e tente novamente.");
        return;
      }

      setMessageType("success");
      setMessage("Nota aprovada com sucesso.");
      setIsApprovalModalOpen(false);
      setApprovalError("");
      setEvaluation({ rating: null, qualifica: "", riskLevel: "", comment: "" });
      setPurchaseOrder("");
      setContractPurchaseOrder("");
      setInstallmentCount("1");
      await loadData();
    } catch {
      setApprovalError("Não foi possível comunicar com o servidor para aprovar a nota. Recarregue a página e tente novamente.");
    } finally {
      setIsApproving(false);
    }
  }

  async function concluirAprovacaoDaEtapa() {
    if (!approvalInfo?.canComplete || !approvalInfo.currentStep || !stepOperationKey) return;
    if (approvalInfo.currentStep.nextGroupSelection?.required && !nextGroupId) { setApprovalError("Escolha o grupo que receberá a próxima etapa."); return; }
    if (approvalInfo.currentStep.nextGroupSelection?.required && !approvalInfo.currentStep.nextGroupSelection.options.length) { setApprovalError("Não há grupo ativo com membros elegíveis. Solicite ao administrador que ajuste o grupo e sincronize os gestores."); return; }
    const policies = approvalInfo.currentStep.fields.filter((policy) => policy.mode === "EDITABLE");
    const getValue = (key: string) => stepApprovalValues[key] ?? "";
    for (const policy of policies) {
      if (policy.fieldKey === "serviceEvaluation") continue;
      if (policy.required && !getValue(policy.fieldKey).trim()) {
        const label = workflowFields(invoice?.documentType ?? "NFSE").find((field) => field.key === policy.fieldKey)?.label ?? policy.fieldKey;
        setApprovalError(`Preencha o campo obrigatório: ${label}.`);
        return;
      }
    }
    const paymentDateKey = getValue("dataPagamento").slice(0, 10);
    if (policies.some((policy) => policy.fieldKey === "dataPagamento") && paymentDateKey && paymentDateKey < minimumPaymentDate()) {
      setApprovalError(`A data de pagamento deve ser a partir de ${minimumPaymentDate().split("-").reverse().join("/")}.`);
      return;
    }
    const installmentCountValue = getValue("numeroParcelas").trim();
    if (policies.some((policy) => policy.fieldKey === "numeroParcelas") && installmentCountValue && (!Number.isInteger(Number(installmentCountValue)) || Number(installmentCountValue) < 1)) {
      setApprovalError("O número de parcelas deve ser um inteiro maior ou igual a 1.");
      return;
    }
    const evaluationPolicy = policies.find((policy) => policy.fieldKey === "serviceEvaluation");
    const evaluationComplete = Boolean(evaluation.rating && evaluation.riskLevel);
    if (evaluationPolicy?.required && !evaluationComplete) {
      setApprovalError("Complete a avaliação do serviço com pontuação e classificação de risco.");
      return;
    }
    if (approvalInfo.currentStep.requiresPurchaseOrder && !getValue("ordemCompra").trim() && !getValue("ocContrato").trim()) {
      setApprovalError("Informe a ordem de compra ou o contrato para continuar.");
      return;
    }
    const fields: Record<string, unknown> = {};
    for (const policy of policies) {
      if (policy.fieldKey === "serviceEvaluation") {
        if (evaluationComplete) fields.serviceEvaluation = { rating: evaluation.rating, comment: evaluation.comment.trim() || "Avaliação registrada", riskLevel: evaluation.riskLevel, ...(evaluation.qualifica ? { qualifica: evaluation.qualifica } : {}) };
        continue;
      }
      const value = getValue(policy.fieldKey).trim();
      if (policy.fieldKey === "dataPagamento") fields[policy.fieldKey] = value ? paymentDateAtSaoPauloNoon(value).toISOString() : null;
      else if (policy.fieldKey === "numeroParcelas") { if (value) fields[policy.fieldKey] = Number(value); }
      else fields[policy.fieldKey] = value || null;
    }
    setIsApproving(true);
    setApprovalError("");
    try {
      const response = await fetch(`/api/notas/${invoice?.id}/workflow/complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ executionId: approvalInfo.execution.id, revision: approvalInfo.execution.revision, idempotencyKey: stepOperationKey, ...(approvalInfo.currentStep.nextGroupSelection?.required ? { nextGroupId } : {}), fields }) });
      const result = await response.json();
      if (!response.ok) throw new Error(String(result.error || "Não foi possível concluir esta aprovação.").replace(/workflow/gi, "aprovação"));
      setMessageType("success");
      setMessage(result.completed ? "Aprovação concluída." : "Aprovação registrada. A nota seguirá para a próxima etapa.");
      setIsApprovalModalOpen(false);
      await loadData();
    } catch (error) {
      setApprovalError((error instanceof Error ? error.message : "Não foi possível comunicar com o servidor.").replace(/workflow/gi, "aprovação"));
    } finally {
      setIsApproving(false);
    }
  }

  async function alterarStatusAprovado() {
    if (!invoice) return;

    const reason = statusChange.reason.trim();
    if (!reason) {
      setMessageType("error");
      setMessage("Informe o motivo para alterar ou cancelar uma aprovação.");
      return;
    }

    setIsChangingStatus(true);
    setMessage("");

    try {
      const res = await fetch(`/api/notas/${invoice.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: statusChange.status,
          reason
        })
      });

      if (!res.ok) {
        const error = await res.json().catch(() => null);
        setMessageType("error");
        setMessage(error?.error ?? "Não foi possível alterar o status da nota aprovada.");
        return;
      }

      setMessageType("success");
      setMessage(statusChange.status === "AGUARDANDO_APROVACAO" ? "Aprovação cancelada com sucesso." : "Status da nota aprovada alterado com sucesso.");
      setStatusChange({ status: "AGUARDANDO_APROVACAO", reason: "" });
      await loadData();
    } catch {
      setMessageType("error");
      setMessage("Não foi possível comunicar com o servidor para alterar o status da nota. Recarregue a página e tente novamente.");
    } finally {
      setIsChangingStatus(false);
    }
  }

  async function sendStatusCommunication() {
    if (!invoice) return;
    setIsSendingCommunication(true);
    setMessage("");

    const formData = new FormData();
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
      setIsSendingCommunication(false);
    }
  }

  async function resumeApproval() {
    if (!invoice || !approvalInfo?.canResume) return;
    setIsResumingApproval(true);
    setMessage("");
    try {
      const response = await fetch(`/api/notas/${invoice.id}/workflow/resume`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ executionId: approvalInfo.execution.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(String(result.error || "Não foi possível retomar a aprovação.").replace(/workflow/gi, "aprovação"));
      setMessageType("success");
      setMessage("A aprovação foi retomada.");
      await loadData();
    } catch (error) {
      setMessageType("error");
      setMessage((error instanceof Error ? error.message : "Não foi possível retomar a aprovação.").replace(/workflow/gi, "aprovação"));
    } finally {
      setIsResumingApproval(false);
    }
  }

  const isFiscal = invoice?.documentType === "NFE" || invoice?.documentType === "CTE";
  const hasOpenApproval = approvalInfo?.execution.status === "ACTIVE" || approvalInfo?.execution.status === "BLOCKED";
  function isApprovalFieldVisible(fieldKey: string) {
    if (!hasOpenApproval) return true;
    return approvalInfo?.currentStep?.fields.some((field) => field.fieldKey === fieldKey && field.mode !== "HIDDEN") ?? false;
  }
  const canApprove = Boolean(!isFiscal && !hasOpenApproval && invoice && me?.manager.role !== "FORNECEDOR" && ["AGUARDANDO_APROVACAO", "RECUSADO", "DADOS_INCONSISTENTES"].includes(invoice.status));
  const canApproveWorkflow = Boolean(approvalInfo?.execution.status === "ACTIVE" && approvalInfo.canComplete && me?.manager.role !== "FORNECEDOR");
  const canRejectWorkflow = approvalInfo?.execution.status === "ACTIVE" && approvalInfo.canReject === true;
  const canReject = canRejectWorkflow || Boolean(!isFiscal && !hasOpenApproval && invoice && me?.manager.role !== "FORNECEDOR" && ["AGUARDANDO_APROVACAO", "DADOS_INCONSISTENTES"].includes(invoice.status));
  const canChangeApprovedStatus = Boolean(!isFiscal && invoice && me?.manager.role !== "FORNECEDOR" && invoice.status === "APROVADO");
  const canReviewFiscal = Boolean(me?.manager.role === "ADMIN" && invoice?.fiscalDocument);
  const canReopen = Boolean(canReviewFiscal && invoice?.status === "RECUSADO" && (isFiscal || (invoice.statusProcessamento !== "PROCESSANDO" && !invoice.dataLancamentoDelphi)));
  const isCompletedWorkflow = approvalInfo?.execution.status === "COMPLETED";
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

  return <AppLayout>
    <MainHeader title="Detalhes da nota" subtitle={me ? `${me.manager.nome} (${me.manager.email})` : undefined} />

    {message && <p className={`message ${messageType === "error" ? "feedback-error" : ""}`} role={messageType === "error" ? "alert" : "status"}>{message}</p>}

    {loading && <section className="card mt-4" aria-busy="true"><p className="section-description" role="status">Carregando nota fiscal…</p></section>}

    {!loading && invoice && <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
      <div className="min-w-0">
      <section className="card space-y-5">
        <div className="section-header">
          <div className="min-w-0">
            <p className="text-sm font-semibold uppercase text-brand">Nota fiscal</p>
            <h2 className="section-title">{invoice.documentType ? DOCUMENT_TYPE_LABEL[invoice.documentType] : "NF"} {invoice.numeroNota}</h2>
            <p className="section-description break-words">{invoice.fornecedor?.nome ?? "Fornecedor pendente"} · {isFiscal ? "Chave de acesso" : "Código identificador"} <span className="break-all">{invoice.codigoIdentificador}</span></p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={() => router.push("/dashboard")}>Voltar ao dashboard</button>
            {isFiscal && <button type="button" className="btn-secondary" disabled={xmlLoading} onClick={() => void downloadCurrentXml()}>{xmlLoading ? "Baixando…" : "Baixar XML"}</button>}
            <span className={`badge ${STATUS_COLORS[invoice.status] ?? "badge-slate"}`}>{invoice.status.replaceAll("_", " ")}</span>
          </div>
        </div>

        {isFiscal ? <>
          <div className="grid gap-3 md:grid-cols-3">
            {isApprovalFieldVisible("valorParaAprovacao") && <DetailItem label="Valor de referência do XML" value={formatFiscalDecimal(invoice.referenceValue, true)} />}
            {invoice.origemValorParaAprovacao === "VALIDACAO_ADMINISTRATIVA" && isApprovalFieldVisible("valorParaAprovacao") && <DetailItem label="Valor para aprovação" value={formatCurrency(invoice.valorParaAprovacao)} />}
            {isApprovalFieldVisible("tomadorNome") && <DetailItem label="Empresa" value={invoice.empresa?.nomeExibicao ?? "Vínculo pendente"} />}
            {isApprovalFieldVisible("dataEmissao") && <DetailItem label="Emissão" value={formatDate(invoice.dataEmissao)} />}
            <DetailItem label="Situação fiscal" value={invoice.fiscalStatus ? FISCAL_STATUS_LABEL[invoice.fiscalStatus] : null} />
          </div>
          {invoice.adminReview?.status === "PENDENTE" && <p className="badge badge-warning">Revisão pendente</p>}
          {!approvalInfo && invoice.status === "AGUARDANDO_APROVACAO" && invoice.adminReview?.status !== "PENDENTE" && <p className="text-sm text-muted">Aguardando encaminhamento para o workflow deste tipo.</p>}
        </> : <>
        {invoice.statusProcessamento === "ERRO" && <div className="rounded-md border-2 border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 shadow-sm" role="alert"><p className="font-bold">⚠ Erro no processamento — revise antes de reaprovar</p><p className="mt-1">{invoice.observacaoValidacao || "Consulte o histórico da nota para identificar a causa do erro antes de tentar uma nova aprovação."}</p></div>}

        <div className="grid gap-3 md:grid-cols-3">
          {isApprovalFieldVisible("valorParaAprovacao") && <DetailItem label={invoice.origemValorParaAprovacao === "VALIDACAO_ADMINISTRATIVA" ? "Valor para aprovação (validado pelo admin)" : "Valor de serviço"} value={formatCurrency(invoice.valorParaAprovacao ?? invoice.valorServico ?? invoice.valorLiquido ?? invoice.valorBaseCalculo)} />}
          {isApprovalFieldVisible("dataEmissao") && <DetailItem label="Emissão" value={formatDate(invoice.dataEmissao)} />}
          {isApprovalFieldVisible("dataCompetencia") && <DetailItem label="Competência" value={formatCompetence(invoice.dataCompetencia)} />}
          {isApprovalFieldVisible("prestadorNome") && <DetailItem label="Fornecedor" value={invoice.fornecedor?.nome} />}
          {isApprovalFieldVisible("prestadorCnpj") && <DetailItem label="CNPJ fornecedor" value={invoice.fornecedor?.cnpj ?? invoice.prestadorCnpj} />}
          <DetailItem label="Código externo" value={invoice.fornecedor?.codigoExterno} />
          {isApprovalFieldVisible("tomadorNome") && <DetailItem label="Tomador" value={invoice.tomadorNome} />}
          {isApprovalFieldVisible("tomadorCnpj") && <DetailItem label="CNPJ tomador" value={invoice.tomadorCnpj} />}
          {isApprovalFieldVisible("tomadorEmail") && <DetailItem label="E-mail tomador" value={invoice.tomadorEmail} />}
        </div>

        {isApprovalFieldVisible("descricaoServico") && <DetailTextItem label="Descrição do serviço" value={invoice.descricaoServico} />}

        <div className="grid gap-3 md:grid-cols-2">
          {isApprovalFieldVisible("localEmissao") && <DetailItem label="Local de emissão" value={invoice.localEmissao} />}
          {isApprovalFieldVisible("localPrestacao") && <DetailItem label="Local de prestação" value={invoice.localPrestacao} />}
          {isApprovalFieldVisible("municipioIncidencia") && <DetailItem label="Município de incidência" value={invoice.municipioIncidencia} />}
          {isApprovalFieldVisible("nbsDescricao") && <DetailItem label="NBS / serviço" value={invoice.nbsDescricao} />}
          {isApprovalFieldVisible("itemTributacaoNac") && <DetailItem label="Item tributação nacional" value={invoice.itemTributacaoNac} />}
          {isApprovalFieldVisible("itemTributacaoMun") && <DetailItem label="Item tributação municipal" value={invoice.itemTributacaoMun} />}
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {isApprovalFieldVisible("valorServico") && <DetailItem label="Valor do serviço" value={invoice.valorServico == null ? "-" : formatCurrency(invoice.valorServico)} />}
          <DetailItem label="Valor retido" value={formatCurrency(invoice.valorTotalRetido)} hint={<RetentionHint details={invoice.retentionDetails} />} />
          {isApprovalFieldVisible("valorLiquido") && <DetailItem label="Valor líquido" value={formatCurrency(invoice.valorLiquido)} />}
          {isApprovalFieldVisible("valorBaseCalculo") && <DetailItem label="Base cálculo" value={formatCurrency(invoice.valorBaseCalculo)} />}
          {isApprovalFieldVisible("valorIssqn") && <DetailItem label="ISSQN" value={formatCurrency(invoice.valorIssqn)} />}
          {isApprovalFieldVisible("aliquota") && <DetailItem label="Alíquota" value={invoice.aliquota === null || invoice.aliquota === undefined ? "-" : `${invoice.aliquota}%`} />}
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <DetailItem label="Responsável validação" value={getResponsibleName(invoice)} />
          <DetailItem label="Data validação" value={formatDateTime(invoice.dataValidacao)} />
          {isApprovalFieldVisible("dataPagamento") && <DetailItem label="Data de vencimento" value={formatDate(invoice.dataPagamento)} />}
          {isApprovalFieldVisible("ordemCompra") && <DetailItem label="Ordem de Compra – Pontual" value={invoice.ordemCompra} />}
          <DetailItem label="Código Delphi" value={invoice.codigoDelphi} />
          {isApprovalFieldVisible("ocContrato") && <DetailItem label="Ordem de Compra – Contrato" value={invoice.ocContrato} />}
          {isApprovalFieldVisible("numeroParcelas") && <DetailItem label="Número de parcelas" value={invoice.numeroParcelas ?? 1} />}
          <DetailItem label="Lançamento Delphi" value={formatDateTime(invoice.dataLancamentoDelphi)} />
        </div>

        {isApprovalFieldVisible("observacaoValidacao") && invoice.observacaoValidacao && invoice.statusProcessamento !== "ERRO" && <div className="rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900"><strong>Observação de validação:</strong> {invoice.observacaoValidacao}</div>}
        </>}
      </section>
      {(invoice.documentType === "NFE" || invoice.documentType === "CTE") && <FiscalDetails data={invoice.fiscalDocument} documentType={invoice.documentType} />}
      </div>

      <aside className="space-y-4">

        {canReviewFiscal && invoice.fiscalDocument && <FiscalReviewActions invoiceId={invoice.id} versions={invoice.fiscalDocument.versions} reasons={invoice.adminReview?.status === "PENDENTE" ? invoice.adminReview.motivos : []} companyCnpj={invoice.empresa?.cnpj ?? invoice.tomadorCnpj} supplierCnpj={invoice.prestadorCnpj} canReopen={canReopen} onChanged={() => loadData(false)} />}
        {invoice.fiscalDocument && <FiscalHistory data={invoice.fiscalDocument} />}

        {approvalInfo?.execution.status === "ACTIVE" && <section className="card space-y-3"><div><h3 className="section-title">Etapa de aprovação</h3><p className="section-description">{approvalInfo.currentStep?.name ?? "Aprovação em andamento"}</p></div><p className="text-sm text-slate-600">Responsáveis: {approvalInfo.tasks.filter((task) => !task.completedAt).map((task) => task.managerName).join(", ") || "Aguardando responsável"}</p>{canApproveWorkflow ? <><button type="button" className="btn-primary w-full" onClick={abrirModalAprovacao}>Aprovar nota</button>{canReject && <button type="button" className="btn-secondary w-full border-rose-300 !text-rose-700 hover:!bg-rose-50" onClick={() => { setRejectionObservation(""); setRejectionError(""); setIsRejectModalOpen(true); }}>Reprovar nota</button>}</> : <p className="text-sm text-slate-600">Esta aprovação está atribuída a outro responsável.</p>}</section>}
        {canReject && approvalInfo?.execution.status !== "ACTIVE" && <section className="card space-y-3 border-rose-200 bg-rose-50/50"><div><h3 className="section-title">Reprovar nota</h3><p className="section-description">A observação será registrada no histórico.</p></div><button type="button" className="btn-secondary w-full border-rose-300 !text-rose-700 hover:!bg-rose-100" onClick={() => { setRejectionObservation(""); setRejectionError(""); setIsRejectModalOpen(true); }}>Reprovar nota</button></section>}
        {approvalInfo?.execution.status === "BLOCKED" && <section className="card space-y-3 border-amber-200 bg-amber-50/50"><div><h3 className="section-title">Aprovação aguardando responsável</h3><p className="section-description">{approvalInfo.currentStep?.name ?? "Etapa pendente"}</p></div><p className="text-sm text-slate-700">A etapa será encaminhada quando houver um responsável ativo.</p>{approvalInfo.canResume && <button type="button" className="btn-secondary w-full" disabled={isResumingApproval} onClick={resumeApproval}>{isResumingApproval ? "Retomando…" : "Retomar aprovação"}</button>}</section>}

        {!isFiscal && me?.manager.role === "ADMIN" && (!approvalInfo || isCompletedWorkflow) && <section className="card space-y-4 border-blue-200 bg-blue-50/40 ring-1 ring-blue-100">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-blue-700">Somente administradores</p>
            <h3 className="section-title">{isCompletedWorkflow ? "Finalizar nota" : "Alterar status e comunicar"}</h3>
            <p className="section-description">{isCompletedWorkflow ? "A aprovação foi concluída. Para processar, informe o código Delphi. Se houver inconsistência, comunique os responsáveis e reabra o último step para conferência do gestor." : "Atualize o status e envie os dados da nota aos responsáveis. Os destinatários podem ser gestores ou outros contatos."}</p>
          </div>
          <label className="approval-field"><span className="approval-field-label">Novo status</span><select className="approval-field-control" value={communication.status} onChange={(event) => setCommunication((current) => ({ ...current, status: event.target.value as InvoiceStatus }))}>{STATUS_OPTIONS.filter((option) => (option.value !== invoice.status || option.value === communication.status) && (!isCompletedWorkflow || ["PROCESSADO", "DADOS_INCONSISTENTES"].includes(option.value))).map((option) => <option key={option.value} value={option.value} disabled={option.value === invoice.status}>{option.label}</option>)}</select></label>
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
        </section>}


        {canChangeApprovedStatus && <section id="revogar-aprovacao" className="card space-y-4 border-amber-200 bg-amber-50/50 scroll-mt-6 ring-1 ring-amber-100">
          <div>
            <h3 className="section-title">Revogar ou alterar aprovação</h3>
            <p className="section-description">Escolha “Cancelar aprovação” para voltar a nota para a fila, ou selecione outro status quando a aprovação anterior foi feita com erro. A alteração será registrada no histórico.</p>
          </div>
          <label>Novo status<select value={statusChange.status} onChange={(event) => setStatusChange((prev) => ({ ...prev, status: event.target.value as Exclude<InvoiceStatus, "APROVADO"> }))}>{APPROVED_STATUS_CHANGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
          <p className="rounded-md border border-amber-200 bg-surface-container-lowest p-3 text-xs font-semibold text-amber-900">{APPROVED_STATUS_CHANGE_OPTIONS.find((option) => option.value === statusChange.status)?.description}</p>
          <label>Motivo da alteração<textarea value={statusChange.reason} onChange={(event) => setStatusChange((prev) => ({ ...prev, reason: event.target.value }))} rows={4} maxLength={500} placeholder="Descreva o erro ou motivo para cancelar/alterar a aprovação" /></label>
          <button type="button" className="btn-secondary w-full" onClick={alterarStatusAprovado} disabled={isChangingStatus || !statusChange.reason.trim()}>{isChangingStatus ? "Registrando..." : statusChange.status === "AGUARDANDO_APROVACAO" ? "Cancelar aprovação" : "Alterar status"}</button>
        </section>}

        {canApprove && <section className="card space-y-4">
          <div>
            <h3 className="section-title">Aprovar nota</h3>
            <p className="section-description">Abra a confirmação para registrar a avaliação e a data de pagamento obrigatórias.</p>
          </div>
          <button type="button" className="btn-primary w-full" onClick={abrirModalAprovacao}>Aprovar nota</button>
        </section>}

        <section className="card">
          <div className="section-header">
            <div><h3 className="section-title">Histórico</h3><p className="section-description">Linha do tempo da nota.</p></div>
            <span className="badge badge-slate">{events.length}</span>
          </div>
          <div className="space-y-3 border-l-2 border-border pl-4">{events.length ? events.map((event) => <article key={event.id} className="rounded-md border border-border bg-surface-container-low p-4"><p className="text-xs font-bold uppercase text-slate-500">{event.actionType}</p><p className="mt-1 text-sm font-semibold text-slate-900">{event.actionDescription || "Interação registrada"}</p><p className="text-xs text-slate-500">{event.actorName || "Sistema"} • {formatDateTime(event.createdAt)}</p>{event.reason && <p className="mt-2 text-xs font-semibold text-rose-700">Motivo: {event.reason}</p>}{event.comment && <p className="mt-1 text-xs text-slate-700">{event.comment}</p>}</article>) : <p className="section-description">Nenhum histórico registrado.</p>}</div>
        </section>
      </aside>
    </div>}

    {!loading && invoice && isApprovalModalOpen && <>
      <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-sm" onClick={() => !isApproving && setIsApprovalModalOpen(false)} />
      <section role="dialog" aria-modal="true" aria-labelledby="detail-approval-modal-title" className="fixed inset-x-2 top-4 z-50 mx-auto max-h-[calc(100svh-2rem)] w-auto max-w-2xl overflow-y-auto rounded-md bg-surface-container-lowest p-4 shadow-elevated sm:inset-x-0 sm:top-8 sm:w-[92vw] sm:p-6">
        <div className="section-header"><div><h3 id="detail-approval-modal-title" className="section-title">Confirmar aprovação</h3><p className="section-description">Nota {invoice.numeroNota} • fornecedor {invoice.fornecedor?.nome ?? "Fornecedor pendente"}</p></div><span className="badge badge-blue">Aprovação</span></div>
        {invoice.statusProcessamento === "ERRO" && <div className="mt-4 rounded-md border-2 border-rose-300 bg-rose-50 p-4 text-sm text-rose-950 shadow-sm" role="alert"><p className="font-bold">⚠ Esta nota apresentou erro no processamento</p><p className="mt-1">Revise a causa antes de reaprovar: {invoice.observacaoValidacao || "consulte o histórico da nota para identificar o erro."}</p></div>}
        {approvalError && <div className="mt-4 rounded-md border border-rose-300 bg-rose-50 p-3 text-sm font-medium text-rose-950" role="alert">{approvalError}</div>}
        {isLoadingStepApproval ? <p role="status" className="mt-4 rounded border border-slate-200 bg-slate-50 p-4 text-sm">Carregando os campos desta aprovação…</p> : hasOpenApproval && approvalInfo?.currentStep ? <div className="mt-5 space-y-3"><p className="text-sm text-slate-600">Preencha os campos editáveis desta aprovação.</p>{approvalInfo.currentStep.nextGroupSelection?.required && <label className="approval-field"><span className="approval-field-label">Grupo que receberá {approvalInfo.currentStep.nextGroupSelection.nextStepName}</span><select className="approval-field-control" value={nextGroupId} onChange={(event) => setNextGroupId(event.target.value)} required><option value="">Selecione um grupo</option>{approvalInfo.currentStep.nextGroupSelection.options.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}</select>{!approvalInfo.currentStep.nextGroupSelection.options.length && <span role="status" className="text-xs text-amber-800">Sem grupos disponíveis. O administrador precisa ajustar a composição e sincronizar os gestores.</span>}</label>}<WorkflowApprovalFields documentType={invoice.documentType} policies={approvalInfo.currentStep.fields} values={stepApprovalValues} onValueChange={(key, value) => setStepApprovalValues((current) => ({ ...current, [key]: value }))} evaluation={evaluation} onEvaluationChange={(update) => setEvaluation((current) => ({ ...current, ...update }))} />{approvalInfo.currentStep.requiresPurchaseOrder && <p className="text-xs text-slate-600">Informe uma ordem de compra ou de contrato.</p>}</div> : <div className="mt-5 space-y-4">
          <div role="group" aria-labelledby="detail-rating-label" aria-describedby="detail-rating-scale"><p id="detail-rating-label" className="mb-2 text-sm font-semibold text-slate-800">Pontuação do serviço</p><div className="grid grid-cols-5 gap-2">{[1, 2, 3, 4, 5].map((rate) => { const description = getRatingLabel(rate); return <button key={rate} type="button" aria-label={`${rate} - ${description}`} title={`${rate} - ${description}`} className={`rounded-md border p-3 text-center text-sm font-bold transition ${evaluation.rating === rate ? "border-blue-500 bg-blue-50 text-blue-900 shadow-sm" : "border-slate-200 !bg-white !text-slate-700 hover:!bg-slate-50"}`} onClick={() => setEvaluation((prev) => ({ ...prev, rating: rate as 1 | 2 | 3 | 4 | 5 }))}>{rate}</button>; })}</div><div className="mt-2"><RatingScaleHint id="detail-rating-scale" /></div></div>
          <div className="grid gap-3 sm:grid-cols-2"><label className="approval-field"><span className="approval-field-label">Qualifica?</span><select className="approval-field-control" aria-describedby="detail-qualifica-help" value={evaluation.qualifica} onChange={(event) => setEvaluation((prev) => ({ ...prev, qualifica: event.target.value as "SIM" | "NAO" }))}><option value="">Selecione</option><option value="SIM">Sim</option><option value="NAO">Não</option></select><QualificaHelpText id="detail-qualifica-help" /></label><label className="approval-field"><span className="approval-field-label">Classificação de risco</span><select className="approval-field-control" value={evaluation.riskLevel} onChange={(event) => setEvaluation((prev) => ({ ...prev, riskLevel: event.target.value as RiskLevel }))}><option value="">Selecione</option><option value="BAIXO">Baixo</option><option value="MEDIO">Médio</option><option value="ALTO">Alto</option></select></label></div>
          <label className="approval-field"><span className="approval-field-label">Data de vencimento</span><input className="approval-field-control" type="date" min={minimumPaymentDate()} value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} required /><span className="text-xs text-muted">A partir de {minimumPaymentDate().split("-").reverse().join("/")}.</span></label>
          <div className="grid gap-3 sm:grid-cols-2"><label className="approval-field"><span className="approval-field-label">Ordem de Compra – Pontual <span className="text-xs font-normal text-slate-500">(opcional)</span></span><input className="approval-field-control" type="text" inputMode="numeric" pattern="[0-9]*" value={purchaseOrder} onChange={(event) => setPurchaseOrder(onlyDigits(event.target.value))} maxLength={120} placeholder="Somente números" /></label><label className="approval-field"><span className="approval-field-label">Ordem de Compra – Contrato <span className="text-xs font-normal text-slate-500">(opcional)</span></span><input className="approval-field-control" type="text" inputMode="numeric" pattern="[0-9]*" value={contractPurchaseOrder} onChange={(event) => setContractPurchaseOrder(onlyDigits(event.target.value))} maxLength={120} placeholder="Somente números" /></label></div>
          <label className="approval-field"><span className="approval-field-label">Número de parcelas</span><input className="approval-field-control" type="text" inputMode="numeric" pattern="[0-9]*" value={installmentCount} onChange={(event) => setInstallmentCount(onlyDigits(event.target.value))} onBlur={() => { if (!installmentCount || Number(installmentCount) < 1) setInstallmentCount("1"); }} required /></label>
          <QualificationProcedureLink />
        </div>}
        <div className="form-actions mt-5"><button type="button" className="btn-secondary" onClick={() => setIsApprovalModalOpen(false)} disabled={isApproving}>Cancelar</button><button type="button" className="btn-primary" onClick={aprovarComAvaliacao} disabled={isApproving || isLoadingStepApproval}>{isLoadingStepApproval ? "Carregando…" : isApproving ? "Aprovando..." : "Confirmar aprovação"}</button></div>
      </section>
    </>}

    {isRejectModalOpen && canReject && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/50 p-3 pt-[10vh] backdrop-blur-sm sm:p-6" onMouseDown={(event) => { if (event.target === event.currentTarget && !isRejecting) setIsRejectModalOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="reject-modal-title" className="w-full max-w-lg rounded-md bg-surface-container-lowest p-5 shadow-elevated sm:p-6">
        <div className="section-header"><div><h2 id="reject-modal-title" className="section-title">Reprovar nota</h2><p className="section-description">Nota {invoice?.numeroNota}. A recusa será registrada no histórico e não poderá ser desfeita por esta tela.</p></div><span className="badge bg-rose-100 text-rose-800">Recusa</span></div>
        {rejectionError && <p className="mt-4 rounded-md border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900" role="alert">{rejectionError}</p>}
        <label className="approval-field mt-4"><span className="approval-field-label">Motivo da recusa <span className="text-rose-700">(obrigatório)</span></span><textarea autoFocus className="approval-field-control" value={rejectionObservation} onChange={(event) => { setRejectionObservation(event.target.value); setRejectionError(""); }} rows={4} maxLength={500} placeholder="Descreva por que a nota está sendo recusada" required /></label>
        <div className="form-actions mt-5"><button type="button" className="btn-secondary" onClick={() => setIsRejectModalOpen(false)} disabled={isRejecting}>Cancelar</button><button type="button" className="btn-primary !bg-rose-700 hover:!bg-rose-800" onClick={recusarNota} disabled={isRejecting || !rejectionObservation.trim()}>{isRejecting ? "Registrando…" : "Confirmar reprovação"}</button></div>
      </section>
    </div>}

  </AppLayout>;
}



