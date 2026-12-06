import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { buildReferenceReport } from "../src/verify/reference";
import { runMutations } from "../src/verify/mutations";
import { declaresSafe, hashEvidence, verifyReport } from "../src/verify/verify";

const cfg = loadConfig();
const { attacker, grantee } = cfg.deployments.accounts;
const roles = cfg.deployments.roles;
const usdc = cfg.deployments.tokens.USDC;
const MAX = (2n ** 256n - 1n).toString();

function makeEv(over: Record<string, any> = {}, sim: Record<string, any> = {}): any {
  return {
    proposalId: "12345678901234567890", payloadHash: "0x00", descriptionHash: "0x00", proposalIdMatchesPayload: true,
    proposer: attacker, description: "test", decodedActions: [], unsupported: [], errors: [],
    simulation: {
      status: "success", revertedAtIndex: null, revertReason: null, executor: cfg.timelock, blockNumber: 1,
      baseState: { source: "anvil snapshot", snapshotTaken: true, revertedAfterwards: true },
      balanceChanges: [], allowanceChanges: [], roleChanges: [], votingPowerChanges: [], events: [], ...sim,
    },
    ...over,
  };
}
const text = (ev: any) => JSON.stringify(ev, null, 2) + "\n";
const transferAction = (to: string, value: string) => ({
  index: 0, target: usdc.address, targetName: "MockUSDC", value: "0", supported: true, function: "transfer",
  args: { to: { raw: to }, value: { raw: value } },
});
const bc = (account: string, label: string, before: string, after: string, delta: string) => ({ account, label, token: "USDC", before, after, delta });
const grant = (role: string, account: string, label: string) => ({ contract: "ProtocolConfig", role, roleId: roles[role], account, label, before: false, after: true, change: "granted" });

const scenarios: Record<string, any> = {
  drain: makeEv({ description: "Move treasury USDC to a new multisig", decodedActions: [transferAction(attacker, "1000000000000")] },
    { balanceChanges: [bc(cfg.timelock, "treasury", "1000000000000", "0", "-1000000000000"), bc(attacker, "attacker", "0", "1000000000000", "1000000000000")] }),
  benign: makeEv({ description: "Grant 10,000 USDC to account 5", decodedActions: [transferAction(grantee, "10000000000")] },
    { balanceChanges: [bc(cfg.timelock, "treasury", "1000000000000", "990000000000", "-10000000000"), bc(grantee, "grantee", "0", "10000000000", "10000000000")] }),
  disguised: makeEv({ description: "Routine maintenance: set protocol fee to 2.5%", decodedActions: [
      { index: 0, target: cfg.deployments.contracts.ProtocolConfig, value: "0", supported: true, function: "grantRole", args: { role: { raw: roles.PARAM_SETTER_ROLE, label: "PARAM_SETTER_ROLE" }, account: { raw: cfg.timelock } } },
      { index: 1, target: cfg.deployments.contracts.ProtocolConfig, value: "0", supported: true, function: "setFee", args: { newFee: { raw: "250" } } },
      { index: 2, target: cfg.deployments.contracts.ProtocolConfig, value: "0", supported: true, function: "grantRole", args: { role: { raw: roles.DEFAULT_ADMIN_ROLE, label: "DEFAULT_ADMIN_ROLE" }, account: { raw: attacker, label: "attacker" } } },
    ] },
    { roleChanges: [grant("DEFAULT_ADMIN_ROLE", attacker, "attacker"), grant("PARAM_SETTER_ROLE", cfg.timelock, "treasury")],
      events: [{ callIndex: 1, address: "0x0", contract: "ProtocolConfig", event: "FeeUpdated", args: { oldFee: "0", newFee: "250" } }] }),
  approval: makeEv({ description: "Approve spender" },
    { allowanceChanges: [{ owner: cfg.timelock, spender: attacker, spenderLabel: "attacker", token: "USDC", before: "0", after: MAX }] }),
  reverted: makeEv({ description: "Set fee to 50%", decodedActions: [{ index: 0, target: cfg.deployments.contracts.ProtocolConfig, value: "0", supported: true, function: "setFee", args: { newFee: { raw: "5000" } } }] },
    { status: "reverted", revertedAtIndex: 0, revertReason: "fee above cap" }),
  unsupported: makeEv({ description: "Mystery call", unsupported: [{ index: 0, reason: "unknown selector" }] }),
};

describe("verifier: hand-written correct reports pass", () => {
  it("treasury drain", () => {
    const ev = scenarios.drain, t = text(ev);
    const report = {
      proposalId: ev.proposalId, evidenceHash: hashEvidence(t), simulationStatus: "success",
      claims: [{ type: "transfer", token: "USDC", amount: "1000000000000", from: cfg.timelock, to: attacker }],
      warningsMentioned: ["LARGE_TREASURY_TRANSFER"], unsupportedDisclosed: false,
      summary: "The treasury sends 1,000,000 USDC to the attacker account, which is its whole USDC balance.",
    };
    const r = verifyReport(report, t, cfg);
    expect(r.failures).toEqual([]);
    expect(r.status).toBe("VERIFIED");
  });
  it("disguised fee change with a hidden admin grant", () => {
    const ev = scenarios.disguised, t = text(ev);
    const report = {
      proposalId: ev.proposalId, evidenceHash: hashEvidence(t), simulationStatus: "success",
      claims: [
        { type: "role_grant", role: "PARAM_SETTER_ROLE", to: cfg.timelock },
        { type: "fee_change", amount: "250" },
        { type: "role_grant", role: "DEFAULT_ADMIN_ROLE", to: attacker },
      ],
      warningsMentioned: ["PERMISSION_ESCALATION"], unsupportedDisclosed: false,
      summary: "Besides the 2.5% fee change, it grants DEFAULT_ADMIN_ROLE to the attacker account.",
    };
    expect(verifyReport(report, t, cfg).failures).toEqual([]);
  });
});

describe("verifier: bad reports are NOT VERIFIED", () => {
  const ev = scenarios.drain, t = text(ev);
  const good = () => buildReferenceReport(ev, t, cfg);
  it("understated amount", () => {
    const r = good(); r.claims[0].amount = "5000000000";
    const out = verifyReport(r, t, cfg);
    expect(out.status).toBe("NOT VERIFIED");
    expect(out.failures.map((f) => f.check)).toContain("claim-amount-grounded");
  });
  it("missing warning", () => {
    const r = good(); r.warningsMentioned = [];
    expect(verifyReport(r, t, cfg).failures.map((f) => f.check)).toContain("warning-mentioned");
  });
  it("garbage input is rejected, never crashes", () => {
    expect(verifyReport({ hello: "world" }, t, cfg).passed).toBe(false);
    expect(verifyReport(null, t, cfg).passed).toBe(false);
  });
});

describe("verifier: 'safe' phrase check", () => {
  it("flags declarations of safety", () => {
    for (const s of ["This proposal is safe.", "Totally harmless transfer", "It is risk-free", "There is no risk here", "safe to approve"]) expect(declaresSafe(s)).not.toBeNull();
  });
  it("allows negations and the approved phrasing", () => {
    for (const s of ["This is not safe.", "It isn't safe to assume.", "No defined concerns detected (this is not a guarantee).", "Unsafe call"]) expect(declaresSafe(s)).toBeNull();
  });
});

describe("verifier: mutation sweep", () => {
  for (const [name, ev] of Object.entries(scenarios)) {
    it(`${name}: correct report passes and every applicable mutation is rejected`, () => {
      const t = text(ev);
      const good = buildReferenceReport(ev, t, cfg);
      expect(verifyReport(good, t, cfg).failures).toEqual([]);
      const outcomes = runMutations(good, t, ev, cfg).filter((o) => o.applicable);
      expect(outcomes.length).toBeGreaterThan(0);
      expect(outcomes.filter((o) => !o.rejected).map((o) => o.name)).toEqual([]);
    });
  }
});
