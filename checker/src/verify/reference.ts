import type { Config } from "../config";
import type { Evidence } from "../evidence";
import { runRules } from "../rules";
import { big } from "../rules/util";
import { hashEvidence } from "./verify";
import type { Claim, Report } from "./types";

const abs = (v: bigint) => (v < 0n ? -v : v);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

// What a perfect report for this evidence looks like (used as the "correct report" in tests and mutation runs).
export function buildReferenceReport(ev: Evidence, evidenceText: string, cfg: Config): Report {
  const sim: any = ev.simulation;
  const claims: Claim[] = [];
  const base = { token: null, amount: null, from: null, to: null, role: null };

  const bcs = list(sim.balanceChanges);
  const senders = bcs.filter((b) => big(b.delta) < 0n);
  for (const b of senders) {
    const d = big(b.delta);
    const recv = bcs.find((x) => big(x.delta) === -d && x.token === b.token);
    claims.push({ ...base, type: "transfer", token: b.token, amount: abs(d).toString(), from: b.account, to: recv?.account ?? null });
  }
  // Recipients not yet covered, e.g. one sender paying several people.
  for (const b of bcs) {
    const d = big(b.delta);
    if (d <= 0n) continue;
    if (claims.some((c) => c.type === "transfer" && c.token === b.token && c.to === b.account && c.amount === d.toString())) continue;
    const sameToken = senders.filter((s) => s.token === b.token);
    claims.push({ ...base, type: "transfer", token: b.token, amount: d.toString(), from: sameToken.length === 1 ? sameToken[0].account : null, to: b.account });
  }
  for (const x of list(sim.allowanceChanges)) {
    if (big(x.after) > big(x.before)) claims.push({ ...base, type: "approval", token: x.token, amount: String(x.after), from: x.owner, to: x.spender });
  }
  for (const rc of list(sim.roleChanges)) {
    claims.push({ ...base, type: rc.change === "granted" ? "role_grant" : "other", role: rc.role, from: sim.executor ?? null, to: rc.account });
  }
  for (const a of list(ev.decodedActions)) {
    if (a.function === "delegate" && a.args?.delegatee?.raw) claims.push({ ...base, type: "delegate", from: sim.executor ?? null, to: a.args.delegatee.raw });
  }
  for (const e of list(sim.events)) {
    if (e.event === "FeeUpdated") claims.push({ ...base, type: "fee_change", amount: String(e.args?.newFee) });
  }

  const r = runRules(ev, cfg);
  return {
    proposalId: ev.proposalId,
    evidenceHash: hashEvidence(evidenceText),
    simulationStatus: sim.status,
    claims,
    warningsMentioned: [...new Set(r.warnings.map((w) => w.ruleId))],
    unsupportedDisclosed: ev.unsupported.length > 0,
    summary: `${claims.length} effect(s) described. ${r.conclusion}`,
  };
}
