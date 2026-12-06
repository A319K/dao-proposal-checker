import type { Config } from "../config";
import type { Evidence } from "../evidence";

export type Severity = "low" | "medium" | "high" | "critical";
// full = every defined check ran with complete visibility. It is NOT "safe".
export type Coverage = "full" | "partial" | "none";

export interface Warning {
  ruleId: string;
  severity: Severity;
  title: string;
  message: string;
  evidence: string[]; // pointers such as "decodedActions[2]" or "simulation.roleChanges[0]"
}

export interface RuleReport {
  proposalId: string;
  warnings: Warning[];
  coverage: Coverage;
  coverageNotes: string[];
  conclusion: string;
}

export type Rule = (ev: Evidence, cfg: Config) => Warning[];
