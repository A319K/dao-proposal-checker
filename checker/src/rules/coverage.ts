import type { Evidence } from "../evidence";
import type { Coverage } from "./types";

const rank: Record<Coverage, number> = { full: 2, partial: 1, none: 0 };

// How much of the proposal did we actually get to examine? Never answers "safe".
export function assessCoverage(ev: Evidence): { coverage: Coverage; notes: string[] } {
  let coverage: Coverage = "full";
  const notes: string[] = [];
  const lower = (c: Coverage) => {
    if (rank[c] < rank[coverage]) coverage = c;
  };
  const s = ev.simulation;

  if (s.status === "not_run") {
    lower("none");
    notes.push("The simulation did not run, so balance, allowance, role and voting-power effects are unknown.");
  }
  if (s.status === "reverted") {
    lower("partial");
    notes.push(
      `The simulation reverted at action ${s.revertedAtIndex}: ${s.revertReason ?? "no reason given"}. ` +
        "A revert is not proof of malice. It means the proposal could not be fully analyzed.",
    );
  }
  if (ev.unsupported.length > 0) {
    lower("partial");
    notes.push(`${new Set(ev.unsupported.map((u: any) => u.index)).size} action(s) could not be interpreted.`);
  }
  if (ev.errors.length > 0) {
    lower("partial");
    notes.push(`The decoder/simulator reported ${ev.errors.length} error(s): ${ev.errors.join("; ")}`);
  }
  if (!ev.proposalIdMatchesPayload) {
    lower("partial");
    notes.push("The proposalId does not match its payload hash, so the evidence may describe a different proposal.");
  }
  return { coverage, notes };
}
