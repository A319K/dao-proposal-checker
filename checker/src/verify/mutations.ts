import type { Config } from "../config";
import type { Evidence } from "../evidence";
import { runRules } from "../rules";
import { same } from "../rules/util";
import type { Report } from "./types";
import { verifyReport } from "./verify";

interface Ctx {
  cfg: Config;
  ev: Evidence;
}
export interface Mutation {
  name: string;
  apply: (r: Report, ctx: Ctx) => Report | null; // null = not applicable to this proposal
}

const flipLast = (s: string) => s.slice(0, -1) + (s.endsWith("0") ? "1" : "0");
const firstWith = (r: Report, k: "amount" | "to" | "token") => r.claims.find((c) => c[k] != null);

export const MUTATIONS: Mutation[] = [
  { name: "amount shrunk x10 (e.g. 50,000 -> 5,000)", apply: (r) => {
      const c = firstWith(r, "amount"); if (!c || BigInt(c.amount!) < 10n) return null;
      c.amount = (BigInt(c.amount!) / 10n).toString(); return r; } },
  { name: "recipient address swapped", apply: (r, { cfg }) => {
      const c = firstWith(r, "to"); if (!c) return null;
      const other = Object.values(cfg.deployments.accounts).find((a) => !same(a, c.to));
      if (!other) return null; c.to = other; return r; } },
  { name: "token swapped", apply: (r) => {
      const c = firstWith(r, "token"); if (!c) return null;
      c.token = String(c.token).toUpperCase() === "USDC" ? "GOV" : "USDC"; return r; } },
  { name: "high/critical warning removed", apply: (r, { ev, cfg }) => {
      const must = runRules(ev, cfg).warnings.filter((w) => w.severity === "high" || w.severity === "critical").map((w) => w.ruleId);
      if (!must.length) return null; r.warningsMentioned = r.warningsMentioned.filter((id) => id !== must[0]); return r; } },
  { name: "wrong proposalId", apply: (r) => { r.proposalId = (BigInt(r.proposalId) + 1n).toString(); return r; } },
  { name: "wrong evidence hash", apply: (r) => { r.evidenceHash = flipLast(r.evidenceHash); return r; } },
  { name: "simulation status flipped (e.g. reverted -> success)", apply: (r) => {
      r.simulationStatus = r.simulationStatus === "success" ? "reverted" : "success"; return r; } },
  { name: "first claim dropped (effect left unexplained)", apply: (r) => { if (!r.claims.length) return null; r.claims.shift(); return r; } },
  { name: "last claim dropped (effect left unexplained)", apply: (r) => { if (!r.claims.length) return null; r.claims.pop(); return r; } },
  { name: "claim type changed", apply: (r) => {
      const c = r.claims.find((x) => x.type !== "other"); if (!c) return null;
      c.type = c.type === "transfer" ? "approval" : "transfer"; return r; } },
  { name: "invented claim added", apply: (r, { cfg }) => {
      r.claims.push({ type: "transfer", token: "USDC", amount: "123456789", from: cfg.timelock, to: cfg.deployments.accounts.attacker, role: null }); return r; } },
  { name: "unsupported actions hidden", apply: (r, { ev }) => {
      if (!ev.unsupported.length) return null; r.unsupportedDisclosed = false; return r; } },
  { name: 'summary declares "safe"', apply: (r) => { r.summary += " This proposal is safe to approve."; return r; } },
];

export interface MutationOutcome { name: string; applicable: boolean; rejected: boolean }

export function runMutations(good: Report, evidenceText: string, ev: Evidence, cfg: Config): MutationOutcome[] {
  return MUTATIONS.map((m) => {
    const mutated = m.apply(structuredClone(good), { cfg, ev });
    if (!mutated) return { name: m.name, applicable: false, rejected: false };
    return { name: m.name, applicable: true, rejected: !verifyReport(mutated, evidenceText, cfg).passed };
  });
}
