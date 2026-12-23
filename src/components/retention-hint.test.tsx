import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getRetentionDetails } from "../lib/retention-details.ts";
import { RetentionHint } from "./retention-hint.tsx";

const prefix = "NFSe.infNFSe.DPS.infDPS.valores.trib.tribFed.";
const warning = "O detalhamento das retenções não está disponível para esta nota.";

for (const reconciled of [false, true]) {
  test(`shows non-withheld PIS and COFINS ${reconciled ? "without a warning for matching IRRF" : "alongside the unavailable breakdown warning"}`, () => {
    const extras: Record<string, string> = {
      [prefix + "piscofins.tpRetPisCofins"]: "2",
      [prefix + "piscofins.vPis"]: "5.79",
      [prefix + "piscofins.vCofins"]: "26.70"
    };
    if (reconciled) extras[prefix + "vRetIRRF"] = "32.49";
    const details = getRetentionDetails({ documentDetail: { layout: "NACIONAL" }, extras }, "32.49");
    const html = renderToStaticMarkup(<RetentionHint details={details} />);
    assert.match(html, /PIS \(não retido\)/);
    assert.match(html, /COFINS \(não retido\)/);
    assert.equal(html.match(/R\$\s0,00/g)?.length, 2);
    assert.equal(html.includes(warning), !reconciled);
  });
}
