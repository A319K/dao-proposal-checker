import type { Evidence } from "../evidence";
import type { Rule, Warning } from "./types";

const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();

// Which decoded action(s) produced a given role grant, so a warning can point at them.
function grantActionPointers(ev: Evidence, roleId: string, account: string): string[] {
  return ev.decodedActions.flatMap((a, i) =>
    a.function === "grantRole" && same(a.args?.role?.raw, roleId) && same(a.args?.account?.raw, account)
      ? [`decodedActions[${i}]`]
      : [],
  );
}

// Rule 3: any role granted to an address other than the timelock; ownership moved away from the timelock.
export const permissionEscalation: Rule = (ev, cfg) => {
  const out: Warning[] = [];
  const adminRole = cfg.deployments.roles.DEFAULT_ADMIN_ROLE;

  (ev.simulation.roleChanges as any[]).forEach((rc: any, i: number) => {
    if (rc.change !== "granted") return;
    if (same(rc.account, cfg.timelock)) return; // the timelock is the DAO's own executor
    const isAdmin = same(rc.roleId, adminRole);
    out.push({
      ruleId: "PERMISSION_ESCALATION",
      severity: isAdmin ? "critical" : "high",
      title: isAdmin ? "Admin role granted to a non-timelock address" : "Role granted to a non-timelock address",
      message:
        `${rc.role} on ${rc.contract} is granted to ${rc.account} (${rc.label}).` +
        (isAdmin ? " An admin can change permissions later without another vote." : ""),
      evidence: [`simulation.roleChanges[${i}]`, ...grantActionPointers(ev, rc.roleId, rc.account)],
    });
  });

  (ev.simulation.events as any[]).forEach((e: any, i: number) => {
    if (e.event !== "OwnershipTransferred") return;
    const newOwner = (e.args as any)?.newOwner;
    if (!newOwner || same(newOwner, cfg.timelock)) return;
    out.push({
      ruleId: "PERMISSION_ESCALATION",
      severity: "high",
      title: "Ownership transferred away from the timelock",
      message: `${e.contract} ownership moves to ${newOwner}.`,
      evidence: [`simulation.events[${i}]`],
    });
  });

  return out;
};

// Rule 5: anything the decoder could not interpret.
export const unknownAction: Rule = (ev) =>
  ev.unsupported.map((u, i) => ({
    ruleId: "UNKNOWN_ACTION",
    severity: "high" as const,
    title: "Action the checker cannot interpret",
    message: `Action ${u.index} could not be decoded (${u.reason}). Its effects have not been reviewed.`,
    evidence: [`unsupported[${i}]`, ...(ev.decodedActions[u.index] ? [`decodedActions[${u.index}]`] : [])],
  }));
