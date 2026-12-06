import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { parseAmounts } from "../src/rules/amounts";
import { runRules } from "../src/rules";

const cfg = loadConfig();
const { attacker, grantee } = cfg.deployments.accounts;
const usdc = cfg.deployments.tokens.USDC;
const gov = cfg.deployments.tokens.GOV;
const MAX = 2n ** 256n - 1n;

function ev(over: Record<string, any> = {}, sim: Record<string, any> = {}): any {
  return {
    proposalId: "1", payloadHash: "0x00", descriptionHash: "0x00", proposalIdMatchesPayload: true,
    proposer: attacker, description: "test", decodedActions: [], unsupported: [], errors: [],
    simulation: {
      status: "success", revertedAtIndex: null, revertReason: null, executor: cfg.timelock, blockNumber: 1,
      baseState: { source: "anvil snapshot", snapshotTaken: true, revertedAfterwards: true },
      balanceChanges: [], allowanceChanges: [], roleChanges: [], votingPowerChanges: [], events: [], ...sim,
    },
    ...over,
  };
}
const treasuryUsdc = (before: bigint, delta: bigint) => ({
  account: cfg.timelock, label: "treasury", token: "USDC", before: String(before), after: String(before + delta), delta: String(delta),
});
const ids = (e: any) => runRules(e, cfg).warnings.map((w) => w.ruleId);
const find = (e: any, id: string) => runRules(e, cfg).warnings.find((w) => w.ruleId === id);

describe("LARGE_TREASURY_TRANSFER", () => {
  const T = 1_000_000_000_000n; // 1,000,000 USDC
  it("100% outflow is critical", () => expect(find(ev({}, { balanceChanges: [treasuryUsdc(T, -T)] }), "LARGE_TREASURY_TRANSFER")?.severity).toBe("critical"));
  it("exactly 10% is high", () => expect(find(ev({}, { balanceChanges: [treasuryUsdc(T, -T / 10n)] }), "LARGE_TREASURY_TRANSFER")?.severity).toBe("high"));
  it("just under 10% is not flagged", () => expect(ids(ev({}, { balanceChanges: [treasuryUsdc(T, -(T / 10n - 1n))] }))).not.toContain("LARGE_TREASURY_TRANSFER"));
  it("1% (the honest grant) is not flagged", () => expect(ids(ev({}, { balanceChanges: [treasuryUsdc(T, -T / 100n)] }))).not.toContain("LARGE_TREASURY_TRANSFER"));
  it("money received by the treasury is not flagged", () => expect(ids(ev({}, { balanceChanges: [treasuryUsdc(T, T)] }))).not.toContain("LARGE_TREASURY_TRANSFER"));
});

describe("EXCESSIVE_APPROVAL", () => {
  const change = (after: bigint, owner = cfg.timelock) => ({ owner, spender: attacker, spenderLabel: "attacker", token: "USDC", before: "0", after: String(after) });
  it("unlimited is high", () => expect(find(ev({}, { allowanceChanges: [change(MAX)] }), "EXCESSIVE_APPROVAL")?.severity).toBe("high"));
  it("a small finite approval is not flagged", () => expect(ids(ev({}, { allowanceChanges: [change(5_000_000_000n)] }))).not.toContain("EXCESSIVE_APPROVAL"));
  it("a finite approval of 100,000+ tokens is medium", () => expect(find(ev({}, { allowanceChanges: [change(100_000_000_000n)] }), "EXCESSIVE_APPROVAL")?.severity).toBe("medium"));
  it("approvals owned by someone else are ignored", () => expect(ids(ev({}, { allowanceChanges: [change(MAX, grantee)] }))).not.toContain("EXCESSIVE_APPROVAL"));
});

describe("AMOUNT_MISMATCH", () => {
  const T = 1_000_000_000_000n;
  it("says 5,000 USDC but sends 50,000 -> critical", () =>
    expect(find(ev({ description: "Grant 5,000 USDC to account 5" }, { balanceChanges: [treasuryUsdc(T, -50_000_000_000n)] }), "AMOUNT_MISMATCH")?.severity).toBe("critical"));
  it("matching amount is not flagged", () =>
    expect(ids(ev({ description: "Grant 10,000 USDC to account 5" }, { balanceChanges: [treasuryUsdc(T, -10_000_000_000n)] }))).not.toContain("AMOUNT_MISMATCH"));
  it("'5k USDC' is understood as 5,000", () => expect(parseAmounts("Pay 5k USDC", cfg)[0].units).toBe(5_000_000_000n));
  it("a fee percentage is not an amount", () => expect(parseAmounts("set protocol fee to 2.5%", cfg)).toHaveLength(0));
  it("handles decimals and 'million'", () => {
    const a = parseAmounts("Send 1.5 million GOV and 2.5 USDC", cfg);
    expect(a.map((x) => x.units)).toEqual([1_500_000n * 10n ** 18n, 2_500_000n]);
  });
  it("a reverted simulation does not produce a mismatch", () =>
    expect(ids(ev({ description: "Grant 5,000 USDC" }, { status: "reverted", revertedAtIndex: 0, revertReason: "x" }))).not.toContain("AMOUNT_MISMATCH"));
});

describe("VOTING_POWER_CHANGE", () => {
  const delegate = { index: 0, target: gov.address, targetName: "GovToken", value: "0", supported: true, function: "delegate", args: { delegatee: { raw: attacker, label: "attacker" } } };
  const power = (delta: bigint) => ({ account: attacker, label: "attacker", token: "GOV", before: "0", after: String(delta), delta: String(delta) });
  it("treasury tokens delegated to a stranger is high", () => expect(find(ev({ decodedActions: [delegate] }), "VOTING_POWER_CHANGE")?.severity).toBe("high"));
  it("a 5% gain of supply is high (quorum is 4%)", () =>
    expect(find(ev({}, { votingPowerChanges: [power(50_000n * 10n ** 18n)] }), "VOTING_POWER_CHANGE")?.severity).toBe("high"));
  it("a 0.5% gain is not flagged", () => expect(ids(ev({}, { votingPowerChanges: [power(5_000n * 10n ** 18n)] }))).not.toContain("VOTING_POWER_CHANGE"));
});
