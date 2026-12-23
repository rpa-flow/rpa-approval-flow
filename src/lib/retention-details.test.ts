import test from "node:test";
import assert from "node:assert/strict";
import { getRetentionDetails } from "./retention-details.ts";
import { parseNFSeXml } from "./nfse-parser.ts";

const prefix = "NFSe.infNFSe.DPS.infDPS.valores.trib.tribFed.";
function source(fields: Record<string, string>, layout = "NACIONAL") {
  return { documentDetail: { layout }, extras: Object.fromEntries(Object.entries(fields).map(([key, value]) => [prefix + key, value])) };
}

test("identifies explicit retentions and reconciles cents", () => {
  assert.deepEqual(getRetentionDetails(source({ vRetIRRF: "13.35", vRetCSLL: "8,90" }), "22.25"), {
    items: [{ label: "IRRF", amount: "13.35" }, { label: "CSLL", amount: "8.90" }], status: "complete"
  });
});

test("does not claim tax amounts are withheld without the withholding flag", () => {
  for (const flag of [undefined, "0", "2"]) {
    const fields: Record<string, string> = { "piscofins.vPis": "5.79", "piscofins.vCofins": "26.70" };
    if (flag !== undefined) fields["piscofins.tpRetPisCofins"] = flag;
    assert.equal(getRetentionDetails(source(fields), "32.49").status, "unavailable");
  }
});

test("uses marked PIS/COFINS and prioritizes explicit amounts without double counting", () => {
  const result = getRetentionDetails(source({ vRetPIS: "5.79", "piscofins.tpRetPisCofins": "1", "piscofins.vPis": "5.79", "piscofins.vCofins": "26.70" }), "32.49");
  assert.equal(result.items.length, 2);
  assert.equal(result.status, "complete");
});

test("flags a partial or inconsistent breakdown without changing the total", () => {
  for (const total of ["100.00", "0", undefined]) {
    assert.equal(getRetentionDetails(source({ vRetIRRF: "10.00" }), total).status, "partial");
  }
});

test("handles missing XML, unsupported layouts and invalid amounts", () => {
  assert.equal(getRetentionDetails(undefined, "10.00").status, "unavailable");
  assert.equal(getRetentionDetails(source({ vRetIRRF: "10" }, "ABRASF"), "10").status, "unavailable");
  assert.deepEqual(getRetentionDetails(source({ vRetIRRF: "abc", vRetCSLL: "-1", vRetINSS: "0", vRetCP: "1.234" }), "0").items, []);
});

test("includes ISS only when withheld by the recipient or intermediary", () => {
  for (const flag of ["1", "2", "3", "", "9"]) {
    const parsed = { ...source({ vRetPIS: "1.20", vRetCOFINS: "3.80" }), valorIssqn: "5,00" };
    parsed.extras["NFSe.infNFSe.DPS.infDPS.valores.trib.tribMun.tpRetISSQN"] = flag;
    const withheld = flag === "2" || flag === "3";
    const details = getRetentionDetails(parsed, withheld ? "10" : "5");
    assert.equal(details.status, "complete");
    assert.deepEqual(details.items.find(item => item.label === "ISS"), withheld ? { label: "ISS", amount: "5.00" } : undefined);
    if (withheld) assert.equal(getRetentionDetails(parsed, "5").status, "partial");
  }
});

const description = "Retencao PIS: 766,08 x 0,65% = 4,98 | Retencao COFINS: 766,08 x 3% = 22,98 | Retencao IR: 766,08 x 1,5% = 11,49 | Retencao CSSL: 766,08 x 1% = 7,66 | Pedido: 123";
const grouped = source({ "piscofins.tpRetPisCofins": "3", vRetCSLL: "35.62", vRetIRRF: "11.49" });

test("splits the declared social total and excludes non-withheld ISS", () => {
  const parsed = { ...grouped, descricaoServico: description, valorIssqn: "15.32",
    extras: { ...grouped.extras, "NFSe.infNFSe.DPS.infDPS.valores.trib.tribMun.tpRetISSQN": "1" } };
  assert.deepEqual(getRetentionDetails(parsed, "47.11"), {
    items: [{ label: "IRRF", amount: "11.49" }, { label: "PIS", amount: "4.98" },
      { label: "COFINS", amount: "22.98" }, { label: "CSLL", amount: "7.66" }],
    status: "complete", socialSource: "description", nonWithheldIss: "15.32"
  });
});

test("keeps the group if descriptions are missing, duplicated or off by one cent", () => {
  for (const descricaoServico of ["", description + " | Retenção PIS: 4,98", description.replace("7,66", "7,65")]) {
    const result = getRetentionDetails({ ...grouped, descricaoServico }, "47.11");
    assert.equal(result.socialSource, "grouped");
    assert.deepEqual(result.items[1], { label: "PIS + COFINS + CSLL", amount: "35.62" });
  }
});

test("respects the tax combination and ignores own PIS and COFINS debits", () => {
  for (const [index, label] of ["PIS + COFINS", "PIS", "COFINS", "COFINS + CSLL", "CSLL", "PIS + CSLL"].entries()) {
    const parsed = source({ "piscofins.tpRetPisCofins": String(index + 4), vRetCSLL: "10", "piscofins.vPis": "2", "piscofins.vCofins": "8" });
    assert.deepEqual(getRetentionDetails(parsed, "10").items, [{ label, amount: "10.00" }]);
  }
});

test("preserves the applied ISS percentage without changing the retained amount", () => {
  const parsed = { ...source({}), valorIssqn: "10.00" };
  parsed.extras["NFSe.infNFSe.DPS.infDPS.valores.trib.tribMun.tpRetISSQN"] = "2";
  const details = getRetentionDetails({ ...parsed, aliquota: "2.50" }, "10");
  assert.equal(details.issRate, "2,50");
  assert.deepEqual(details.items, [{ label: "ISS", amount: "10.00" }]);
  assert.equal(getRetentionDetails(parsed, "10").issRate, undefined);
});

const socialExample = {
  ...source({ "piscofins.tpRetPisCofins": "3", "piscofins.vBCPisCofins": "1457.00",
    vRetCSLL: "67.75", vRetIRRF: "21.86" }),
  valorServico: "1457", valorTotalRetido: "89.61"
};

test("5206 shows PIS and COFINS as not withheld, with no invented XML amounts", () => {
  const parsed = parseNFSeXml(`<NFSe><infNFSe><Id>NFS12345678901234567890123456789012345678901234</Id>
    <nNFSe>5206</nNFSe><valores><vTotalRet>59.77</vTotalRet><vLiq>2331.12</vLiq></valores>
    <DPS><infDPS><valores><vServPrest><vServ>2390.89</vServ></vServPrest><trib><tribFed>
    <piscofins><CST>00</CST><tpRetPisCofins>8</tpRetPisCofins></piscofins>
    <vRetIRRF>35.86</vRetIRRF><vRetCSLL>23.91</vRetCSLL>
    </tribFed></trib></valores></infDPS></DPS></infNFSe></NFSe>`);
  const details = getRetentionDetails(parsed, parsed.valorTotalRetido);
  assert.equal(details.status, "complete");
  assert.deepEqual(details.items, [{ label: "IRRF", amount: "35.86" }, { label: "CSLL", amount: "23.91" }]);
  assert.deepEqual(details.nonWithheldContributions, [{ label: "PIS" }, { label: "COFINS" }]);
  assert.equal(details.socialEstimate, undefined);
});

test("distinguishes missing amounts, zero and own debits without changing retentions", () => {
  for (const flag of ["0", "2", "8"]) {
    const details = getRetentionDetails(source({ "piscofins.tpRetPisCofins": flag,
      "piscofins.vPis": "0.00", "piscofins.vCofins": "19,22" }), "0");
    assert.deepEqual(details.nonWithheldContributions, [
      { label: "PIS", xmlAmount: "0.00" }, { label: "COFINS", xmlAmount: "19.22" }
    ]);
    assert.deepEqual(details.items, []);
  }
});

test("only marks non-withheld contributions supported by the XML flag and explicit retentions", () => {
  for (const flag of ["", "1", "3", "4", "invalid"]) {
    assert.equal(getRetentionDetails(source({ "piscofins.tpRetPisCofins": flag }), "0").nonWithheldContributions, undefined);
  }
  for (const flag of ["5", "6", "7", "9"]) {
    const details = getRetentionDetails(source({ "piscofins.tpRetPisCofins": flag, vRetCSLL: "5" }), "5");
    assert.deepEqual(details.nonWithheldContributions, [{ label: ["5", "9"].includes(flag) ? "COFINS" : "PIS" }]);
  }
  const explicit = getRetentionDetails(source({ "piscofins.tpRetPisCofins": "2", vRetPIS: "1.00" }), "1");
  assert.deepEqual(explicit.nonWithheldContributions, [{ label: "COFINS" }]);
  assert.deepEqual(explicit.items, [{ label: "PIS", amount: "1.00" }]);
});

test("estimates the grouped contributions on a national invoice without double counting", () => {
  const parsed = parseNFSeXml(`<NFSe><infNFSe><Id>NFS12345678901234567890123456789012345678901234</Id>
    <nNFSe>2594</nNFSe><valores><vTotalRet>89.61</vTotalRet><vLiq>1367.39</vLiq></valores>
    <DPS><infDPS><serv><cServ><xDescServ>Honorários contábeis</xDescServ></cServ></serv>
    <valores><vServPrest><vServ>1457.00</vServ></vServPrest><trib><tribFed>
    <vRetCSLL>67.75</vRetCSLL><vRetIRRF>21.86</vRetIRRF>
    <piscofins><tpRetPisCofins>3</tpRetPisCofins><vBCPisCofins>1457.00</vBCPisCofins>
    <vPis>0.00</vPis><vCofins>0.00</vCofins></piscofins>
    </tribFed></trib></valores></infDPS></DPS></infNFSe></NFSe>`);
  assert.deepEqual(getRetentionDetails(parsed, "89.61"), {
    status: "complete", socialSource: "grouped",
    items: [{ label: "IRRF", amount: "21.86" }, { label: "PIS + COFINS + CSLL", amount: "67.75" }],
    socialEstimate: { base: "1457.00", items: [
      { label: "PIS", rate: "0,65", amount: "9.47" },
      { label: "COFINS", rate: "3", amount: "43.71" },
      { label: "CSLL", rate: "1", amount: "14.57" }
    ] }
  });
});

test("prefers a reconciled description and never replaces conflicting details with estimates", () => {
  const text = "Retenção PIS: 9,48 | Retenção COFINS: 43,70 | Retenção CSLL: 14,57";
  const result = getRetentionDetails({ ...socialExample, descricaoServico: text }, "89.61");
  assert.equal(result.socialSource, "description");
  assert.equal(result.items[1].amount, "9.48");
  assert.equal(result.socialEstimate, undefined);
  for (const descricaoServico of [text.replace("9,48", "9,47"), "Retenção PIS: 9,47", text + " | Retenção CSLL: 14,57"]) {
    assert.equal(getRetentionDetails({ ...socialExample, descricaoServico }, "89.61").socialEstimate, undefined);
  }
});

test("requires a matching base, group, XML total and displayed total before estimating", () => {
  for (const total of [undefined, "89.60", "89.62"]) {
    assert.equal(getRetentionDetails(socialExample, total).socialEstimate, undefined);
    assert.equal(getRetentionDetails({ ...socialExample, valorTotalRetido: total }, "89.61").socialEstimate, undefined);
  }
  for (const valorServico of [undefined, "0", "1457.001", "1456.99"]) {
    assert.equal(getRetentionDetails({ ...socialExample, valorServico }, "89.61").socialEstimate, undefined);
  }
  for (const [key, value] of [["vRetPIS", "9.47"], ["vRetCOFINS", "43.71"], ["piscofins.tpRetPisCofins", "4"]]) {
    const extras = { ...socialExample.extras, [prefix + key]: value };
    assert.equal(getRetentionDetails({ ...socialExample, extras }, "89.61").socialEstimate, undefined);
  }
  const extras = { ...socialExample.extras, [prefix + "vRetCSLL"]: "67.74" };
  const result = getRetentionDetails({ ...socialExample, extras, valorTotalRetido: "89.60" }, "89.60");
  assert.equal(result.status, "complete");
  assert.equal(result.socialEstimate, undefined);
  assert.equal(result.items[1].amount, "67.74");
});
