import type { Rule, Warning } from "./types";

// One warning per ACTION, not per reason: the decoder may list several reasons for the same action.
export const unknownAction: Rule = (ev) => {
  const byAction = new Map<number, { reasons: string[]; pointers: string[] }>();
  (ev.unsupported as any[]).forEach((u, i) => {
    const e = byAction.get(u.index) ?? { reasons: [], pointers: [] };
    e.reasons.push(String(u.reason));
    e.pointers.push(`unsupported[${i}]`);
    byAction.set(u.index, e);
  });
  const out: Warning[] = [];
  for (const [index, e] of byAction) {
    out.push({
      ruleId: "UNKNOWN_ACTION",
      severity: "high",
      title: "Action the checker cannot interpret",
      message: `Action ${index} could not be decoded (${e.reasons.join("; ")}). Its effects have not been reviewed.`,
      evidence: [...e.pointers, ...(ev.decodedActions[index] ? [`decodedActions[${index}]`] : [])],
    });
  }
  return out;
};
