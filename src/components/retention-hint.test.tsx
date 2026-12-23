import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getRetentionDetails } from "../lib/retention-details.ts";
import { RetentionHint } from "./retention-hint.tsx";

const prefix = "NFSe.infNFSe.DPS.infDPS.valores.trib.tribFed.";
const warning = "O detalhamento das retenções não está disponível para esta nota.";

for (const { flag, total, irrf, showWarning } of [
  { flag: "2", total: "32.49", showWarning: true },
  { flag: "2", total: "32.49", irrf: "32.49", showWarning: false },
  { flag: "2", total: "0.00", showWarning: false },
  { flag: "0", total: "0", showWarning: false },
  { flag: "2", total: undefined, showWarning: true },
  { flag: "0", total: null, showWarning: true },
  { flag: "2", total: "", showWarning: true }
]) {
  test(`non-withheld PIS and COFINS: flag ${flag}, total ${total}, IRRF ${irrf}, warning ${showWarning}`, () => {
    const extras: Record<string, string> = {
      [prefix + "piscofins.tpRetPisCofins"]: flag,
      [prefix + "piscofins.vPis"]: "5.79",
      [prefix + "piscofins.vCofins"]: "26.70"
    };
    if (irrf) extras[prefix + "vRetIRRF"] = irrf;
    const details = getRetentionDetails({ documentDetail: { layout: "NACIONAL" }, extras }, total);
    const html = renderToStaticMarkup(<RetentionHint details={details} />);
    assert.match(html, /PIS \(não retido\)/);
    assert.match(html, /COFINS \(não retido\)/);
    assert.equal(html.match(/R\$\s0,00/g)?.length, 2);
    assert.equal(html.includes(warning), showWarning);
  });
}
