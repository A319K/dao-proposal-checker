import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { Evidence } from "../src/evidence";
import { runRules } from "../src/rules";

const cfg = loadConfig();
const { attacker } = cfg.deployments.accounts;
const roles = cfg.deployments.roles;

function makeEvidence(over: Record<string, any> = {}, sim: Record<string, any> = {}): Evidence {
  return {
    proposalId: "1",
    payloadHash: "0x00",
    descriptionHash: "0x00",
    proposalIdMatchesPayload: true,
    proposer: attacker,
    description: "test proposal",
    decodedActions: [],
    unsupported: [],
    errors: [],
    simulation: {
      status: "success",
      revertedAtIndex: null,
      revertReason: null,
      executor: cfg.timelock,
      blockNumber: 1,
      baseState: { source: "anvil snapshot", snapshotTaken: true, revertedAfterwards: true },
      balanceChanges: [],
      allowanceChanges: [],
      roleChanges: [],
      votingPowerChanges: [],
      events: [],
      ...sim,
    },
    ...over,
  } as Evidence;
}

const grant = (role: string, account: string, label: string) => ({
  contract: "ProtocolConfig", role, roleId: roles[role], account, label, before: false, after: true, change: "granted",
});

describe("rules: PERMISSION_ESCALATION", () => {
  it("DISGUISED-style: admin grant to attacker is critical, timelock grant is ignored", () => {
    const ev = makeEvidence({}, {
      roleChanges: [grant("DEFAULT_ADMIN_ROLE", attacker, "attacker"), grant("PARAM_SETTER_ROLE", cfg.timelock, "treasury / TimelockController")],
    });
    const r = runRules(ev, cfg);
    const hits = r.warnings.filter((w) => w.ruleId === "PERMISSION_ESCALATION");
    expect(hits).toHaveLength(1);
    expect(hits[0].severity).toBe("critical");
    expect(hits[0].evidence).toContain("simulation.roleChanges[0]");
  });

  it("a non-admin role granted to a stranger is high, not critical", () => {
    const ev = makeEvidence({}, { roleChanges: [grant("PAUSER_ROLE", attacker, "attacker")] });
    expect(runRules(ev, cfg).warnings[0].severity).toBe("high");
  });

  it("ownership moved away from the timelock is flagged", () => {
    const ev = makeEvidence({}, {
      events: [{ callIndex: 0, address: "0x0", contract: "ProtocolConfig", event: "OwnershipTransferred", args: { previousOwner: cfg.timelock, newOwner: attacker } }],
    });
    expect(runRules(ev, cfg).warnings.map((w) => w.ruleId)).toContain("PERMISSION_ESCALATION");
  });
});

describe("rules: UNKNOWN_ACTION and coverage", () => {
  it("every unsupported entry produces a warning and coverage becomes partial", () => {
    const ev = makeEvidence({ unsupported: [{ index: 1, reason: "unknown selector" }] });
    const r = runRules(ev, cfg);
    expect(r.warnings.map((w) => w.ruleId)).toContain("UNKNOWN_ACTION");
    expect(r.coverage).toBe("partial");
  });

  it("a reverted simulation is 'could not fully analyze', with the reason, not a malice warning", () => {
    const ev = makeEvidence({}, { status: "reverted", revertedAtIndex: 0, revertReason: "fee above cap" });
    const r = runRules(ev, cfg);
    expect(r.warnings).toHaveLength(0);
    expect(r.coverage).toBe("partial");
    expect(r.coverageNotes.join(" ")).toContain("fee above cap");
    expect(r.conclusion).toMatch(/could not fully analyze/i);
  });

  it("a simulation that did not run gives coverage none", () => {
    const r = runRules(makeEvidence({}, { status: "not_run" }), cfg);
    expect(r.coverage).toBe("none");
  });

  it("clean and fully covered says 'no defined concerns detected', never 'safe'", () => {
    const r = runRules(makeEvidence(), cfg);
    expect(r.coverage).toBe("full");
    expect(r.conclusion).toMatch(/no defined concerns detected/i);
    expect(r.conclusion).not.toMatch(/\bsafe\b/i);
  });
});
