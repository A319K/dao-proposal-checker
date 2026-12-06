import { formatUnits } from "viem";
import type { Config } from "../config";
import type { Evidence } from "../evidence";

export interface TokenInfo {
  symbol: string;
  decimals: number;
  address: string;
  totalSupply?: string;
}

export const same = (a: unknown, b: unknown) => String(a).toLowerCase() === String(b).toLowerCase();
export const big = (v: unknown) => BigInt(String(v));

export function tokenBySymbol(cfg: Config, symbol: string): TokenInfo | undefined {
  const tokens = Object.values(cfg.deployments.tokens as unknown as Record<string, TokenInfo>);
  const t = tokens.find((x) => x.symbol.toLowerCase() === String(symbol).toLowerCase());
  if (t) return t;
  if (String(symbol).toUpperCase() === "ETH") return { symbol: "ETH", decimals: 18, address: "" };
  return undefined;
}

// 1000000000000 + "USDC" -> "1,000,000 USDC"
export function fmt(cfg: Config, symbol: string, units: bigint): string {
  const d = tokenBySymbol(cfg, symbol)?.decimals ?? 18;
  const [whole, frac] = formatUnits(units, d).split(".");
  return `${BigInt(whole).toLocaleString("en-US")}${frac ? "." + frac : ""} ${symbol}`;
}

// Pointers to decoded actions that call one of `fns` on the given token.
export function actionPointers(ev: Evidence, cfg: Config, symbol: string, fns: string[]): string[] {
  const t = tokenBySymbol(cfg, symbol);
  return ev.decodedActions.flatMap((a, i) =>
    t && same(a.target, t.address) && fns.includes(String(a.function)) ? [`decodedActions[${i}]`] : [],
  );
}
