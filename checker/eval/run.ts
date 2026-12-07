import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config";
import type { Evidence } from "../src/evidence";
import { runRules } from "../src/rules";
import { runMutations } from "../src/verify/mutations";
import { buildReferenceReport } from "../src/verify/reference";
import { verifyReport } from "../src/verify/verify";

const RULE_IDS = ["LARGE_TREASURY_TRANSFER", "EXCESSIVE_APPROVAL", "PERMISSION_ESCALATION", "AMOUNT_MISMATCH", "UNKNOWN_ACTION", "VOTING_POWER_CHANGE"];
const RECALL_TARGET = 90, PRECISION_TARGET = 80; // project targets, not benchmarks

interface Expected { label: string; simulation: string; coverage: string; rules: string[]; actions: string[]; unsupported: number }

const cfg = loadConfig();
const evDir = path.resolve(process.argv[2] ?? "evidence");
const key = JSON.parse(readFileSync(path.resolve("eval/expected.json"), "utf8")) as Record<string, Expected>;

const loaded = readdirSync(evDir)
  .filter((f) => f.endsWith(".json") && f !== "index.json")
  .map((f) => {
    const text = readFileSync(path.join(evDir, f), "utf8");
    return { text, ev: JSON.parse(text) as Evidence };
  });
const byDesc = new Map<string, (typeof loaded)[number]>();
const issues: string[] = [];
for (const l of loaded) {
  if (byDesc.has(l.ev.description)) issues.push(`duplicate description (cannot match answer key): ${l.ev.description}`);
  byDesc.set(l.ev.description, l);
}
for (const l of loaded) if (!key[l.ev.description]) issues.push(`evidence has no answer-key entry: "${l.ev.description}"`);

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");
const counts = Object.fromEntries(RULE_IDS.map((r) => [r, { TP: 0, FP: 0, FN: 0, TN: 0 }]));
const outOfCoverage: Record<string, unknown>[] = [];
let n = 0, simOk = 0, covOk = 0, decodeOk = 0, rulesEvaluated = 0;

for (const [desc, exp] of Object.entries(key)) {
  const hit = byDesc.get(desc);
  if (!hit) { issues.push(`answer key entry has no evidence file: ${exp.label} ("${desc}")`); continue; }
  const { ev } = hit;
  n++;
  const rep = runRules(ev, cfg);
  const actual = new Set(rep.warnings.map((w) => w.ruleId));

  if (ev.simulation.status === exp.simulation) simOk++; else issues.push(`${exp.label}: simulation expected ${exp.simulation}, got ${ev.simulation.status}`);
  if (rep.coverage === exp.coverage) covOk++; else issues.push(`${exp.label}: coverage expected ${exp.coverage}, got ${rep.coverage}`);
  const gotActions = ev.decodedActions.map((a: any) => (a.supported ? a.function : "UNSUPPORTED"));
  if (JSON.stringify(gotActions) === JSON.stringify(exp.actions) && new Set(ev.unsupported.map((u: any) => u.index)).size === exp.unsupported) decodeOk++;
  else issues.push(`${exp.label}: decoding expected [${exp.actions}] / ${exp.unsupported} unsupported, got [${gotActions}] / ${new Set(ev.unsupported.map((u: any) => u.index)).size}`);

  // Cases whose simulation did not succeed are reported separately and kept out of rule precision/recall.
  if (exp.simulation !== "success") {
    outOfCoverage.push({ proposal: exp.label, expectedCoverage: exp.coverage, actualCoverage: rep.coverage, expectedSim: exp.simulation, actualSim: ev.simulation.status, conclusion: rep.conclusion });
    continue;
  }
  rulesEvaluated++;
  const want = new Set(exp.rules);
  for (const r of RULE_IDS) {
    const c = counts[r];
    if (want.has(r) && actual.has(r)) c.TP++;
    else if (!want.has(r) && actual.has(r)) { c.FP++; issues.push(`${exp.label}: FALSE POSITIVE ${r}`); }
    else if (want.has(r) && !actual.has(r)) { c.FN++; issues.push(`${exp.label}: FALSE NEGATIVE ${r}`); }
    else c.TN++;
  }
}

console.log(`\n=== Security rules (${rulesEvaluated} proposals with a successful simulation) ===`);
const table: Record<string, Record<string, string | number>> = {};
const tot = { TP: 0, FP: 0, FN: 0, TN: 0 };
for (const r of RULE_IDS) {
  const c = counts[r];
  (Object.keys(tot) as (keyof typeof tot)[]).forEach((k) => (tot[k] += c[k]));
  table[r] = {
    TP: c.TP, FP: c.FP, FN: c.FN, TN: c.TN,
    precision: `${pct(c.TP, c.TP + c.FP)} (${c.TP}/${c.TP + c.FP})`,
    recall: `${pct(c.TP, c.TP + c.FN)} (${c.TP}/${c.TP + c.FN})`,
    "FN rate": `${pct(c.FN, c.TP + c.FN)} (${c.FN}/${c.TP + c.FN})`,
  };
}
table["ALL RULES"] = {
  TP: tot.TP, FP: tot.FP, FN: tot.FN, TN: tot.TN,
  precision: `${pct(tot.TP, tot.TP + tot.FP)} (${tot.TP}/${tot.TP + tot.FP})`,
  recall: `${pct(tot.TP, tot.TP + tot.FN)} (${tot.TP}/${tot.TP + tot.FN})`,
  "FN rate": `${pct(tot.FN, tot.TP + tot.FN)} (${tot.FN}/${tot.TP + tot.FN})`,
};
console.table(table);
const rec = tot.TP + tot.FN ? (100 * tot.TP) / (tot.TP + tot.FN) : NaN;
const prec = tot.TP + tot.FP ? (100 * tot.TP) / (tot.TP + tot.FP) : NaN;
console.log(`overall recall target >=${RECALL_TARGET}%: ${Number.isNaN(rec) ? "n/a" : rec >= RECALL_TARGET ? "MET" : "BELOW"}   precision target >=${PRECISION_TARGET}%: ${Number.isNaN(prec) ? "n/a" : prec >= PRECISION_TARGET ? "MET" : "BELOW"}`);

console.log(`\n=== Decoding, simulation and coverage vs answer key (${n} proposals) ===`);
console.log(`decoding correct:    ${decodeOk}/${n} (${pct(decodeOk, n)})`);
console.log(`simulation correct:  ${simOk}/${n} (${pct(simOk, n)})`);
console.log(`coverage correct:    ${covOk}/${n} (${pct(covOk, n)})`);

console.log(`\n=== Out-of-coverage cases (reported separately, never "safe"): ${outOfCoverage.length} ===`);
if (outOfCoverage.length) console.table(outOfCoverage);

console.log("\n=== Report verifier ===");
let applied = 0, rejected = 0, cleanPass = 0;
const perMutation: Record<string, { applied: number; rejected: number }> = {};
for (const { ev, text } of loaded) {
  const good = buildReferenceReport(ev, text, cfg);
  if (verifyReport(good, text, cfg).passed) cleanPass++;
  for (const o of runMutations(good, text, ev, cfg)) {
    if (!o.applicable) continue;
    applied++; if (o.rejected) rejected++;
    perMutation[o.name] ??= { applied: 0, rejected: 0 };
    perMutation[o.name].applied++; if (o.rejected) perMutation[o.name].rejected++;
  }
}
console.log(`correct reports verified: ${cleanPass}/${loaded.length}`);
console.log(`corrupted reports rejected: ${rejected}/${applied} (${pct(rejected, applied)})`);
console.table(Object.fromEntries(Object.entries(perMutation).map(([k, v]) => [k, { rejected: `${v.rejected}/${v.applied}`, rate: pct(v.rejected, v.applied) }])));

console.log(`\n=== Discrepancies (${issues.length}) ===`);
for (const i of issues) console.log(" - " + i);
if (!issues.length) console.log(" none");
