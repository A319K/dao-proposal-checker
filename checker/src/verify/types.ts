export type ClaimType = "transfer" | "approval" | "role_grant" | "delegate" | "fee_change" | "other";
export const CLAIM_TYPES: ClaimType[] = ["transfer", "approval", "role_grant", "delegate", "fee_change", "other"];
export type SimStatus = "success" | "reverted" | "not_run";

export interface Claim {
  type: ClaimType;
  token: string | null;
  amount: string | null; // base units, decimal string
  from: string | null;
  to: string | null;
  role: string | null;
}

export interface Report {
  proposalId: string;
  evidenceHash: string;
  simulationStatus: SimStatus;
  claims: Claim[];
  warningsMentioned: string[];
  unsupportedDisclosed: boolean;
  summary: string;
}

export interface Failure {
  check: string;
  expected: string;
  found: string;
}

export interface VerifyResult {
  passed: boolean;
  status: "VERIFIED" | "NOT VERIFIED"; // the only label a UI may show
  failures: Failure[];
}
