import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isChainUp, makeClient, rpc } from "./chain";
import { loadConfig, type RawProposal } from "./config";
import { analyzeProposal } from "./evidence";
import { generateExplanation, type Analysis } from "./explain";
import { fetchFromFile } from "./retrieve";
import { runRules } from "./rules";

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

let analysisQueue: Promise<unknown> = Promise.resolve();
let simulationPaused = false;
const pendingExplanations = new Map<string, Analysis>();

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
  const analysisId = apiKey ? randomUUID() : null;
  if (analysisId) {
    pendingExplanations.set(analysisId, analysis);
    if (pendingExplanations.size > 32) {
      const oldest = pendingExplanations.keys().next().value;
      if (oldest) pendingExplanations.delete(oldest);
    }
  }
  return sendJson(response, 200, { ...analysis, analysisId });
}

async function handleExplanation(request: IncomingMessage, response: ServerResponse) {
  const body = await readJson(request, response);
  if (!body) return;
  if (!apiKey) return sendJson(response, 503, { error: "OpenAI API key is not configured." });
  const { analysisId } = body;
  if (typeof analysisId !== "string") return sendJson(response, 400, { error: "Provide an analysis ID." });
  const analysis = pendingExplanations.get(analysisId);
  if (!analysis) return sendJson(response, 404, { error: "Analysis expired. Run the checks again." });

  // The server owns the evidence, and each analysis ID can start one model request.
  pendingExplanations.delete(analysisId);
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  const explanation = await generateExplanation(config, analysis, apiKey, controller.signal);
  if (!response.destroyed) sendJson(response, 200, explanation);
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
