import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Abi, Address, Hex } from "viem";

// Every address, role id and decimal comes from Member 1's files. Nothing is typed in code.

export interface Deployments {
  chainId: number;
  deployStartBlock: number;
  accounts: Record<string, Address>;
  contracts: Record<string, Address>;
  roles: Record<string, Hex>;
  tokens: Record<string, { address: Address; decimals: number; symbol: string }>;
  treasury: { address: Address };
}

export interface RawProposal {
  proposalId: string;
  proposer: Address;
  targets: Address[];
  values: string[];
  calldatas: Hex[];
  description: string;
  descriptionHash: Hex;
  label?: string;
}

export interface Config {
  rpcUrl: string;
  deployments: Deployments;
  abis: Record<string, Abi>;
  // lowercase address -> contract name
  contractByAddress: Map<string, string>;
  // lowercase address -> account names (an address can have several, e.g. treasury)
  accountsByAddress: Map<string, string[]>;
  // lowercase role id -> role name
  roleNames: Map<string, string>;
  // lowercase token address -> token info
  tokenByAddress: Map<string, { symbol: string; decimals: number }>;
  timelock: Address;
  governor: Address;
  proposalsFile: string;
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function loadConfig(opts: { rpcUrl?: string; contractsDir?: string; abisDir?: string } = {}): Config {
  const contractsDir = opts.contractsDir ?? path.join(repoRoot, "contracts");
  const abisDir = opts.abisDir ?? path.join(repoRoot, "abis");
  const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));

  const deployments = readJson(path.join(contractsDir, "deployments.json")) as Deployments;

  const abis: Record<string, Abi> = {};
  for (const f of readdirSync(abisDir)) {
    if (f.endsWith(".json")) abis[f.replace(/\.json$/, "")] = readJson(path.join(abisDir, f));
  }

  const contractByAddress = new Map<string, string>();
  for (const [name, addr] of Object.entries(deployments.contracts)) contractByAddress.set(addr.toLowerCase(), name);

  const accountsByAddress = new Map<string, string[]>();
  for (const [name, addr] of Object.entries(deployments.accounts)) {
    const k = addr.toLowerCase();
    accountsByAddress.set(k, [...(accountsByAddress.get(k) ?? []), name]);
  }

  const roleNames = new Map<string, string>();
  for (const [name, id] of Object.entries(deployments.roles)) roleNames.set(id.toLowerCase(), name);

  const tokenByAddress = new Map<string, { symbol: string; decimals: number }>();
  for (const t of Object.values(deployments.tokens)) {
    tokenByAddress.set(t.address.toLowerCase(), { symbol: t.symbol, decimals: t.decimals });
  }

  return {
    rpcUrl: opts.rpcUrl ?? process.env.RPC_URL ?? "http://127.0.0.1:8545",
    deployments,
    abis,
    contractByAddress,
    accountsByAddress,
    roleNames,
    tokenByAddress,
    timelock: deployments.contracts.TimelockController,
    governor: deployments.contracts.DAOGovernor,
    proposalsFile: path.join(contractsDir, "proposals.json"),
  };
}

// Human label for any address: account name and/or contract name, else "unlabeled".
export function labelFor(cfg: Config, address: string): string {
  const k = address.toLowerCase();
  const parts = [...(cfg.accountsByAddress.get(k) ?? [])];
  const c = cfg.contractByAddress.get(k);
  if (c) parts.push(c);
  return parts.length ? parts.join(" / ") : "unlabeled";
}
