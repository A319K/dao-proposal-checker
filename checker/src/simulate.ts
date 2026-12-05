import {
  decodeErrorResult,
  isAddress,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { rpc } from "./chain";
import { labelFor, type Config, type RawProposal } from "./config";
import type { DecodedAction } from "./decode";

export interface Simulation {
  status: "success" | "reverted" | "not_run";
  revertedAtIndex: number | null;
  revertReason: string | null;
  executor: string;
  blockNumber: number | null;
  baseState: { source: "anvil snapshot"; snapshotTaken: boolean; revertedAfterwards: boolean };
  balanceChanges: unknown[];
  allowanceChanges: unknown[];
  roleChanges: unknown[];
  votingPowerChanges: unknown[];
  events: unknown[];
  note?: string;
}

const GAS_LIMIT = 15_000_000n;
const MIN_GAS_BALANCE = 10n ** 18n; // top up the executor only if it holds less than 1 ETH

const stringify = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

function revertReason(cfg: Config, e: any): string {
  const data = e?.walk?.((x: any) => typeof x?.data === "string" && x.data.startsWith("0x"))?.data as Hex | undefined;
  if (data && data !== "0x") {
    for (const abi of Object.values(cfg.abis)) {
      try {
        const d = decodeErrorResult({ abi, data });
        return `${d.errorName}(${(d.args ?? []).map((a) => String(a)).join(", ")})`;
      } catch {
        /* try next ABI */
      }
    }
    return `unrecognized revert data ${data}`;
  }
  return String(e?.shortMessage ?? e?.message ?? "reverted").split("\n")[0];
}

interface State {
  eth: Map<string, bigint>;
  tokens: Map<string, Map<string, bigint>>; // symbol -> address -> balance
  allowances: Map<string, bigint>; // `${symbol}|${spender}`
  roles: Map<string, boolean>; // `${contract}|${role}|${account}`
  votes: Map<string, bigint>; // `${symbol}|${account}`
}

function hasFn(cfg: Config, contract: string, fn: string): boolean {
  return !!(cfg.abis[contract] as Abi | undefined)?.some((x) => x.type === "function" && x.name === fn);
}

async function readState(cfg: Config, client: PublicClient, watch: Address[], blockNumber?: bigint): Promise<State> {
  const st: State = { eth: new Map(), tokens: new Map(), allowances: new Map(), roles: new Map(), votes: new Map() };
  const tasks: Promise<void>[] = [];
  const bn = blockNumber !== undefined ? { blockNumber } : {};
  const tokenContracts = Object.entries(cfg.deployments.tokens);

  for (const a of watch) {
    tasks.push(client.getBalance({ address: a, ...bn }).then((v) => void st.eth.set(a, v)));
  }
  for (const [symbol, t] of tokenContracts) {
    const abi = cfg.abis[cfg.contractByAddress.get(t.address.toLowerCase()) ?? ""] as Abi | undefined;
    if (!abi) continue;
    st.tokens.set(symbol, new Map());
    for (const a of watch) {
      tasks.push(
        client.readContract({ address: t.address, abi, functionName: "balanceOf", args: [a], ...bn }).then((v) => void st.tokens.get(symbol)!.set(a, v as bigint)),
      );
      if (a.toLowerCase() !== cfg.timelock.toLowerCase()) {
        tasks.push(
          client
            .readContract({ address: t.address, abi, functionName: "allowance", args: [cfg.timelock, a], ...bn })
            .then((v) => void st.allowances.set(`${symbol}|${a}`, v as bigint)),
        );
      }
      if (hasFn(cfg, cfg.contractByAddress.get(t.address.toLowerCase()) ?? "", "getVotes")) {
        tasks.push(
          client.readContract({ address: t.address, abi, functionName: "getVotes", args: [a], ...bn }).then((v) => void st.votes.set(`${symbol}|${a}`, v as bigint)),
        );
      }
    }
  }
  for (const [name, address] of Object.entries(cfg.deployments.contracts)) {
    if (!hasFn(cfg, name, "hasRole")) continue;
    for (const [roleName, roleId] of Object.entries(cfg.deployments.roles)) {
      for (const a of watch) {
        tasks.push(
          client
            .readContract({ address, abi: cfg.abis[name] as Abi, functionName: "hasRole", args: [roleId, a], ...bn })
            .then((v) => void st.roles.set(`${name}|${roleName}|${a}`, v as boolean))
            .catch(() => undefined), // a contract that lacks one of the roles simply reports no entry
        );
      }
    }
  }
  await Promise.all(tasks);
  return st;
}

export async function simulateProposal(
  cfg: Config,
  client: PublicClient,
  proposal: Pick<RawProposal, "proposer" | "targets" | "values" | "calldatas">,
  actions: DecodedAction[],
): Promise<Simulation> {
  const executor = cfg.timelock;
  const sim: Simulation = {
    status: "not_run",
    revertedAtIndex: null,
    revertReason: null,
    executor,
    blockNumber: null,
    baseState: { source: "anvil snapshot", snapshotTaken: false, revertedAfterwards: false },
    balanceChanges: [],
    allowanceChanges: [],
    roleChanges: [],
    votingPowerChanges: [],
    events: [],
  };

  const snapshotId = await rpc<string>(client, "evm_snapshot");
  sim.baseState.snapshotTaken = true;
  try {
    const base = await client.getBlockNumber();
    sim.blockNumber = Number(base);

    await rpc(client, "anvil_impersonateAccount", [executor]);
    if ((await client.getBalance({ address: executor })) < MIN_GAS_BALANCE) {
      await rpc(client, "anvil_setBalance", [executor, toHex(10n * 10n ** 18n)]);
      sim.note = "executor was topped up with ETH for gas";
    }

    const watch = new Map<string, Address>();
    const addWatch = (a: string) => {
      if (isAddress(a) && a.toLowerCase() !== zeroAddress && !watch.has(a.toLowerCase())) watch.set(a.toLowerCase(), a as Address);
    };
    addWatch(executor);
    addWatch(proposal.proposer);
    for (const act of actions) for (const arg of Object.values(act.args)) addWatch(arg.raw);

    const allAbi = Object.values(cfg.abis).flat() as Abi;
    const events: any[] = [];
    let failed = false;
    let gasCost = 0n;

    for (let i = 0; i < proposal.targets.length; i++) {
      const tx = { from: executor, to: proposal.targets[i], data: proposal.calldatas[i], value: toHex(BigInt(proposal.values[i] ?? "0")) };
      const hash = await rpc<Hex>(client, "eth_sendTransaction", [{ ...tx, gas: toHex(GAS_LIMIT) }]);
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 15_000 });
      gasCost += receipt.gasUsed * receipt.effectiveGasPrice;
      if (receipt.status === "reverted") {
        failed = true;
        sim.status = "reverted";
        sim.revertedAtIndex = i;
        try {
          await client.call({ account: executor, to: tx.to, data: tx.data, value: BigInt(proposal.values[i] ?? "0") });
          sim.revertReason = "reverted without a decodable reason";
        } catch (e) {
          sim.revertReason = revertReason(cfg, e);
        }
        break;
      }
      for (const log of receipt.logs) {
        const parsed = parseEventLogs({ abi: allAbi, logs: [log], strict: false })[0] as any;
        const contract = cfg.contractByAddress.get(log.address.toLowerCase()) ?? null;
        if (parsed?.eventName) {
          for (const v of Object.values(parsed.args ?? {})) if (typeof v === "string") addWatch(v);
          events.push({ callIndex: i, address: log.address, contract, event: parsed.eventName, args: stringify(parsed.args) });
        } else {
          events.push({ callIndex: i, address: log.address, contract, event: null, topics: log.topics, data: log.data });
        }
      }
    }

    if (failed) {
      // Atomic proposal: effects of earlier calls are discarded, so nothing is reported as changed.
      sim.note = "proposal is atomic: a call reverted, so no state changes or events from earlier calls are reported";
      return sim;
    }

    const addrs = [...watch.values()];
    const [before, after] = await Promise.all([readState(cfg, client, addrs, base), readState(cfg, client, addrs)]);
    // Gas is paid by whoever calls execute() in reality, not by the treasury, so it is not a proposal effect.
    after.eth.set(executor, after.eth.get(executor)! + gasCost);
    sim.status = "success";
    sim.events = events;

    const label = (a: string) => labelFor(cfg, a);
    for (const a of addrs) {
      const e0 = before.eth.get(a)!, e1 = after.eth.get(a)!;
      if (e0 !== e1) sim.balanceChanges.push({ account: a, label: label(a), token: "ETH", before: e0.toString(), after: e1.toString(), delta: (e1 - e0).toString() });
      for (const [symbol, m] of before.tokens) {
        const b0 = m.get(a)!, b1 = after.tokens.get(symbol)!.get(a)!;
        if (b0 !== b1) sim.balanceChanges.push({ account: a, label: label(a), token: symbol, before: b0.toString(), after: b1.toString(), delta: (b1 - b0).toString() });
      }
      for (const [k, v0] of before.votes) {
        const [symbol, acct] = k.split("|");
        if (acct !== a) continue;
        const v1 = after.votes.get(k)!;
        if (v0 !== v1) sim.votingPowerChanges.push({ account: a, label: label(a), token: symbol, before: v0.toString(), after: v1.toString(), delta: (v1 - v0).toString() });
      }
    }
    for (const [k, v0] of before.allowances) {
      const v1 = after.allowances.get(k)!;
      const [symbol, spender] = k.split("|");
      if (v0 !== v1) sim.allowanceChanges.push({ owner: executor, ownerLabel: label(executor), spender, spenderLabel: label(spender), token: symbol, before: v0.toString(), after: v1.toString() });
    }
    for (const [k, r0] of before.roles) {
      const r1 = after.roles.get(k);
      if (r1 === undefined || r0 === r1) continue;
      const [contract, role, account] = k.split("|");
      sim.roleChanges.push({ contract, role, roleId: cfg.deployments.roles[role], account, label: label(account), before: r0, after: r1, change: r1 ? "granted" : "revoked" });
    }
    return sim;
  } finally {
    try {
      await rpc(client, "anvil_stopImpersonatingAccount", [executor]);
      sim.baseState.revertedAfterwards = (await rpc<boolean>(client, "evm_revert", [snapshotId])) === true;
    } catch {
      sim.baseState.revertedAfterwards = false;
    }
  }
}
