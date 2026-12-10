import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ActionRegistry } from "../runtime/actions.js";
import { AgentNetwork, validateNetwork } from "../runtime/kernel.js";
import { buildToolTable, runAgent } from "../runtime/runner.js";
import { TraceBus } from "../runtime/trace.js";
import { NhtsaAuditor } from "../lib/nhtsa-auditor.js";
import { mockNhtsaFetch } from "./mock_nhtsa.mjs";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

const NETWORK_NAME = "carproof_audit_node";
const BASE = "http://localhost:8081";
const CALL_BUDGET = 16000;

globalThis.document = StubDocument.fromHtml(
  await readFile(new URL("../index.html", import.meta.url), "utf8"),
  `${BASE}/`
);
globalThis.Option = StubOption;

const { registerActions } = await import("../site-actions.js");
const { registerActions: registerBridgeActions } = await import("../bridge/bridge-actions.js");
const { AssistantMount } = await import("../site.js");

function scope() {
  return { base: BASE, network: NETWORK_NAME };
}

async function loadNetwork() {
  const config = JSON.parse(await readFile(new URL(`../${NETWORK_NAME}.network.json`, import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  return { config, manifest, network: new AgentNetwork(config, NETWORK_NAME) };
}

test("audit-node network is valid, grounded, and matches manifest", async () => {
  const { config, manifest, network } = await loadNetwork();
  const validation = validateNetwork(network);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(manifest.networks[0].sample_queries, config.metadata.sample_queries);
  assert.equal(network.findFrontMan(), "vin_audit_specialist");
  assert.deepEqual(manifest.actions.agentTools, ["audit_vin_live", "batch_audit_vins"]);
});

test("audit-node local actions fit within CALL_BUDGET and bridge shares reads with '*'", async () => {
  const loaded = await loadNetwork();
  const localReg = new ActionRegistry();
  await registerActions({ register: localReg.register.bind(localReg, scope()) });
  const spec = loaded.network.getAgentSpec("vin_audit_specialist");
  const table = await buildToolTable(
    {
      network: loaded.network,
      manifest: loaded.manifest,
      actions: localReg,
      baseOrigin: BASE,
      displayOrigin: new URL(BASE).host,
      trace: new TraceBus(),
      isTop: true,
      frontMan: "vin_audit_specialist",
      history: [],
      llm: new ScriptedModel([]),
    },
    spec,
    [],
    null
  );
  const totalChars = spec.instructions.length + JSON.stringify(Array.from(table.toolByName.values())).length;
  assert.ok(totalChars <= CALL_BUDGET, `Budget exceeded: ${totalChars}`);

  const bridgeReg = new ActionRegistry();
  await registerBridgeActions({ register: bridgeReg.register.bind(bridgeReg, scope()) });
  const bridgeCatalog = bridgeReg.catalog(scope());
  assert.equal(bridgeCatalog.length, 2);
  for (const item of bridgeCatalog) {
    assert.equal(item.effect, "read");
    assert.equal(item.availability, "bridge");
    assert.deepEqual(bridgeReg.entries.get(item.ref).callerOrigins, ["*"]);
  }
});

test("batchAuditVins enforces <= 5 items and catches mismatch deterministically", async () => {
  const tooMany = await NhtsaAuditor.batchAuditVins(
    Array.from({ length: 6 }, () => ({ vin: "2HKRW1H50JH000001" }))
  );
  assert.equal(tooMany.ok, false);

  const batch = await NhtsaAuditor.batchAuditVins(
    [{ vin: "2HKRW1H50JH000001", claimed: { drivetrain: "AWD", trim: "Touring" } }],
    { fetchImpl: mockNhtsaFetch }
  );
  assert.equal(batch.ok, true);
  assert.equal(batch.audits[0].claimDiff.verdict, "CLAIM_MISMATCH");
  assert.equal(batch.audits[0].safetyRatings.overallRating, "5");
  assert.equal(batch.audits[0].fuelEconomy.epaModel, "CR-V FWD");
  assert.equal(batch.audits[0].fuelEconomy.combinedMpg, 30);
  assert.equal(batch.audits[0].fuelEconomy.annualFuelCostUsd, 1650);
  assert.equal(batch.audits[0].recallSummary.totalRecalls, 1);
  assert.match(batch.scope, /whole model year/);
});

test("vin_audit_specialist calls website_audit_vin_live via ScriptedModel", async () => {
  const loaded = await loadNetwork();
  const reg = new ActionRegistry();
  await registerActions({ register: reg.register.bind(reg, scope()) });
  const res = await runAgent(
    {
      network: loaded.network,
      manifest: loaded.manifest,
      actions: reg,
      baseOrigin: BASE,
      displayOrigin: new URL(BASE).host,
      trace: new TraceBus(),
      isTop: true,
      frontMan: "vin_audit_specialist",
      history: [],
      llm: new ScriptedModel([
        { tool: "website_audit_vin_live", arguments: { vin: "INVALID" } },
        { text: "Invalid VIN: must be 17 characters." },
      ]),
    },
    "vin_audit_specialist",
    "Audit VIN INVALID"
  );
  assert.match(res.text, /17 characters/);
  assert.ok(AssistantMount.GREETING.length > 20);
});

