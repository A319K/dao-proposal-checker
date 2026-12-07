import { createPublicClient, http, type PublicClient } from "viem";
import type { Config } from "./config";

export function makeClient(cfg: Config): PublicClient {
  // cacheTime: 0 so getBlockNumber() is always fresh. Simulations revert the chain to a snapshot,
  // so a cached block number from the previous proposal can point at a block that no longer exists.
  return createPublicClient({ transport: http(cfg.rpcUrl), pollingInterval: 100, cacheTime: 0 });
}

// Anvil-only methods (evm_snapshot, anvil_impersonateAccount, ...) are not in viem's typed RPC schema.
export async function rpc<T = unknown>(client: PublicClient, method: string, params: unknown[] = []): Promise<T> {
  return (await (client as any).request({ method, params })) as T;
}

export async function isChainUp(client: PublicClient): Promise<boolean> {
  try {
    await client.getBlockNumber();
    return true;
  } catch {
    return false;
  }
}
