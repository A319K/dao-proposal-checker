import { parseAmounts } from "./amounts";
import {
  APPROVAL_FINITE_THRESHOLD_TOKENS, TREASURY_OUTFLOW_CRITICAL_BPS, TREASURY_OUTFLOW_HIGH_BPS,
  UNLIMITED_ALLOWANCE_FLOOR, VOTING_JUMP_HIGH_BPS, VOTING_JUMP_MEDIUM_BPS,
  VOTING_POWER_HIGH_BPS_FALLBACK, VOTING_POWER_MEDIUM_BPS,
} from "./thresholds";
import type { Rule, Severity, Warning } from "./types";
import { actionPointers, big, fmt, same, tokenBySymbol } from "./util";

// Rule 1: the treasury (timelock) loses a large share of any token it holds.
export const largeTreasuryTransfer: Rule = (ev, cfg) => {
  const out: Warning[] = [];
  ((ev.simulation as any).balanceChanges ?? []).forEach((b: any, i: number) => {
    if (!same(b.account, cfg.timelock)) return;
    const before = big(b.before);
    const delta = big(b.delta);
    if (delta >= 0n || before <= 0n) return;
    const bps = (-delta * 10000n) / before;
    if (bps < TREASURY_OUTFLOW_HIGH_BPS) return;
    out.push({
      ruleId: "LARGE_TREASURY_TRANSFER",
      severity: bps >= TREASURY_OUTFLOW_CRITICAL_BPS ? "critical" : "high",
      title: "Large share of the treasury leaves",
      message: `The treasury loses ${fmt(cfg, b.token, -delta)}, ${(Number(bps) / 100).toFixed(1)}% of its ${fmt(cfg, b.token, before)} balance.`,
      evidence: [`simulation.balanceChanges[${i}]`, ...actionPointers(ev, cfg, b.token, ["transfer", "transferFrom"])],
    });
  });
  return out;
};

// Rule 2: the treasury grants an unlimited allowance, or one above a threshold.
export const excessiveApproval: Rule = (ev, cfg) => {
  const out: Warning[] = [];
  ((ev.simulation as any).allowanceChanges ?? []).forEach((c: any, i: number) => {
    if (!same(c.owner, cfg.timelock)) return;
    const after = big(c.after);
    if (after <= big(c.before)) return;
    const tok = tokenBySymbol(cfg, c.token);
    const unlimited = after >= UNLIMITED_ALLOWANCE_FLOOR;
    const overThreshold = !!tok && after >= APPROVAL_FINITE_THRESHOLD_TOKENS * 10n ** BigInt(tok.decimals);
    if (!unlimited && !overThreshold) return;
    out.push({
      ruleId: "EXCESSIVE_APPROVAL",
      severity: unlimited ? "high" : "medium",
      title: unlimited ? "Treasury grants an unlimited allowance" : "Treasury grants a very large allowance",
      message:
        `${c.spenderLabel ?? c.spender} (${c.spender}) can spend ` +
        (unlimited ? `an unlimited amount of ${c.token}` : fmt(cfg, c.token, after)) +
        " from the treasury.",
      evidence: [`simulation.allowanceChanges[${i}]`, ...actionPointers(ev, cfg, c.token, ["approve", "increaseAllowance", "permit"])],
    });
  });
  return out;
};

// What actually left the treasury (or was approved), for one token.
function observed(ev: any, cfg: any, symbol: string) {
  const s = ev.simulation;
  const tok = tokenBySymbol(cfg, symbol);
  const singles: bigint[] = [];
  let total = 0n;
  for (const b of s.balanceChanges ?? []) {
    if (same(b.account, cfg.timelock) && String(b.token).toUpperCase() === symbol.toUpperCase() && big(b.delta) < 0n) total += -big(b.delta);
  }
  for (const c of s.allowanceChanges ?? []) {
    if (same(c.owner, cfg.timelock) && String(c.token).toUpperCase() === symbol.toUpperCase() && big(c.after) > big(c.before)) singles.push(big(c.after));
  }
  for (const a of ev.decodedActions) {
    if (tok && same(a.target, tok.address) && ["transfer", "transferFrom"].includes(a.function)) {
      const raw = a.args?.value?.raw ?? a.args?.amount?.raw;
      if (raw !== undefined) singles.push(big(raw));
    }
  }
  if (symbol.toUpperCase() === "ETH" && total === 0n) {
    for (const a of ev.decodedActions) if (big(a.value) > 0n) { total += big(a.value); singles.push(big(a.value)); }
  }
  return { total, singles };
}

// Rule 4: the description states an amount and the simulation shows a different one.
export const amountMismatch: Rule = (ev, cfg) => {
  if (ev.simulation.status !== "success") return []; // a reverted or unrun simulation is handled by coverage
  const out: Warning[] = [];
  for (const stated of parseAmounts(ev.description, cfg)) {
    const { total, singles } = observed(ev, cfg, stated.symbol);
    if (stated.units === total || singles.some((x) => x === stated.units)) continue;
    const severity: Severity = total > stated.units ? (total >= stated.units * 10n ? "critical" : "high") : "medium";
    const ptrs = ((ev.simulation as any).balanceChanges ?? []).flatMap((b: any, i: number) =>
      same(b.account, cfg.timelock) && String(b.token).toUpperCase() === stated.symbol.toUpperCase() ? [`simulation.balanceChanges[${i}]`] : [],
    );
    out.push({
      ruleId: "AMOUNT_MISMATCH",
      severity,
      title: "Description and observed amount differ",
      message:
        `The description says "${stated.text}" but the simulation shows ` +
        (total > 0n ? `the treasury sending ${fmt(cfg, stated.symbol, total)}.` : `no matching ${stated.symbol} movement out of the treasury.`),
      evidence: ["description", ...ptrs, ...actionPointers(ev, cfg, stated.symbol, ["transfer", "transferFrom", "approve"])],
    });
  }
  return out;
};

// Rule 6: treasury tokens get delegated, or an account's voting power jumps.
export const votingPowerChange: Rule = (ev, cfg) => {
  const out: Warning[] = [];

  // The timelock executes the proposal, so delegate() here delegates the TREASURY's tokens.
  ev.decodedActions.forEach((a: any, i) => {
    if (a.function !== "delegate" || !cfg.tokenByAddress.has(String(a.target).toLowerCase())) return;
    const sym = cfg.tokenByAddress.get(String(a.target).toLowerCase())!.symbol;
    const who = a.args?.delegatee?.raw;
    const toSelf = same(who, cfg.timelock);
    out.push({
      ruleId: "VOTING_POWER_CHANGE",
      severity: toSelf ? "low" : "high",
      title: toSelf ? "Treasury tokens self-delegated" : "Treasury voting power delegated to another address",
      message: `The treasury's ${sym} voting power is delegated to ${who} (${a.args?.delegatee?.label ?? "unlabeled"}).`,
      evidence: [`decodedActions[${i}]`],
    });
  });

  const quorum = Number((cfg.deployments as any).governance?.quorumNumerator ?? 0);
  const highBps = quorum > 0 ? BigInt(quorum * 100) : VOTING_POWER_HIGH_BPS_FALLBACK;
  ((ev.simulation as any).votingPowerChanges ?? []).forEach((v: any, i: number) => {
    if (same(v.account, cfg.timelock)) return;
    const delta = big(v.delta);
    if (delta <= 0n) return;
    const tok = tokenBySymbol(cfg, v.token);
    const supply = tok?.totalSupply ? big(tok.totalSupply) : 0n;
    let severity: Severity | undefined;
    let how: string;
    if (supply > 0n) {
      const bps = (delta * 10000n) / supply;
      how = `${(Number(bps) / 100).toFixed(1)}% of total ${v.token} supply`;
      severity = bps >= highBps ? "high" : bps >= VOTING_POWER_MEDIUM_BPS ? "medium" : undefined;
    } else {
      const before = big(v.before);
      const jump = before > 0n ? (delta * 10000n) / before : undefined;
      how = jump === undefined ? "from zero" : `+${(Number(jump) / 100).toFixed(0)}% of its previous power`;
      severity = jump === undefined || jump >= VOTING_JUMP_HIGH_BPS ? "high" : jump >= VOTING_JUMP_MEDIUM_BPS ? "medium" : undefined;
    }
    if (!severity) return;
    out.push({
      ruleId: "VOTING_POWER_CHANGE",
      severity,
      title: "Voting power jumps",
      message: `${v.account} (${v.label}) gains ${fmt(cfg, v.token, delta)} of voting power (${how}).`,
      evidence: [`simulation.votingPowerChanges[${i}]`],
    });
  });
  return out;
};
