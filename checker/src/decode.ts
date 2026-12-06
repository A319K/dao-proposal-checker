import {
  decodeFunctionData,
  formatUnits,
  maxUint256,
  toFunctionSelector,
  toFunctionSignature,
  type Abi,
  type AbiFunction,
  type Hex,
  type PublicClient,
} from "viem";
import { labelFor, type Config, type RawProposal } from "./config";

export interface DecodedArg {
  raw: string;
  label?: string;
  formatted?: string;
}

export interface DecodedAction {
  index: number;
  target: string;
  targetName: string | null;
  value: string;
  valueFormatted?: string;
  supported: boolean;
  function: string | null;
  signature: string | null;
  selector: string | null;
  args: Record<string, DecodedArg>;
  calldata: Hex;
}

export interface Unsupported {
  index: number;
  reason: string;
}

export function formatAmount(raw: bigint, decimals: number, symbol: string): string {
  if (raw === maxUint256) return `unlimited (max uint256) ${symbol}`;
  const [int, frac] = formatUnits(raw, decimals).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${frac ? `${grouped}.${frac}` : grouped} ${symbol}`;
}

const stringify = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));

function annotateArg(cfg: Config, target: string, name: string, type: string, value: unknown): DecodedArg {
  if (type === "address") {
    return { raw: String(value), label: labelFor(cfg, String(value)) };
  }
  if (type === "bytes32") {
    const role = cfg.roleNames.get(String(value).toLowerCase());
    return role ? { raw: String(value), label: role } : { raw: String(value) };
  }
  if (type === "uint256") {
    const token = cfg.tokenByAddress.get(target.toLowerCase());
    // Only token amounts are formatted; other uint256 args (e.g. fee) stay raw.
    if (token && (name === "value" || name === "amount")) {
      return { raw: String(value), formatted: formatAmount(value as bigint, token.decimals, token.symbol) };
    }
  }
  return { raw: typeof value === "object" ? stringify(value) : String(value) };
}

export async function decodeProposal(
  cfg: Config,
  proposal: Pick<RawProposal, "targets" | "values" | "calldatas">,
  client?: PublicClient,
): Promise<{ actions: DecodedAction[]; unsupported: Unsupported[] }> {
  const actions: DecodedAction[] = [];
  const unsupported: Unsupported[] = [];

  for (let i = 0; i < proposal.targets.length; i++) {
    const target = proposal.targets[i];
    const calldata = proposal.calldatas[i];
    const value = BigInt(proposal.values[i] ?? "0");
    const reasons: string[] = [];

    const targetName = cfg.contractByAddress.get(target.toLowerCase()) ?? null;
    const abi = targetName ? cfg.abis[targetName] : undefined;
    const selector = calldata && calldata.length >= 10 ? (calldata.slice(0, 10).toLowerCase() as Hex) : null;

    let fn: string | null = null;
    let signature: string | null = null;
    let args: Record<string, DecodedArg> = {};

    if (!targetName) reasons.push(`unknown target ${target} (not in deployments.json)`);
    else if (!abi) reasons.push(`no ABI available for ${targetName}`);

    if (!selector) {
      reasons.push("empty or too-short calldata (no function selector)");
    } else if (abi) {
      const item = (abi as Abi).find(
        (x): x is AbiFunction => x.type === "function" && toFunctionSelector(x) === selector,
      );
      if (!item) {
        reasons.push(`unknown selector ${selector} for ${targetName}`);
      } else {
        try {
          const decoded = decodeFunctionData({ abi: [item], data: calldata });
          fn = item.name;
          signature = toFunctionSignature(item);
          const values = (decoded.args ?? []) as readonly unknown[];
          item.inputs.forEach((input, n) => {
            const name = input.name || `arg${n}`;
            args[name] = annotateArg(cfg, target, name, input.type, values[n]);
          });
        } catch (e) {
          reasons.push(`calldata does not decode as ${toFunctionSignature(item)}`);
        }
      }
    }

    if (client) {
      const code = await client.getCode({ address: target });
      if (!code || code === "0x") reasons.push(`target ${target} has no code`);
    }

    for (const reason of reasons) unsupported.push({ index: i, reason });
    actions.push({
      index: i,
      target,
      targetName,
      value: value.toString(),
      ...(value > 0n ? { valueFormatted: `${formatUnits(value, 18)} ETH` } : {}),
      supported: reasons.length === 0,
      function: fn,
      signature,
      selector,
      args,
      calldata,
    });
  }
  return { actions, unsupported };
}
