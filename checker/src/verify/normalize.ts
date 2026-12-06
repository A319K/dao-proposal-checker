import { CLAIM_TYPES, type Claim, type Failure, type Report } from "./types";

// THE ONE PLACE that knows Member 4's field names. If they rename a field, change it here.
export function normalizeReport(raw: unknown): { report?: Report; failures: Failure[] } {
  const failures: Failure[] = [];
  const bad = (expected: string, found: unknown) =>
    failures.push({ check: "report-format", expected, found: JSON.stringify(found) ?? "undefined" });

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    bad("a JSON object", raw);
    return { failures };
  }
  const r = raw as Record<string, any>;

  if (typeof r.proposalId !== "string") bad("proposalId as a decimal string", r.proposalId);
  if (typeof r.evidenceHash !== "string") bad("evidenceHash as a hex string", r.evidenceHash);
  if (!["success", "reverted", "not_run"].includes(r.simulationStatus)) bad("simulationStatus: success | reverted | not_run", r.simulationStatus);
  if (!Array.isArray(r.claims)) bad("claims as an array", r.claims);
  if (!Array.isArray(r.warningsMentioned)) bad("warningsMentioned as an array of rule IDs", r.warningsMentioned);
  if (typeof r.unsupportedDisclosed !== "boolean") bad("unsupportedDisclosed as true/false", r.unsupportedDisclosed);
  if (typeof r.summary !== "string") bad("summary as a string", r.summary);

  const claims: Claim[] = [];
  if (Array.isArray(r.claims)) {
    r.claims.forEach((c: any, i: number) => {
      if (!c || typeof c !== "object" || !CLAIM_TYPES.includes(c.type)) return bad(`claims[${i}].type in ${CLAIM_TYPES.join("|")}`, c?.type);
      if (c.amount != null && typeof c.amount !== "string") return bad(`claims[${i}].amount as a decimal STRING in base units`, c.amount);
      claims.push({ type: c.type, token: c.token ?? null, amount: c.amount ?? null, from: c.from ?? null, to: c.to ?? null, role: c.role ?? null });
    });
  }
  if (failures.length) return { failures };

  return {
    failures,
    report: {
      proposalId: r.proposalId,
      evidenceHash: r.evidenceHash,
      simulationStatus: r.simulationStatus,
      claims,
      warningsMentioned: r.warningsMentioned.map(String),
      unsupportedDisclosed: r.unsupportedDisclosed,
      summary: r.summary,
    },
  };
}
