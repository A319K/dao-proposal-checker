import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config";
import { analyzeProposal } from "../src/evidence";
import { generateExplanation } from "../src/explain";
import { fetchFromFile } from "../src/retrieve";
import { runRules } from "../src/rules";

const config = loadConfig();
const proposal = fetchFromFile(config).find(({ label }) => label === "BENIGN")!;
const evidence = await analyzeProposal(config, null, proposal, { simulate: false });
const analysis = { evidence, report: runRules(evidence, config) };
const summary = "The proposal would send treasury funds to account 5. The simulation did not run.";
const draft = {
  summary,
  claims: [
    {
      type: "transfer",
      token: "USDC",
      amount: evidence.decodedActions[0].args.value.raw,
      from: null,
      to: evidence.decodedActions[0].args.to.raw,
      role: null,
    },
  ],
  warningsMentioned: [],
  unsupportedDisclosed: false,
};

afterEach(() => vi.unstubAllGlobals());

function mockModelResponse(content: object, status = "completed") {
  const fetchMock = vi.fn(async (_url: string, _request: RequestInit) => Response.json({
    status,
    output: [{ type: "reasoning" }, { type: "message", content: [content] }],
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function explain() {
  return generateExplanation(config, analysis, "test-key", new AbortController().signal);
}

it("sends the analysis to GPT-6.2 Sol and returns the verified summary", async () => {
  const fetchMock = mockModelResponse({ type: "output_text", text: JSON.stringify(draft) });
  const result = await explain();

  expect(result).toEqual({ status: "VERIFIED", summary });
  const [url, request] = fetchMock.mock.calls[0];
  const body = JSON.parse(String(request.body));
  expect(url).toBe("https://api.openai.com/v1/responses");
  expect(body).toMatchObject({
    model: "gpt-6.2-sol",
    store: false,
    reasoning: { effort: "medium" },
    text: { format: { type: "json_schema", strict: true } },
  });
  expect(JSON.parse(body.input[1].content)).toEqual(analysis);
});

it("withholds a summary when the verifier rejects an ungrounded claim", async () => {
  mockModelResponse({ type: "output_text", text: JSON.stringify({
    ...draft,
    claims: [{ ...draft.claims[0], amount: "23456789123456789" }],
  }) });

  await expect(explain()).resolves.toEqual({ status: "NOT VERIFIED" });
});

it.each([
  { status: "completed", content: { type: "refusal", refusal: "Unable to generate output." } },
  { status: "incomplete", content: { type: "output_text", text: JSON.stringify(draft) } },
])("treats $status responses without a usable report as unavailable", async ({ status, content }) => {
  mockModelResponse(content, status);

  await expect(explain()).resolves.toEqual({ status: "unavailable" });
});
