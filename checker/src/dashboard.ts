import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { formatUnits, type Abi, type Address } from "viem";
import { isChainUp, makeClient, rpc } from "./chain";
import { loadConfig, type RawProposal } from "./config";
import { analyzeProposal } from "./evidence";
import { explainDetailed, type Analysis, type ExplanationAttempt } from "./explain";
import { ReviewRecorder, type OnchainResult } from "./onchain";
import { fetchFromFile } from "./retrieve";
import { runRules } from "./rules";
import type { Failure } from "./verify/types";

const config = loadConfig();
const client = makeClient(config);
const apiKey = process.env.OPENAI_API_KEY?.trim();
const assets = new Map(
  [
    ["/", "index.html", "text/html"],
    ["/dashboard.css", "dashboard.css", "text/css"],
    ["/dashboard.js", "dashboard.js", "text/javascript"],
  ].map(([path, file, type]) => [path, { type, body: readFileSync(new URL(`../web/${file}`, import.meta.url)) }]),
);

const recorder = new ReviewRecorder(config, client, new URL("../artifacts", import.meta.url).pathname);

let analysisQueue: Promise<unknown> = Promise.resolve();
let simulationPaused = false;

// what the explanation step needs from the analysis step
interface PendingRun {
  analysis: Analysis;
  evidenceText: string; // the exact evidence bytes that were saved and hashed
  reviewId?: string; // undefined when this run isn't recorded on chain
  onchain: OnchainResult;
}
const pendingExplanations = new Map<string, PendingRun>();

// Simulations snapshot and revert the shared chain, so a review transaction sent during one would be wiped.
// Every chain write goes through the same queue as the simulations.
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = analysisQueue.then(task);
  analysisQueue = next.catch(() => undefined);
  return next;
}

const failureNote = (error: unknown) =>
  `On-chain recording failed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;

// analysis step on chain: open a review, then commit the evidence and the rule output
async function recordAnalysis(analysis: Analysis, evidenceText: string): Promise<{ reviewId?: string; onchain: OnchainResult }> {
  if (!recorder.enabled) return { onchain: { enabled: false, note: "ReviewManager not deployed; not recorded on chain." } };
  const proposalId = analysis.evidence.proposalId;
  try {
    return await serial(async () => {
      const { reviewId, note } = await recorder.openReview(proposalId);
      if (!reviewId) return { onchain: { enabled: true, note } };
      const evidence = recorder.saveArtifact(proposalId, reviewId, "evidence.json", evidenceText);
      await recorder.submit("analysis", reviewId, proposalId, evidence.hash);
      const warnings = recorder.saveArtifact(proposalId, reviewId, "warnings.json", JSON.stringify(analysis.report));
      await recorder.submit("check", reviewId, proposalId, warnings.hash);
      return { reviewId, onchain: { enabled: true, reviewId, status: "CHECKED" } };
    });
  } catch (error) {
    return { onchain: { enabled: true, note: failureNote(error) } };
  }
}

// explanation step: up to two attempts (the contract allows one correction), each saved, hashed and verified on chain
async function explainAndRecord(run: PendingRun, signal: AbortSignal): Promise<{ explanation: ExplanationAttempt; onchain: OnchainResult }> {
  const { analysis, evidenceText, reviewId } = run;
  const proposalId = analysis.evidence.proposalId;
  const onchain: OnchainResult = { ...run.onchain };
  let feedback: Failure[] | undefined;
  let explanation: ExplanationAttempt = { status: "unavailable" };

  for (let attempt = 1; attempt <= 2; attempt++) {
    explanation = await explainDetailed(config, analysis, apiKey!, signal, { evidenceText, feedback });
    if (signal.aborted) break;
    if (!reviewId || !onchain.reviewId) {
      if (explanation.status !== "NOT VERIFIED") break;
    } else {
      try {
        if (explanation.status === "unavailable") {
          await serial(() => recorder.reportFailure("explainer", reviewId, proposalId, "LLM_UNAVAILABLE"));
          onchain.status = "FAILED";
          break;
        }
        const reportText = JSON.stringify(explanation.report ?? { error: "model output could not be parsed", summary: explanation.summary ?? null });
        const verificationText = JSON.stringify(explanation.verification ?? { passed: false, status: "NOT VERIFIED", failures: [{ check: "report-parse", expected: "a JSON report", found: "unparseable model output" }] });
        const report = recorder.saveArtifact(proposalId, reviewId, `report-${attempt}.json`, reportText);
        const verification = recorder.saveArtifact(proposalId, reviewId, `verification-${attempt}.json`, verificationText);
        const passed = explanation.status === "VERIFIED";
        await serial(async () => {
          await recorder.submit("explanation", reviewId, proposalId, report.hash);
          await recorder.recordVerification(reviewId, proposalId, passed, report.hash, verification.hash);
          if (passed) await recorder.publish(reviewId);
        });
        onchain.status = passed ? "PUBLISHED" : attempt === 1 ? "CHECKED" : "NEEDS_REVIEW";
      } catch (error) {
        onchain.note = failureNote(error);
        break;
      }
    }
    if (explanation.status !== "NOT VERIFIED") break;
    // one retry, telling the model which checks failed
    feedback = explanation.verification?.failures ?? [{ check: "report-parse", expected: "a JSON report matching the schema", found: "unparseable output" }];
  }
  return { explanation, onchain };
}

function trackSimulationCleanup() {
  const cleanup = { snapshotTaken: false, revertedAfterwards: false, impersonationFailedToStop: false };
  const request = async ({ method, params }: { method: string; params?: unknown[] }) => {
    if (method === "anvil_stopImpersonatingAccount") {
      // Let the simulator reach evm_revert even when ending impersonation fails.
      const result = await rpc(client, method, params).catch(() => false);
      cleanup.impersonationFailedToStop = result !== null && result !== true;
      return result;
    }

    const result = await rpc(client, method, params);
    if (method === "evm_snapshot") cleanup.snapshotTaken = true;
    if (method === "evm_revert") cleanup.revertedAfterwards = result === true;
    return result;
  };

  return { connection: { ...client, request: request as typeof client.request }, cleanup };
}

function analyze(proposal: RawProposal): Promise<Analysis> {
  // The simulator snapshots and reverts one shared chain. Keep requests from overlapping.
  const next = analysisQueue.then(async () => {
    const simulate = !simulationPaused;
    const tracked = simulate && (await isChainUp(client)) ? trackSimulationCleanup() : null;
    const connection = tracked?.connection ?? null;
    const evidence = await analyzeProposal(config, connection, proposal, { simulate });
    if (!simulate) {
      evidence.errors.push("Simulation is paused because cleanup failed on a previous run.");
    }
    if (tracked) {
      const { impersonationFailedToStop, snapshotTaken, revertedAfterwards } = tracked.cleanup;
      if (impersonationFailedToStop) {
        evidence.errors.push("anvil_stopImpersonatingAccount failed: the timelock may still be impersonated");
      }
      const baseState = evidence.simulation.baseState;
      // A thrown simulation returns default snapshot metadata from the checker.
      if (snapshotTaken && !baseState.snapshotTaken) {
        baseState.snapshotTaken = true;
        baseState.revertedAfterwards = revertedAfterwards;
        if (!revertedAfterwards) evidence.errors.push("evm_revert failed: chain state may not be restored");
      }
      if (impersonationFailedToStop || (snapshotTaken && !revertedAfterwards)) simulationPaused = true;
    }

    return { evidence, report: runRules(evidence, config) };
  });
  analysisQueue = next.catch(() => undefined);
  return next;
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(json);
}

async function readJson(request: IncomingMessage, response: ServerResponse) {
  const contentType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    request.resume();
    return sendJson(response, 415, { error: "Send the request as JSON." });
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 1024) {
      request.resume();
      return sendJson(response, 413, { error: "The request is too large." });
    }
    chunks.push(chunk);
  }

  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return sendJson(response, 400, { error: "The request contains invalid JSON." });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return sendJson(response, 400, { error: "Send the request as a JSON object." });
  }
  return body as Record<string, unknown>;
}

async function handleAnalysis(request: IncomingMessage, response: ServerResponse) {
  const body = await readJson(request, response);
  if (!body) return;
  const { proposalId } = body;
  // Governor proposal IDs are uint256 values, so keep them as decimal strings.
  if (typeof proposalId !== "string" || !/^\d{1,78}$/.test(proposalId)) {
    return sendJson(response, 400, { error: "Provide a proposal ID as a decimal string." });
  }

  const proposal = fetchFromFile(config).find((item) => item.proposalId === proposalId);
  if (!proposal) return sendJson(response, 404, { error: "Preset proposal not found." });
  const analysis = await analyze(proposal);
  // save the evidence exactly as it will be hashed, then record the analysis step on chain
  const evidenceText = JSON.stringify(analysis.evidence);
  const { reviewId, onchain } = await recordAnalysis(analysis, evidenceText);
  const analysisId = apiKey ? randomUUID() : null;
  if (analysisId) {
    pendingExplanations.set(analysisId, { analysis, evidenceText, reviewId, onchain });
    if (pendingExplanations.size > 32) {
      const oldest = pendingExplanations.keys().next().value;
      if (oldest) pendingExplanations.delete(oldest);
    }
  }
  return sendJson(response, 200, { ...analysis, analysisId, onchain });
}

async function handleExplanation(request: IncomingMessage, response: ServerResponse) {
  const body = await readJson(request, response);
  if (!body) return;
  if (!apiKey) return sendJson(response, 503, { error: "OpenAI API key is not configured." });
  const { analysisId } = body;
  if (typeof analysisId !== "string") return sendJson(response, 400, { error: "Provide an analysis ID." });
  const run = pendingExplanations.get(analysisId);
  if (!run) return sendJson(response, 404, { error: "Analysis expired. Run the checks again." });

  // The server owns the evidence, and each analysis ID can start one model request.
  pendingExplanations.delete(analysisId);
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  const { explanation, onchain } = await explainAndRecord(run, controller.signal);
  const result = explanation.status === "VERIFIED"
    ? { status: explanation.status, summary: explanation.summary }
    : { status: explanation.status };
  if (!response.destroyed) sendJson(response, 200, { ...result, onchain });
}

// Proposal states in OpenZeppelin's Governor enum order.
const PROPOSAL_STATES = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];

// A read-only overview of the test DAO: treasury, governance settings, members' voting power,
// proposal states and who plays each review role. Runs in the simulation queue so it never
// reads a chain that a simulation has temporarily changed.
async function daoOverview() {
  const d = config.deployments as any;
  const read = (address: Address, abi: Abi, functionName: string, args: unknown[] = []) =>
    client.readContract({ address, abi, functionName, args } as any) as Promise<bigint>;
  const gov = d.tokens.GOV, usdc = d.tokens.USDC;
  const fmt = (value: bigint, decimals: number) => Number(formatUnits(value, decimals)).toLocaleString("en-US");

  return serial(async () => {
    const treasury = d.accounts.treasury as Address;
    const treasuryBalances = {
      USDC: fmt(await read(usdc.address, config.abis.MockUSDC, "balanceOf", [treasury]), usdc.decimals),
      ETH: fmt(await client.getBalance({ address: treasury }), 18),
      GOV: fmt(await read(gov.address, config.abis.GovToken, "balanceOf", [treasury]), gov.decimals),
    };

    const supply = BigInt(gov.totalSupply);
    const members = [];
    for (const [name, address] of Object.entries(d.accounts) as [string, Address][]) {
      if (name === "treasury") continue;
      const balance = await read(gov.address, config.abis.GovToken, "balanceOf", [address]);
      const votes = await read(gov.address, config.abis.GovToken, "getVotes", [address]);
      members.push({
        name,
        address,
        gov: fmt(balance, gov.decimals),
        votingPowerPct: supply ? Number((votes * 10000n) / supply) / 100 : 0,
      });
    }

    const counts: Record<string, number> = {};
    for (const p of fetchFromFile(config)) {
      const state = await read(d.contracts.DAOGovernor, config.abis.DAOGovernor, "state", [BigInt(p.proposalId)]);
      const name = PROPOSAL_STATES[Number(state)] ?? String(state);
      counts[name] = (counts[name] ?? 0) + 1;
    }

    const roleOf = Object.fromEntries(Object.entries(d.reviewAgents ?? {}).map(([role, a]) => [String(a).toLowerCase(), role]));
    // the pipeline agents use anvil accounts 6-9, which aren't named in deployments.accounts
    const agentIndex: Record<string, number> = { analyzer: 6, checker: 7, explainer: 8, verifier: 9 };
    const reviewAgents = Object.entries(d.reviewAgents ?? {}).map(([role, address]) => ({
      role,
      address,
      account:
        Object.entries(d.accounts).find(([, a]) => String(a).toLowerCase() === String(address).toLowerCase())?.[0] ??
        (role in agentIndex ? `account ${agentIndex[role]}` : undefined),
    }));

    return {
      contracts: { governor: d.contracts.DAOGovernor, treasury, reviewManager: d.contracts.ReviewManager ?? null },
      treasury: treasuryBalances,
      governance: d.governance,
      members: members.sort((a, b) => b.votingPowerPct - a.votingPowerPct).map((m) => ({ ...m, reviewRole: roleOf[m.address.toLowerCase()] ?? null })),
      proposalStates: counts,
      reviewAgents,
    };
  });
}

// the latest on-chain review of a proposal plus its event history
async function handleReview(request: IncomingMessage, response: ServerResponse) {
  const proposalId = new URL(request.url ?? "/", "http://localhost").searchParams.get("proposalId") ?? "";
  if (!/^\d{1,78}$/.test(proposalId)) return sendJson(response, 400, { error: "Provide a proposal ID as a decimal string." });
  if (!recorder.enabled) return sendJson(response, 200, { enabled: false });
  try {
    // reads only: the ReviewManager isn't touched by simulations, so these don't need the queue
    const latest = await recorder.latestReviewId(proposalId);
    if (latest === 0n) return sendJson(response, 200, { enabled: true, review: null });
    const review = await recorder.getReview(latest);
    const history = await recorder.history(String(latest));
    return sendJson(response, 200, { enabled: true, review, history });
  } catch (error) {
    return sendJson(response, 200, { enabled: true, error: failureNote(error) });
  }
}

async function handleRequest(request: IncomingMessage, response: ServerResponse) {
  const hostname = request.headers.host?.split(":")[0].toLowerCase();
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    return sendJson(response, 403, { error: "Open this dashboard on localhost." });
  }
  const path = request.url?.split("?")[0] ?? "/";
  const asset = assets.get(path);
  if (request.method === "GET" && asset) {
    response.writeHead(200, { "Content-Type": `${asset.type}; charset=utf-8`, "Cache-Control": "no-cache" });
    response.end(asset.body);
    return;
  }
  if (request.method === "GET" && path === "/api/proposals") {
    const proposals = fetchFromFile(config).map(({ proposalId, label, description }) => ({ proposalId, label, description }));
    return sendJson(response, 200, { proposals });
  }
  if (request.method === "POST" && path === "/api/analyze") {
    return handleAnalysis(request, response);
  }
  if (request.method === "POST" && path === "/api/explain") {
    return handleExplanation(request, response);
  }
  if (request.method === "GET" && path === "/api/dao") {
    try {
      return sendJson(response, 200, await daoOverview());
    } catch (error) {
      return sendJson(response, 503, { error: error instanceof Error ? error.message.split("\n")[0] : String(error) });
    }
  }
  if (request.method === "GET" && path === "/api/review") {
    return handleReview(request, response);
  }
  sendJson(response, 404, { error: "Page not found." });
}

const port = Number(process.env.PORT ?? "3000");
const server = createServer(async (request, response) => {
  try {
    await handleRequest(request, response);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) sendJson(response, 500, { error: "The checker failed. Try again." });
    else response.end();
  }
});

server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  if (address && typeof address === "object") console.log(`Dashboard: http://127.0.0.1:${address.port}`);
});
