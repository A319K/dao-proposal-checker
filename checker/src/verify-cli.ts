import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config";
import type { Evidence } from "./evidence";
import { buildReferenceReport } from "./verify/reference";
import { runMutations } from "./verify/mutations";
import { verifyReport } from "./verify/verify";

const cfg = loadConfig();
const args = process.argv.slice(2);

if (args[0] === "--self-test") {
  const dir = path.resolve(args[1] ?? "evidence");
  let applied = 0, rejected = 0, cleanPass = 0, files = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json") && x !== "index.json")) {
    const text = readFileSync(path.join(dir, f), "utf8");
    const ev = JSON.parse(text) as Evidence;
    const good = buildReferenceReport(ev, text, cfg);
    const clean = verifyReport(good, text, cfg);
    files++; if (clean.passed) cleanPass++;
    console.log(`\n${ev.description}\n  correct report: ${clean.status}${clean.passed ? "" : "  " + JSON.stringify(clean.failures)}`);
    for (const o of runMutations(good, text, ev, cfg)) {
      if (!o.applicable) continue;
      applied++; if (o.rejected) rejected++;
      console.log(`  ${o.rejected ? "rejected " : "SURVIVED "} ${o.name}`);
    }
  }
  console.log(`\ncorrect reports verified: ${cleanPass}/${files}`);
  console.log(`mutations rejected: ${rejected}/${applied}${applied ? ` (${((100 * rejected) / applied).toFixed(1)}%)` : ""}`);
  process.exit(cleanPass === files && rejected === applied ? 0 : 1);
}

const [evPath, repPath] = args;
if (!evPath || !repPath) {
  console.error("usage:\n  npm run verify -- <evidence.json> <report.json>\n  npm run verify -- --self-test [evidenceDir]");
  process.exit(2);
}
const result = verifyReport(JSON.parse(readFileSync(repPath, "utf8")), readFileSync(evPath), cfg);
console.log(result.status);
for (const f of result.failures) console.log(`  FAIL ${f.check}\n    expected: ${f.expected}\n    found:    ${f.found}`);
process.exit(result.passed ? 0 : 1);
