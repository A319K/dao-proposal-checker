import { parseUnits } from "viem";
import type { Config } from "../config";
import { tokenBySymbol, type TokenInfo } from "./util";

export interface StatedAmount {
  symbol: string;
  units: bigint; // base units, e.g. 5,000 USDC -> 5000000000n
  text: string; // exactly what the description said
}

const MULT: Record<string, bigint> = { k: 1000n, thousand: 1000n, m: 1000000n, million: 1000000n };

// Deterministic parser (no LLM): "5,000 USDC", "5k USDC", "1.5 million GOV", "2 ETH".
export function parseAmounts(description: string, cfg: Config): StatedAmount[] {
  const tokens = Object.values(cfg.deployments.tokens as unknown as Record<string, TokenInfo>);
  const symbols = [...new Set([...tokens.map((t) => t.symbol), "ETH"])];
  const re = new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s*(thousand|million|k|m)?\\s*(${symbols.join("|")})\\b`, "gi");
  const out: StatedAmount[] = [];
  for (const m of description.matchAll(re)) {
    const tok = tokenBySymbol(cfg, m[3]);
    if (!tok) continue;
    try {
      const base = parseUnits(m[1].replace(/,/g, ""), tok.decimals);
      out.push({ symbol: tok.symbol, units: base * (m[2] ? MULT[m[2].toLowerCase()] : 1n), text: m[0].trim() });
    } catch {
      /* unparseable number: skip it rather than guess */
    }
  }
  return out;
}
