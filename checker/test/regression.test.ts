import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { runRules } from "../src/rules";
import { runMutations } from "../src/verify/mutations";
import { buildReferenceReport } from "../src/verify/reference";
import { verifyReport } from "../src/verify/verify";

const cfg = loadConfig();
const usdc = cfg.deployments.tokens.USDC;
const A = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc";
const B = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function makeEv(over: Record<string, any> = {}, sim: Record<string, any> = {}): any {
  return {
    proposalId: "12345678901234567890", payloadHash: "0x00", descriptionHash: "0x00", proposalIdMatchesPayload: true,
    proposer: A, description: "test", decodedActions: [], unsupported: [], errors: [],
    simulation: {
      status: "success", revertedAtIndex: null, revertReason: null, executor: cfg.timelock, blockNumber: 1,
      baseState: { source: "anvil snapshot", snapshotTaken: true, revertedAfterwards: true },
      balanceChanges: [], allowanceChanges: [], roleChanges: [], votingPowerChanges: [], events: [], ...sim,
    },
    ...over,
  };
}
const bc = (account: string, before: string, after: string, delta: string) => ({ account, label: "x", token: "USDC", before, after, delta });
const xfer = (index: number, to: string, value: string) => ({
  index, target: usdc.address, targetName: "MockUSDC", value: "0", supported: true, function: "transfer", args: { to: { raw: to }, value: { raw: value } },
});

describe("regression: one action with several unsupported reasons", () => {
  const ev = makeEv({ unsupported: [{ index: 0, reason: "unknown target" }, { index: 0, reason: "target has no code" }] });
  it("gives ONE UNKNOWN_ACTION warning for the action, with both reasons", () => {
    const hits = runRules(ev, cfg).warnings.filter((w) => w.ruleId === "UNKNOWN_ACTION");
    expect(hits).toHaveLength(1);
    expect(hits[0].message).toContain("unknown target");
    expect(hits[0].message).toContain("target has no code");
  });
  it("counts actions, not reasons, in the coverage note", () => {
    expect(runRules(ev, cfg).coverageNotes.join(" ")).toContain("1 action(s)");
  });
});

describe("regression: one sender paying two recipients", () => {
  const ev = makeEv(
    { description: "Pay contributors 5,000 USDC total", decodedActions: [xfer(0, A, "3000000000"), xfer(1, B, "2000000000")] },
    { balanceChanges: [bc(cfg.timelock, "1000000000000", "995000000000", "-5000000000"), bc(A, "0", "3000000000", "3000000000"), bc(B, "0", "2000000000", "2000000000")] },
  );
  const text = JSON.stringify(ev, null, 2) + "\n";
  it("the correct report is VERIFIED", () => {
    expect(verifyReport(buildReferenceReport(ev, text, cfg), text, cfg).failures).toEqual([]);
  });
  it("every applicable corruption is rejected", () => {
    const survivors = runMutations(buildReferenceReport(ev, text, cfg), text, ev, cfg).filter((o) => o.applicable && !o.rejected);
    expect(survivors).toEqual([]);
  });
});
