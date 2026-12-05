import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isChainUp, makeClient } from "./chain";
import { loadConfig } from "./config";
import { analyzeProposal } from "./evidence";
import { attachLabels, fetchFromEvents, fetchFromFile } from "./retrieve";

const USAGE = `usage:
  analyze <proposalId> [--source events|file] [--no-simulate] [--out <dir>]
  analyze --all        [--source events|file] [--no-simulate] [--out <dir>]
env: RPC_URL (default http://127.0.0.1:8545)`;

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "analyze") argv.shift();
  const flag = (n: string) => argv.includes(n);
  const opt = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const all = flag("--all");
  const id = argv.find((a, i) => /^\d+$/.test(a) && argv[i - 1] !== "--out");
  if (!all && !id) return console.error(USAGE), process.exit(1);

  const cfg = loadConfig();
  const client = makeClient(cfg);
  const up = await isChainUp(client);
  const source = opt("--source") ?? (up ? "events" : "file");
  const outDir = path.resolve(opt("--out") ?? "evidence");

  let proposals = source === "events" ? attachLabels(cfg, await fetchFromEvents(cfg, client)) : fetchFromFile(cfg);
  if (!all) proposals = proposals.filter((p) => p.proposalId === id);
  if (!proposals.length) return console.error(`no proposal found${id ? ` with id ${id}` : ""} (source: ${source})`), process.exit(1);

  mkdirSync(outDir, { recursive: true });
  const index: unknown[] = [];
  // Sequential on purpose: every simulation snapshots and reverts the same chain.
  for (const p of proposals) {
    const ev = await analyzeProposal(cfg, up ? client : null, p, { simulate: !flag("--no-simulate") });
    writeFileSync(path.join(outDir, `${p.proposalId}.json`), JSON.stringify(ev, null, 2) + "\n");
    index.push({ proposalId: p.proposalId, status: ev.simulation.status, unsupported: ev.unsupported.length, errors: ev.errors.length });
    console.log(`${p.label ?? "(no label)"}\t${p.proposalId}\tsimulation=${ev.simulation.status}\tunsupported=${ev.unsupported.length}\terrors=${ev.errors.length}`);
  }
  if (all) writeFileSync(path.join(outDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
  console.log(`wrote ${proposals.length} file(s) to ${outDir} (source: ${source})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
