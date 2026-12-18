import test from "node:test";
import assert from "node:assert/strict";
import { getRetentionDetails } from "./retention-details.ts";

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
