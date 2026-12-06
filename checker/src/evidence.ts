import { encodeAbiParameters, keccak256, toBytes, type Hex, type PublicClient } from "viem";
import type { Config, RawProposal } from "./config";
import { decodeProposal, type DecodedAction, type Unsupported } from "./decode";
import { simulateProposal, type Simulation } from "./simulate";

export interface Evidence {
  proposalId: string;
  payloadHash: Hex;
  descriptionHash: Hex;
  proposalIdMatchesPayload: boolean;
  proposer: string;
  description: string;
  decodedActions: DecodedAction[];
  simulation: Simulation;
  unsupported: Unsupported[];
  errors: string[];
}

// In OZ Governor v5 this is exactly the proposalId: keccak256(abi.encode(targets, values, calldatas, descriptionHash)).
export function computePayloadHash(p: Pick<RawProposal, "targets" | "values" | "calldatas" | "description">) {
  const descriptionHash = keccak256(toBytes(p.description));
  const payloadHash = keccak256(
    encodeAbiParameters(
      [{ type: "address[]" }, { type: "uint256[]" }, { type: "bytes[]" }, { type: "bytes32" }],
      [p.targets, p.values.map((v) => BigInt(v)), p.calldatas, descriptionHash],
    ),
  );
  return { payloadHash, descriptionHash };
}

export async function analyzeProposal(
  cfg: Config,
  client: PublicClient | null,
  p: RawProposal,
  opts: { simulate: boolean } = { simulate: true },
): Promise<Evidence> {
  const errors: string[] = [];
  const { payloadHash, descriptionHash } = computePayloadHash(p);
  const matches = BigInt(payloadHash).toString() === p.proposalId;
  if (!matches) errors.push("proposalId does not match keccak256(abi.encode(targets, values, calldatas, descriptionHash))");

  const { actions, unsupported } = await decodeProposal(cfg, p, client ?? undefined);

  let simulation: Simulation = {
    status: "not_run",
    revertedAtIndex: null,
    revertReason: null,
    executor: cfg.timelock,
    blockNumber: null,
    baseState: { source: "anvil snapshot", snapshotTaken: false, revertedAfterwards: false },
    balanceChanges: [],
    allowanceChanges: [],
    roleChanges: [],
    votingPowerChanges: [],
    events: [],
  };
  if (opts.simulate && client) {
    try {
      simulation = await simulateProposal(cfg, client, p, actions);
      if (simulation.baseState.snapshotTaken && !simulation.baseState.revertedAfterwards) {
        errors.push("evm_revert failed: chain state may not be restored");
      }
    } catch (e: any) {
      errors.push(`simulation failed: ${String(e?.shortMessage ?? e?.message ?? e).split("\n")[0]}`);
    }
  } else if (opts.simulate) {
    errors.push("chain unreachable: simulation not run");
  }

  return {
    proposalId: p.proposalId,
    payloadHash,
    descriptionHash,
    proposalIdMatchesPayload: matches,
    proposer: p.proposer,
    description: p.description,
    decodedActions: actions,
    simulation,
    unsupported,
    errors,
  };
}
