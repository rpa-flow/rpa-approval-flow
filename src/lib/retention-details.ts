export type RetentionDetails = {
  items: Array<{ label: string; amount: string }>;
  socialSource?: "description" | "grouped";
  // A estimativa detalha o grupo já incluído em items, sem compor o total de novo.
  socialEstimate?: {
    base: string;
    items: Array<{ label: string; rate: string; amount: string }>;
  };
  zeroTotal?: boolean;
  nonWithheldIss?: string;
  nonWithheldContributions?: Array<{ label: "PIS" | "COFINS"; xmlAmount?: string }>;
  issRate?: string;
  status: "complete" | "partial" | "unavailable";
};

type ParsedRetentionSource = {
  descricaoServico?: string;
  valorServico?: string;
  valorTotalRetido?: string;
  valorIssqn?: string;
  aliquota?: string;
  extras: Record<string, string>;
  documentDetail: { layout: string };
};

const federalPrefix = "NFSe.infNFSe.DPS.infDPS.valores.trib.tribFed.";

function cents(value: string | null | undefined) {
  if (value == null || !/^\d+(?:[.,]\d{1,2})?$/.test(value.trim())) return undefined;
  const [whole, fraction = ""] = value.trim().replace(",", ".").split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) ? amount : undefined;
}

// NFS-e nacional, NT 007: vRetCSLL contém o conjunto indicado por tpRetPisCofins.
const socialGroups = new Map<string, string[]>([
  ["3", ["PIS", "COFINS", "CSLL"]], ["4", ["PIS", "COFINS"]],
  ["5", ["PIS"]], ["6", ["COFINS"]], ["7", ["COFINS", "CSLL"]],
  ["8", ["CSLL"]], ["9", ["PIS", "CSLL"]]
]);

// NT 007: só indicar ausência de retenção quando o código a confirma.
// vPis e vCofins podem informar débitos próprios do prestador.
function nonWithheldContributions(fields: Record<string, string>, flag: string) {
  const retained = socialGroups.get(flag);
  if (!retained && flag !== "0" && flag !== "2") return;

  const result: NonNullable<RetentionDetails["nonWithheldContributions"]> = [];
  for (const [label, key] of [["PIS", "vPis"], ["COFINS", "vCofins"]] as const) {
    const explicit = fields[federalPrefix + "vRet" + label];
    if (retained?.includes(label) || (explicit != null && cents(explicit) !== 0)) continue;
    const amount = cents(fields[federalPrefix + "piscofins." + key]);
    result.push(amount === undefined ? { label } : { label, xmlAmount: (amount / 100).toFixed(2) });
  }
  return result.length ? result : undefined;
}

// Lei 10.833/2003, art. 31. Alíquotas de referência em centésimos de ponto percentual.
const socialRates = [
  { label: "PIS", basisPoints: 65 },
  { label: "COFINS", basisPoints: 300 },
  { label: "CSLL", basisPoints: 100 }
];

function estimateSocialGroup(parsed: ParsedRetentionSource, grouped: number, description: string) {
  const fields = parsed.extras;
  const base = cents(parsed.valorServico);
  if (!base || fields[federalPrefix + "piscofins.tpRetPisCofins"] !== "3") return;
  // Não substituir retenções explícitas ou um detalhamento incompleto/divergente.
  if (["vRetPIS", "vRetCOFINS"].some(key => fields[federalPrefix + key] != null)) return;
  if (/\b(?:PIS|COFINS|CSLL|CSSL)\b/i.test(description)) return;
  const xmlBase = fields[federalPrefix + "piscofins.vBCPisCofins"];
  if (xmlBase != null && cents(xmlBase) !== base) return;

  // Arredondamento por contribuição, em centavos inteiros, sem distribuir diferenças.
  let sum = 0;
  const items = socialRates.map(({ label, basisPoints }) => {
    const amount = Number((BigInt(base) * BigInt(basisPoints) + 5000n) / 10000n);
    sum += amount;
    return { label, rate: String(basisPoints / 100).replace(".", ","), amount: (amount / 100).toFixed(2) };
  });
  if (sum !== grouped || items.some(item => item.amount === "0.00")) return;
  return { base: (base / 100).toFixed(2), items };
}

function describedAmounts(description: string, labels: string[], total: number) {
  const amounts = new Map<string, number>();
  const pattern = /\breten[cç][aã]o\s+(?:de\s+)?(PIS|COFINS|CSLL|CSSL)\s*[:=-]\s*(?:R\$\s*)?(?:[\d.,]+\s*[x×*]\s*[\d.,]+\s*%\s*=\s*(?:R\$\s*)?)?(\d+(?:\.\d{3})*,\d{2}|\d+\.\d{2})(?=\s*(?:[|;\r\n]|$))/gi;
  for (const match of description.matchAll(pattern)) {
    const label = match[1].toUpperCase().replace("CSSL", "CSLL");
    const amount = cents(match[2].includes(",") ? match[2].replace(/\./g, "") : match[2]);
    if (!amount || !labels.includes(label) || amounts.has(label)) return;
    amounts.set(label, amount);
  }
  if (amounts.size === labels.length && Array.from(amounts.values()).reduce((a, b) => a + b, 0) === total) {
    return amounts;
  }
}

export function getRetentionDetails(
  parsed: ParsedRetentionSource | undefined,
  total: string | null | undefined
): RetentionDetails {
  const items: RetentionDetails["items"] = [];
  const info: Omit<RetentionDetails, "items" | "status"> = {};
  const totalCents = cents(total);
  if (totalCents === 0) info.zeroTotal = true;
  let identifiedCents = 0;
  if (parsed?.documentDetail.layout === "NACIONAL") {
    const prefix = federalPrefix;
    const fields = parsed.extras;
    const record = (label: string, amount: number | undefined) => {
      if (amount === undefined || amount <= 0) return;
      items.push({ label, amount: (amount / 100).toFixed(2) });
      identifiedCents += amount;
    };
    const issFlag = fields["NFSe.infNFSe.DPS.infDPS.valores.trib.tribMun.tpRetISSQN"];
    if (issFlag === "2" || issFlag === "3") record("ISS", cents(parsed.valorIssqn));

    const iss = cents(parsed.valorIssqn);
    const rate = parsed.aliquota?.trim();
    if (iss && rate && /^\d+(?:[.,]\d+)?$/.test(rate)) info.issRate = rate.replace(".", ",");
    if (issFlag === "1" && iss) info.nonWithheldIss = (iss / 100).toFixed(2);

    const add = (label: string, field: string, fallback?: string) => {
      const primary = cents(fields[prefix + field]);
      record(label, primary ?? (fallback ? cents(fields[prefix + fallback]) : undefined));
    };
    add("IRRF", "vRetIRRF");
    add("INSS", "vRetINSS");
    add("Contribuição previdenciária", "vRetCP");
    const flag = fields[prefix + "piscofins.tpRetPisCofins"];
    const nonWithheld = nonWithheldContributions(fields, flag);
    if (nonWithheld) info.nonWithheldContributions = nonWithheld;
    const labels = socialGroups.get(flag);
    const grouped = cents(fields[prefix + "vRetCSLL"]);
    if (labels && grouped) {
      if (labels.length === 1) {
        record(labels[0], grouped);
      } else {
        const description = parsed.descricaoServico ?? fields["NFSe.infNFSe.DPS.infDPS.serv.cServ.xDescServ"] ?? "";
        const amounts = describedAmounts(description, labels, grouped);
        if (amounts) {
          info.socialSource = "description";
          for (const label of labels) record(label, amounts.get(label));
        } else {
          info.socialSource = "grouped";
          record(labels.join(" + "), grouped);
          if (identifiedCents === totalCents && cents(parsed.valorTotalRetido) === totalCents) {
            const estimate = estimateSocialGroup(parsed, grouped, description);
            if (estimate) info.socialEstimate = estimate;
          }
        }
      }
    } else {
      add("CSLL", "vRetCSLL");
      add("PIS", "vRetPIS", flag === "1" ? "piscofins.vPis" : undefined);
      add("COFINS", "vRetCOFINS", flag === "1" ? "piscofins.vCofins" : undefined);
    }
  }
  return {
    ...info,
    items,
    status: !items.length ? "unavailable" : totalCents === identifiedCents ? "complete" : "partial"
  };
}
