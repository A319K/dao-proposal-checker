import { readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { keccak256 } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isChainUp, makeClient, rpc } from "../src/chain";
import { loadConfig } from "../src/config";
import { ReviewRecorder } from "../src/onchain";
import { fetchFromFile } from "../src/retrieve";

const cfg = loadConfig();
const client = makeClient(cfg);
const up = await isChainUp(client);
const artifacts = path.join(os.tmpdir(), `review-artifacts-${process.pid}`);

describe.skipIf(!up || !(cfg.deployments as any).contracts.ReviewManager)("ReviewRecorder (needs Anvil + ReviewManager)", () => {
  const recorder = new ReviewRecorder(cfg, client, artifacts);
  let snapshot: string;
  let fresh: string[] = []; // proposals with no review yet (the dashboard may already have reviewed some)

  // every test's reviews are thrown away afterwards so the suite can be rerun on the same chain
  beforeAll(async () => {
    snapshot = await rpc<string>(client, "evm_snapshot");
    for (const p of fetchFromFile(cfg)) if ((await recorder.latestReviewId(p.proposalId)) === 0n) fresh.push(p.proposalId);
  });
  afterAll(async () => {
    await rpc(client, "evm_revert", [snapshot]);
    rmSync(artifacts, { recursive: true, force: true });
  });

  it("records a full review and hashes the exact artifact bytes", async () => {
    const proposalId = fresh[0];
    const { reviewId } = await recorder.openReview(proposalId);
    expect(reviewId).toBeDefined();

    const evidence = recorder.saveArtifact(proposalId, reviewId!, "evidence.json", '{"a":1}');
    expect(evidence.hash).toBe(keccak256(readFileSync(evidence.file)));
    await recorder.submit("analysis", reviewId!, proposalId, evidence.hash);
    await recorder.submit("check", reviewId!, proposalId, recorder.saveArtifact(proposalId, reviewId!, "warnings.json", "[]").hash);
    const report = recorder.saveArtifact(proposalId, reviewId!, "report-1.json", '{"summary":"x"}');
    await recorder.submit("explanation", reviewId!, proposalId, report.hash);
    const verification = recorder.saveArtifact(proposalId, reviewId!, "verification-1.json", '{"passed":true}');
    await recorder.recordVerification(reviewId!, proposalId, true, report.hash, verification.hash);
    await recorder.publish(reviewId!);

    const review = await recorder.getReview(reviewId!);
    expect(review.status).toBe("PUBLISHED");
    expect(review.hashes.analysis).toBe(evidence.hash);
    expect(review.hashes.finalReport).toBe(report.hash);

    const statuses = (await recorder.history(reviewId!)).filter((e) => e.event === "StatusChanged").map((e) => e.to);
    expect(statuses).toEqual(["CREATED", "ANALYZED", "CHECKED", "EXPLAINED", "VERIFIED", "PUBLISHED"]);
  });

  it("does not re-record a proposal whose review is already published", async () => {
    const { reviewId, note } = await recorder.openReview(fresh[0]);
    expect(reviewId).toBeUndefined();
    expect(note).toMatch(/PUBLISHED/);
  });

  it("marks an abandoned run FAILED and links a new review to it", async () => {
    const proposalId = fresh[1];
    const first = await recorder.openReview(proposalId);
    const second = await recorder.openReview(proposalId);
    expect((await recorder.getReview(first.reviewId!)).status).toBe("FAILED");
    expect((await recorder.getReview(second.reviewId!)).status).toBe("CREATED");
  });
});
