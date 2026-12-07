import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  createWalletClient,
  defineChain,
  http,
  keccak256,
  stringToHex,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import type { Config } from "./config";

// Records each dashboard review on the ReviewManager contract (see contracts/REVIEW_MANAGER.md).
// Every stage is sent from the account that holds that stage's role, and every hash is
// keccak256 of the exact bytes of an artifact file saved under artifacts/.

// Anvil's public test mnemonic. Local chains only.
const DEFAULT_MNEMONIC = "test test test test test test test test test test test junk";

// Anvil account index for each role (matches reviewAgents in deployments.json).
const AGENT_INDEX = { coordinator: 0, analyzer: 6, checker: 7, explainer: 8, verifier: 9, humanReviewer: 2 } as const;
type Agent = keyof typeof AGENT_INDEX;

export interface ReviewState {
  reviewId: string;
  status: string; // enum name, e.g. "ANALYZED"
  verificationAttempts: number;
  hashes: { analysis: Hex; check: Hex; explanations: Hex[]; report: Hex; verification: Hex; finalReport: Hex };
}

export interface HistoryEntry {
  event: string;
  blockNumber: string;
  txHash: Hex;
  from?: string; // status names for StatusChanged
  to?: string;
  by?: Address;
  hash?: Hex;
  passed?: boolean;
  attempt?: number;
}

export interface OnchainResult {
  enabled: boolean;
  reviewId?: string;
  status?: string;
  note?: string; // why something was skipped
}

const ZERO = `0x${"0".repeat(64)}` as Hex;

export class ReviewRecorder {
  readonly enabled: boolean;
  private readonly address?: Address;
  private readonly abi?: Abi;
  private readonly statuses: string[];
  private readonly wallets = new Map<Agent, WalletClient>();

  constructor(
    private readonly cfg: Config,
    private readonly client: PublicClient,
    private readonly artifactsDir: string,
  ) {
    const d = cfg.deployments as any;
    this.address = d.contracts?.ReviewManager;
    this.abi = cfg.abis.ReviewManager;
    this.statuses = d.reviewStatuses ?? [];
    this.enabled = Boolean(this.address && this.abi && this.statuses.length) && process.env.ONCHAIN_REVIEW !== "off";
    if (!this.enabled) return;

    const chain = defineChain({
      id: d.chainId ?? 31337,
      name: "local",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [cfg.rpcUrl] } },
    });
    const mnemonic = process.env.REVIEW_MNEMONIC?.trim() || DEFAULT_MNEMONIC;
    for (const [agent, index] of Object.entries(AGENT_INDEX) as [Agent, number][]) {
      const account = mnemonicToAccount(mnemonic, { addressIndex: index });
      const expected = d.reviewAgents?.[agent];
      if (expected && expected.toLowerCase() !== account.address.toLowerCase()) {
        throw new Error(`${agent} account ${account.address} does not match deployments.json (${expected})`);
      }
      this.wallets.set(agent, createWalletClient({ account, chain, transport: http(cfg.rpcUrl) }));
    }
  }

  // Saves an artifact once and returns the keccak256 of the bytes on disk.
  saveArtifact(proposalId: string, reviewId: string, name: string, text: string): { file: string; hash: Hex } {
    const dir = path.join(this.artifactsDir, proposalId, `review-${reviewId}`);
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    writeFileSync(file, text);
    return { file, hash: keccak256(readFileSync(file)) };
  }

  private async send(agent: Agent, functionName: string, args: unknown[]) {
    const wallet = this.wallets.get(agent)!;
    const tx = await wallet.writeContract({
      address: this.address!,
      abi: this.abi!,
      functionName,
      args,
      account: wallet.account!,
      chain: wallet.chain,
    } as any);
    const receipt = await this.client.waitForTransactionReceipt({ hash: tx });
    if (receipt.status !== "success") throw new Error(`${functionName} reverted (${tx})`);
    return tx;
  }

  async latestReviewId(proposalId: string): Promise<bigint> {
    return (await this.client.readContract({
      address: this.address!,
      abi: this.abi!,
      functionName: "latestReviewFor",
      args: [BigInt(proposalId)],
    })) as bigint;
  }

  async getReview(reviewId: bigint | string): Promise<ReviewState> {
    const r = (await this.client.readContract({
      address: this.address!,
      abi: this.abi!,
      functionName: "getReview",
      args: [BigInt(reviewId)],
    })) as any;
    return {
      reviewId: String(reviewId),
      status: this.statuses[Number(r.status)] ?? String(r.status),
      verificationAttempts: Number(r.verificationAttempts),
      hashes: {
        analysis: r.analysisHash,
        check: r.checkHash,
        explanations: [...r.explanationHashes],
        report: r.reportHash,
        verification: r.verificationHash,
        finalReport: r.finalReportHash,
      },
    };
  }

  // Opens a review for this run, or explains why the run can't be recorded.
  // The contract allows one review per proposal: a run that crashed mid-pipeline is marked FAILED and
  // replaced by a linked re-review, but a finished review (PUBLISHED, NEEDS_REVIEW, ...) is kept as is.
  async openReview(proposalId: string): Promise<{ reviewId?: string; note?: string }> {
    const latest = await this.latestReviewId(proposalId);
    let previous = 0n;
    if (latest !== 0n) {
      const { status } = await this.getReview(latest);
      if (["CREATED", "ANALYZED", "CHECKED", "EXPLAINED"].includes(status)) {
        await this.send("coordinator", "reportFailure", [latest, BigInt(proposalId), stringToHex("STALE_RUN", { size: 32 }), ZERO]);
        previous = latest;
      } else if (status === "FAILED" || status === "CLOSED") {
        previous = latest;
      } else {
        return { note: `Already reviewed on chain: review #${latest} is ${status}. This run was not recorded again.` };
      }
    }
    await this.send("coordinator", "createReview", [BigInt(proposalId), previous]);
    return { reviewId: String(await this.latestReviewId(proposalId)) };
  }

  async submit(stage: "analysis" | "check" | "explanation", reviewId: string, proposalId: string, hash: Hex) {
    const [agent, fn] = {
      analysis: ["analyzer", "submitAnalysis"],
      check: ["checker", "submitCheck"],
      explanation: ["explainer", "submitExplanation"],
    }[stage] as [Agent, string];
    await this.send(agent, fn, [BigInt(reviewId), BigInt(proposalId), hash]);
  }

  async recordVerification(reviewId: string, proposalId: string, passed: boolean, reportHash: Hex, verificationHash: Hex) {
    await this.send("verifier", "recordVerification", [
      BigInt(reviewId),
      BigInt(proposalId),
      passed,
      passed ? reportHash : ZERO,
      verificationHash,
    ]);
  }

  async publish(reviewId: string) {
    await this.send("coordinator", "publish", [BigInt(reviewId)]);
  }

  async reportFailure(agent: Agent, reviewId: string, proposalId: string, reason: string) {
    await this.send(agent, "reportFailure", [BigInt(reviewId), BigInt(proposalId), stringToHex(reason, { size: 32 }), ZERO]);
  }

  // Every event this review emitted, oldest first: the public history.
  async history(reviewId: string): Promise<HistoryEntry[]> {
    // fetch all ReviewManager events and keep this review's (a local chain is small enough)
    const logs = (await this.client.getContractEvents({
      address: this.address!,
      abi: this.abi!,
      fromBlock: 0n,
    } as any)) as any[];
    return logs
      .filter((l) => String(l.args?.reviewId) === reviewId)
      .map((l) => {
        const a = l.args ?? {};
        const entry: HistoryEntry = { event: l.eventName, blockNumber: String(l.blockNumber), txHash: l.transactionHash };
        if (l.eventName === "StatusChanged") {
          entry.from = this.statuses[Number(a.from)];
          entry.to = this.statuses[Number(a.to)];
        }
        if (l.eventName === "ArtifactSubmitted") entry.to = this.statuses[Number(a.stage)];
        if (a.by) entry.by = a.by;
        if (a.hash) entry.hash = a.hash;
        if (l.eventName === "VerificationRecorded") {
          entry.passed = a.passed;
          entry.attempt = Number(a.attempt);
          entry.hash = a.passed ? a.reportHash : a.verificationHash;
        }
        return entry;
      });
  }
}
