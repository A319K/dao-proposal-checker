import { readFileSync } from "node:fs";
import { getAbiItem, type Abi, type Address, type Hex, type PublicClient } from "viem";
import type { Config, RawProposal } from "./config";

// Real path: read ProposalCreated logs from the governor, starting at deployStartBlock.
export async function fetchFromEvents(cfg: Config, client: PublicClient): Promise<RawProposal[]> {
  const event = getAbiItem({ abi: cfg.abis.DAOGovernor as Abi, name: "ProposalCreated" }) as any;
  const logs = await client.getLogs({
    address: cfg.governor,
    event,
    fromBlock: BigInt(cfg.deployments.deployStartBlock),
    toBlock: "latest",
  });
  return logs.map((log) => {
    const a = (log as any).args;
    return {
      proposalId: (a.proposalId as bigint).toString(),
      proposer: a.proposer as Address,
      targets: [...(a.targets as Address[])],
      values: (a.values as bigint[]).map((v) => v.toString()),
      calldatas: [...(a.calldatas as Hex[])],
      description: a.description as string,
      descriptionHash: "0x" as Hex, // filled by evidence step, which hashes the description itself
    };
  });
}

// Convenience path: proposals live under a "proposals" key next to chainId/governor metadata.
// Older files had them at the top level, so fall back to that; either way keep only entries with a targets array.
export function fetchFromFile(cfg: Config): RawProposal[] {
  const raw = JSON.parse(readFileSync(cfg.proposalsFile, "utf8")) as Record<string, any>;
  const data = (raw.proposals ?? raw) as Record<string, any>;
  return Object.entries(data)
    .filter(([, v]) => v && typeof v === "object" && Array.isArray(v.targets))
    .map(([key, v]) => ({ ...(v as RawProposal), label: (v as RawProposal).label ?? key }));
}

// Labels exist only in proposals.json; attach them (by proposalId) to event-sourced proposals for console output.
export function attachLabels(cfg: Config, proposals: RawProposal[]): RawProposal[] {
  let byId = new Map<string, string>();
  try {
    byId = new Map(fetchFromFile(cfg).map((p) => [p.proposalId, p.label ?? ""]));
  } catch {
    /* file optional */
  }
  return proposals.map((p) => ({ ...p, label: p.label ?? byId.get(p.proposalId) }));
}
