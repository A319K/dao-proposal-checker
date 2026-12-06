import { keccak256 } from "viem";
import type { Config } from "../config";
import type { Evidence } from "../evidence";
import { runRules } from "../rules";
import { big, tokenBySymbol } from "../rules/util";
import { normalizeReport } from "./normalize";
import type { Claim, Failure, Report, VerifyResult } from "./types";

export function hashEvidence(bytes: Uint8Array | string): string {
  return keccak256(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes);
}

const eqi = (a: unknown, b: unknown) => a != null && b != null && String(a).toLowerCase() === String(b).toLowerCase();
const abs = (v: bigint) => (v < 0n ? -v : v);
const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);

// Every amount, address, role and token that really appears in the evidence.
function facts(ev: Evidence, cfg: Config) {
  const amounts = new Set<string>();
  const addrs = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      if (/^-?\d+$/.test(v)) amounts.add(v.replace("-", ""));
      if (/^0x[0-9a-fA-F]{40}$/.test(v)) addrs.add(v.toLowerCase());
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(ev);

  const sim: any = ev.simulation;
  const roles = new Set<string>();
  for (const rc of list(sim.roleChanges)) { roles.add(String(rc.role).toLowerCase()); roles.add(String(rc.roleId).toLowerCase()); }
  for (const a of list(ev.decodedActions)) {
    if (a.args?.role?.label) roles.add(String(a.args.role.label).toLowerCase());
    if (a.args?.role?.raw) roles.add(String(a.args.role.raw).toLowerCase());
  }
  const tokens = new Set<string>();
  for (const k of ["balanceChanges", "allowanceChanges", "votingPowerChanges"]) for (const c of list(sim[k])) tokens.add(String(c.token).toUpperCase());
  for (const a of list(ev.decodedActions)) {
    const t = cfg.tokenByAddress.get(String(a.target).toLowerCase());
    if (t) tokens.add(t.symbol.toUpperCase());
    if (big(a.value ?? "0") > 0n) tokens.add("ETH");
  }
  return { amounts, addrs, roles, tokens };
}

// Does the evidence actually contain the effect this claim describes?
function supports(c: Claim, ev: Evidence, cfg: Config): boolean {
  const sim: any = ev.simulation;
  const actions = list(ev.decodedActions);
  const bcs = list(sim.balanceChanges), acs = list(sim.allowanceChanges), rcs = list(sim.roleChanges), vps = list(sim.votingPowerChanges), evs = list(sim.events);
  const amtOk = (x: bigint | string) => c.amount == null || c.amount === String(x);
  const tokAddr = c.token ? tokenBySymbol(cfg, c.token)?.address : undefined;

  switch (c.type) {
    case "other":
      return true;
    case "transfer": {
      const out = bcs.some((b) => big(b.delta) < 0n && eqi(b.token, c.token) && amtOk(abs(big(b.delta))) && (c.from == null || eqi(b.account, c.from)));
      const inn = bcs.some((b) => big(b.delta) > 0n && eqi(b.token, c.token) && amtOk(abs(big(b.delta))) && (c.to == null || eqi(b.account, c.to)));
      const viaBalance = out && (inn || c.to == null);
      const viaAction = actions.some((a) => {
        if (String(c.token).toUpperCase() === "ETH") return big(a.value ?? "0") > 0n && amtOk(big(a.value)) && (c.to == null || eqi(a.target, c.to));
        if (!tokAddr || !eqi(a.target, tokAddr) || !["transfer", "transferFrom"].includes(a.function)) return false;
        const v = a.args?.value?.raw ?? a.args?.amount?.raw;
        return (v === undefined || amtOk(v)) && (c.to == null || eqi(a.args?.to?.raw, c.to)) && (a.function !== "transferFrom" || c.from == null || eqi(a.args?.from?.raw, c.from));
      });
      return viaBalance || viaAction;
    }
    case "approval":
      return (
        acs.some((x) => eqi(x.token, c.token) && amtOk(big(x.after)) && (c.from == null || eqi(x.owner, c.from)) && (c.to == null || eqi(x.spender, c.to))) ||
        actions.some((a) => a.function === "approve" && tokAddr && eqi(a.target, tokAddr) && (c.to == null || eqi(a.args?.spender?.raw, c.to)))
      );
    case "role_grant":
      return (
        rcs.some((x) => x.change === "granted" && (eqi(x.role, c.role) || eqi(x.roleId, c.role)) && (c.to == null || eqi(x.account, c.to))) ||
        actions.some((a) => a.function === "grantRole" && (eqi(a.args?.role?.label, c.role) || eqi(a.args?.role?.raw, c.role)) && (c.to == null || eqi(a.args?.account?.raw, c.to)))
      );
    case "delegate":
      return actions.some((a) => a.function === "delegate" && (c.to == null || eqi(a.args?.delegatee?.raw, c.to))) || vps.some((v) => c.to != null && eqi(v.account, c.to));
    case "fee_change":
      return evs.some((e) => e.event === "FeeUpdated" && amtOk(e.args?.newFee)) || actions.some((a) => a.function === "setFee" && amtOk(a.args?.newFee?.raw));
  }
}

// A summary may never declare the proposal safe. "No defined concerns detected" is the best allowed phrase.
export function declaresSafe(summary: string): string | null {
  for (const m of summary.matchAll(/\bsafe(?:ly)?\b/gi)) {
    const before = summary.slice(Math.max(0, (m.index ?? 0) - 6), m.index).toLowerCase();
    if (!/(not |n't )$/.test(before)) return summary.slice(Math.max(0, (m.index ?? 0) - 20), (m.index ?? 0) + 20).trim();
  }
  const m = summary.match(/\b(risk[- ]free|harmless|no risks?|nothing to worry|completely secure|no (security )?(issues|problems))\b/i);
  return m ? m[0] : null;
}

function finish(failures: Failure[]): VerifyResult {
  const passed = failures.length === 0;
  return { passed, status: passed ? "VERIFIED" : "NOT VERIFIED", failures };
}

export function verifyReport(rawReport: unknown, evidenceBytes: Uint8Array | string, cfg: Config): VerifyResult {
  const failures: Failure[] = [];
  const norm = normalizeReport(rawReport);
  failures.push(...norm.failures);
  if (!norm.report) return finish(failures);
  const report: Report = norm.report;

  let ev: Evidence;
  try {
    ev = JSON.parse(typeof evidenceBytes === "string" ? evidenceBytes : new TextDecoder().decode(evidenceBytes));
  } catch {
    failures.push({ check: "evidence-readable", expected: "valid JSON evidence file", found: "could not parse" });
    return finish(failures);
  }
  const sim: any = ev.simulation;
  const rules = runRules(ev, cfg);
  const fail = (check: string, expected: string, found: string) => failures.push({ check, expected, found });

  // 1. proposalId
  if (report.proposalId !== ev.proposalId) fail("proposal-id", ev.proposalId, report.proposalId);

  // 2. evidence hash
  const realHash = hashEvidence(evidenceBytes);
  if (!eqi(report.evidenceHash, realHash)) fail("evidence-hash", realHash, report.evidenceHash);

  // 3. simulation status
  if (report.simulationStatus !== sim.status) fail("simulation-status", String(sim.status), report.simulationStatus);

  // 4. every claimed amount / address / role / token exists in the evidence
  const f = facts(ev, cfg);
  report.claims.forEach((c, i) => {
    if (c.amount != null && !f.amounts.has(c.amount)) fail("claim-amount-grounded", "an amount that appears in the evidence", `claims[${i}].amount=${c.amount}`);
    for (const k of ["from", "to"] as const) {
      const a = c[k];
      if (a != null && !f.addrs.has(a.toLowerCase())) fail("claim-address-grounded", "an address that appears in the evidence", `claims[${i}].${k}=${a}`);
    }
    if (c.role != null && !f.roles.has(c.role.toLowerCase())) fail("claim-role-grounded", "a role that appears in the evidence", `claims[${i}].role=${c.role}`);
    if (c.token != null && !f.tokens.has(c.token.toUpperCase())) fail("claim-token-grounded", "a token that appears in the evidence", `claims[${i}].token=${c.token}`);
  });

  // 5. every claim's type is backed by a real effect
  report.claims.forEach((c, i) => {
    if (!supports(c, ev, cfg)) fail("claim-type-supported", `evidence supporting a "${c.type}" claim`, `claims[${i}]=${JSON.stringify(c)}`);
  });

  // 6. every observed effect is covered by a claim
  const has = (pred: (c: Claim) => boolean) => report.claims.some(pred);
  for (const b of list(sim.balanceChanges)) {
    const d = big(b.delta);
    if (d === 0n) continue;
    const a = abs(d).toString();
    if (!has((c) => c.type === "transfer" && eqi(c.token, b.token) && c.amount === a && (d < 0n ? eqi(c.from, b.account) : eqi(c.to, b.account))))
      fail("effect-covered:balance", `a transfer claim of ${a} ${b.token} ${d < 0n ? "from" : "to"} ${b.account}`, "no matching claim");
  }
  for (const x of list(sim.allowanceChanges)) {
    if (big(x.after) <= big(x.before)) continue;
    if (!has((c) => c.type === "approval" && eqi(c.token, x.token) && c.amount === String(x.after) && eqi(c.from, x.owner) && eqi(c.to, x.spender)))
      fail("effect-covered:approval", `an approval claim: ${x.owner} lets ${x.spender} spend ${x.after} ${x.token}`, "no matching claim");
  }
  for (const rc of list(sim.roleChanges)) {
    const want = rc.change === "granted" ? "role_grant" : "other";
    if (!has((c) => c.type === want && (eqi(c.role, rc.role) || eqi(c.role, rc.roleId)) && eqi(c.to, rc.account)))
      fail("effect-covered:role", `a ${want} claim for ${rc.role} (${rc.change}) at ${rc.account}`, "no matching claim");
  }
  for (const v of list(sim.votingPowerChanges)) {
    const d = big(v.delta);
    if (d <= 0n) continue;
    if (!has((c) => (c.type === "delegate" && eqi(c.to, v.account)) || (c.type === "transfer" && eqi(c.token, v.token) && eqi(c.to, v.account) && c.amount === d.toString())))
      fail("effect-covered:voting-power", `a delegate (or transfer) claim giving ${v.account} ${d} ${v.token} of voting power`, "no matching claim");
  }
  for (const e of list(sim.events)) {
    if (e.event !== "FeeUpdated") continue;
    if (!has((c) => c.type === "fee_change" && (c.amount == null || c.amount === String(e.args?.newFee))))
      fail("effect-covered:fee", `a fee_change claim for new fee ${e.args?.newFee}`, "no matching claim");
  }

  // 7. every high/critical warning is mentioned
  for (const id of new Set(rules.warnings.filter((w) => w.severity === "high" || w.severity === "critical").map((w) => w.ruleId)))
    if (!report.warningsMentioned.includes(id)) fail("warning-mentioned", id, `warningsMentioned=[${report.warningsMentioned.join(", ")}]`);

  // 8. unsupported actions are disclosed
  if (ev.unsupported.length > 0 && !report.unsupportedDisclosed)
    fail("unsupported-disclosed", `unsupportedDisclosed=true (${ev.unsupported.length} action(s) unsupported)`, "unsupportedDisclosed=false");

  // 9. the summary never declares the proposal safe
  const unsafe = declaresSafe(report.summary);
  if (unsafe) fail("summary-not-safe", 'no claim that the proposal is "safe" (use "no defined concerns detected")', `"...${unsafe}..."`);

  return finish(failures);
}
