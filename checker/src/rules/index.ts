import type { Config } from "../config";
import type { Evidence } from "../evidence";
import { assessCoverage } from "./coverage";
import { permissionEscalation } from "./definitions";
import { unknownAction } from "./unknownAction";
import { amountMismatch, excessiveApproval, largeTreasuryTransfer, votingPowerChange } from "./moneyRules";
import type { Rule, RuleReport, Severity } from "./types";

export type { Coverage, Rule, RuleReport, Severity, Warning } from "./types";

export const RULES: Rule[] = [
  largeTreasuryTransfer,
  excessiveApproval,
  permissionEscalation,
  amountMismatch,
  unknownAction,
  votingPowerChange,
];

const order: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function runRules(ev: Evidence, cfg: Config): RuleReport {
  const warnings = RULES.flatMap((r) => r(ev, cfg)).sort((a, b) => order[a.severity] - order[b.severity]);
  const { coverage, notes } = assessCoverage(ev);

  let conclusion: string;
  if (warnings.length > 0) {
    conclusion = `${warnings.length} concern(s) detected${coverage === "full" ? "" : "; analysis is incomplete"}.`;
  } else if (coverage === "full") {
    conclusion = "No defined concerns detected (this is not a guarantee).";
  } else {
    conclusion = "Could not fully analyze. No concerns were found in the part that could be analyzed.";
  }
  return { proposalId: ev.proposalId, warnings, coverage, coverageNotes: notes, conclusion };
}
