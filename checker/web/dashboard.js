const form = document.querySelector("#checker");
const proposalPicker = document.querySelector("#proposal");
const loadError = document.querySelector("#load-error");
const loadMessage = document.querySelector("#load-message");
const retryButton = document.querySelector("#retry");
const runButton = document.querySelector("#run");
const runStatus = document.querySelector("#run-status");
const results = document.querySelector("#results");
const proposalDescription = document.querySelector("#proposal-description");
const analysisError = document.querySelector("#analysis-error");
const resultContent = document.querySelector("#result-content");
const analysisStatus = document.querySelector("#analysis-status");
const simulationStatus = document.querySelector("#simulation-status");
const coverageStatus = document.querySelector("#coverage-status");
const humanReview = document.querySelector("#human-review");
const coverageNotes = document.querySelector("#coverage-notes");
const findings = document.querySelector("#findings");
const resultDetails = document.querySelector("#result-details");
const decodedActions = document.querySelector("#decoded-actions");
const rawEvidence = document.querySelector("#raw-evidence");
const explanationMessage = document.querySelector("#explanation-message");
const onchainStatus = document.querySelector("#onchain-status");
const onchainHistory = document.querySelector("#onchain-history");

const simulationLabels = { success: "Succeeded", reverted: "Reverted", not_run: "Not run" };
const coverageLabels = { full: "Full", partial: "Partial", none: "None" };
const severityLabels = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
let explanationRequest;

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

async function request(url, { json, signal } = {}) {
  const options = json === undefined ? { signal } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(json),
    signal,
  };
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "The request failed.");
  return body;
}

function showLoadError(message) {
  proposalPicker.replaceChildren(new Option("No proposals available", ""));
  loadError.hidden = false;
  loadMessage.textContent = message;
}

async function loadProposals() {
  proposalPicker.replaceChildren(new Option("Loading proposals…", ""));
  loadError.hidden = true;
  try {
    const { proposals } = await request("/api/proposals");
    if (!proposals.length) {
      showLoadError("No preset proposals found.");
      return;
    }
    const defaultProposal = proposals.find((proposal) => proposal.label === "BENIGN") ?? proposals[0];
    proposalPicker.replaceChildren(...proposals.map(({ label, description, proposalId }) => new Option(label || description, proposalId)));
    proposalPicker.value = defaultProposal.proposalId;
    proposalPicker.disabled = false;
    runButton.disabled = false;
  } catch {
    showLoadError("Could not load preset proposals.");
  }
}

function renderFindings(warningItems) {
  const warnings = element("ul", "warning-list");
  for (const warning of warningItems) {
    const item = element("li", "warning");
    const heading = element("div", "warning-heading");
    const severity = element("span", "severity", severityLabels[warning.severity]);
    severity.dataset.tone = warning.severity;
    heading.append(element("h3", "warning-title", warning.title), severity);
    item.append(heading, element("p", "warning-message", warning.message));
    warnings.append(item);
  }
  return warnings;
}

function addActionField(fields, name, value, secondary) {
  const row = element("div", "action-field");
  const content = element("dd", "", value);
  if (secondary) content.append(element("code", "field-detail", secondary));
  row.append(element("dt", "", name), content);
  fields.append(row);
}

function renderActions(evidence) {
  if (!evidence.decodedActions.length) {
    return element("p", "empty-actions", "The proposal contains no calls.");
  }
  const actions = element("ol", "action-list");
  for (const action of evidence.decodedActions) {
    const item = element("li", "action");
    const heading = element("h4", "action-title");
    heading.append(element("span", "action-number", `Call ${action.index + 1}`));
    heading.append(element("code", "", action.function ?? action.selector ?? "Unknown call"));
    const fields = element("dl", "action-fields");
    addActionField(fields, "Target", action.targetName ?? action.target, action.targetName ? action.target : undefined);
    if (action.valueFormatted) addActionField(fields, "ETH value", action.valueFormatted);
    for (const [name, argument] of Object.entries(action.args)) {
      const value = argument.formatted ?? argument.label ?? argument.raw;
      addActionField(fields, name, value, value === argument.raw ? undefined : argument.raw);
    }
    item.append(heading, fields);
    for (const entry of evidence.unsupported.filter(({ index }) => index === action.index)) {
      item.append(element("p", "unsupported", entry.reason));
    }
    actions.append(item);
  }
  return actions;
}

function renderResults({ evidence, report }) {
  const simulation = evidence.simulation.status;
  const needsReview = report.coverage !== "full";
  simulationStatus.textContent = simulationLabels[simulation];
  simulationStatus.dataset.tone = simulation === "success" ? "neutral" : "caution";
  coverageStatus.textContent = coverageLabels[report.coverage];
  coverageStatus.dataset.tone = needsReview ? "caution" : "neutral";
  analysisStatus.hidden = false;
  coverageNotes.replaceChildren(...report.coverageNotes.map((note) => element("li", "", note)));
  humanReview.hidden = !needsReview;
  findings.hidden = needsReview && !report.warnings.length;
  findings.replaceChildren(report.warnings.length
    ? renderFindings(report.warnings)
    : element("p", "", "No defined concerns detected."));

  proposalDescription.textContent = evidence.description || "No written description.";
  decodedActions.replaceChildren(renderActions(evidence));
  rawEvidence.textContent = JSON.stringify(evidence, null, 2);
  analysisError.hidden = true;
  resultContent.hidden = false;
}

const short = (hash) => (hash ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : "");

function describeEvent(entry) {
  switch (entry.event) {
    case "ReviewCreated": return "Review opened by the coordinator";
    case "ArtifactSubmitted": return "Hash submitted";
    case "VerificationRecorded": return `Verification attempt ${entry.attempt} ${entry.passed ? "passed" : "failed"}`;
    case "ReviewFailed": return "Pipeline failure reported";
    case "ReviewResolved": return "Resolved by the human reviewer";
    case "StatusChanged": return "Published by the coordinator";
    default: return entry.event;
  }
}

// one line per transaction: what happened, the status it moved to, and any hash it committed
function groupByTransaction(history) {
  const steps = new Map();
  for (const entry of history) {
    const step = steps.get(entry.txHash) ?? { txHash: entry.txHash };
    if (entry.event === "StatusChanged") step.to = entry.to;
    else step.main = entry;
    steps.set(entry.txHash, step);
  }
  return [...steps.values()];
}

// shows the latest on-chain review of the proposal and its event history
async function loadOnchain(proposalId, note) {
  onchainHistory.replaceChildren();
  try {
    const data = await request(`/api/review?proposalId=${proposalId}`);
    if (!data.enabled) {
      onchainStatus.textContent = note ?? "Not recorded on chain (ReviewManager not deployed).";
      return;
    }
    if (data.error || !data.review) {
      onchainStatus.textContent = note ?? data.error ?? "No on-chain review yet.";
      return;
    }
    const { review, history } = data;
    onchainStatus.textContent = `Review #${review.reviewId}: ${review.status}` + (note ? ` (${note})` : "");
    onchainHistory.replaceChildren(...groupByTransaction(history).map((step) => {
      const entry = step.main ?? { event: "StatusChanged" };
      const item = element("li", "", describeEvent(entry) + (step.to ? ` → ${step.to}` : ""));
      if (entry.hash) item.append(" ", element("code", "", short(entry.hash)));
      item.append(" ", element("code", "", `tx ${short(step.txHash)}`));
      return item;
    }));
  } catch {
    onchainStatus.textContent = note ?? "Could not load the on-chain review.";
  }
}

async function loadExplanation(analysisId, proposalId) {
  if (!analysisId) {
    explanationMessage.textContent = "Set OPENAI_API_KEY in checker/.env and restart the dashboard to enable explanations.";
    return;
  }

  const unavailable = "Could not generate an explanation. Run the checks again to retry.";
  const controller = new AbortController();
  explanationRequest = controller;
  explanationMessage.textContent = "Generating explanation…";
  try {
    const explanation = await request("/api/explain", {
      json: { analysisId },
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    void loadOnchain(proposalId, explanation.onchain?.note);
    switch (explanation.status) {
      case "VERIFIED":
        explanationMessage.textContent = explanation.summary;
        break;
      case "NOT VERIFIED":
        explanationMessage.textContent = "The explanation failed verification. See Details for the checker's evidence.";
        break;
      default:
        explanationMessage.textContent = unavailable;
    }
  } catch {
    if (!controller.signal.aborted) explanationMessage.textContent = unavailable;
  } finally {
    if (explanationRequest === controller) explanationRequest = undefined;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const proposalId = proposalPicker.value;
  if (!proposalId || proposalPicker.disabled) return;

  proposalPicker.disabled = true;
  runButton.disabled = true;
  explanationRequest?.abort();
  results.hidden = true;
  runStatus.hidden = false;
  runStatus.textContent = "Running checks…";
  try {
    const analysis = await request("/api/analyze", { json: { proposalId } });
    renderResults(analysis);
    void loadOnchain(proposalId, analysis.onchain?.note);
    void loadExplanation(analysis.analysisId, proposalId);
  } catch (error) {
    analysisStatus.hidden = true;
    resultContent.hidden = true;
    analysisError.textContent = error.message;
    analysisError.hidden = false;
  } finally {
    runStatus.hidden = true;
    results.hidden = false;
    proposalPicker.disabled = false;
    runButton.disabled = false;
  }
});

proposalPicker.addEventListener("change", () => {
  explanationRequest?.abort();
  resultDetails.open = false;
  results.hidden = true;
});
const MEMBER_NAMES = { deployer: "Deployer", voterA: "Voter A", voterB: "Voter B", voterC: "Voter C", attacker: "Attacker", grantee: "Grantee" };
const ROLE_NAMES = { coordinator: "Coordinator", analyzer: "Analyzer", checker: "Rule checker", explainer: "Explainer", verifier: "Verifier", humanReviewer: "Human reviewer" };
const ROLE_ORDER = ["coordinator", "analyzer", "checker", "explainer", "verifier", "humanReviewer"];

function fillList(list, rows) {
  list.replaceChildren(...rows.flatMap(([term, value]) => [element("dt", "", term), element("dd", "", value)]));
}

// the DAO overview at the top: treasury, rules, members, proposal states and review roles
async function loadDao() {
  const status = document.querySelector("#dao-status");
  const content = document.querySelector("#dao-content");
  try {
    const dao = await request("/api/dao");
    const g = dao.governance;
    fillList(document.querySelector("#dao-treasury"), [
      ["USDC", dao.treasury.USDC], ["ETH", dao.treasury.ETH], ["GOV", dao.treasury.GOV],
    ]);
    fillList(document.querySelector("#dao-governance"), [
      ["Voting delay", `${g.votingDelayBlocks} block(s)`],
      ["Voting period", `${g.votingPeriodBlocks} blocks`],
      ["Quorum", `${(100 * g.quorumNumerator) / g.quorumDenominator}% of GOV`],
      ["Timelock delay", `${g.timelockMinDelaySeconds} s`],
      ["Proposals", Object.entries(dao.proposalStates).map(([s, n]) => `${n} ${s}`).join(", ")],
    ]);
    fillList(document.querySelector("#dao-members"), dao.members.map((m) => [
      MEMBER_NAMES[m.name] ?? m.name, `${m.votingPowerPct}%`,
    ]));
    const agents = [...dao.reviewAgents].sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));
    fillList(document.querySelector("#dao-reviewers"), agents.map((a) => [
      ROLE_NAMES[a.role] ?? a.role, a.account ? MEMBER_NAMES[a.account] ?? `Account ${a.account.replace("account ", "")}` : `${a.address.slice(0, 6)}…${a.address.slice(-4)}`,
    ]));
    status.hidden = true;
    content.hidden = false;
  } catch {
    status.textContent = "Could not load the DAO. Is Anvil running with the contracts deployed?";
  }
}

retryButton.addEventListener("click", loadProposals);
loadDao();
loadProposals();
