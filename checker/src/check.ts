import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import type { Evidence } from "./evidence";
import { runRules } from "./rules";

const dir = path.resolve(process.argv[2] ?? "evidence");
const cfg = loadConfig();

const evidences = readdirSync(dir)
  .filter((f) => f.endsWith(".json") && f !== "index.json")
  .map((f) => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Evidence)
  .sort((a, b) => a.description.localeCompare(b.description));

for (const ev of evidences) {
  const r = runRules(ev, cfg);
  console.log(`\n${ev.description}`);
  console.log(`  id ${ev.proposalId.slice(0, 12)}...  coverage=${r.coverage}`);
  for (const w of r.warnings) console.log(`  [${w.severity.toUpperCase()}] ${w.ruleId}: ${w.message}  -> ${w.evidence.join(", ")}`);
  for (const n of r.coverageNotes) console.log(`  note: ${n}`);
  console.log(`  => ${r.conclusion}`);
}
