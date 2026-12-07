# ReviewManager: interface for the pipeline

The ReviewManager (`contracts/src/ReviewManager.sol`) records each proposal review on chain. It enforces **who** may submit each stage (roles) and **in which order** (a status machine), stores a **hash of every stage's result** (written once), and keeps a **public history** through events.

It does **not** check whether the analysis is correct. The off-chain verifier does that. The contract proves who submitted what, and when.

Addresses, role IDs, agent accounts and enum orders are all in `contracts/deployments.json`. The ABI is `abis/ReviewManager.json`. Never hardcode them.

- `contracts.ReviewManager`: the contract address (`0x0B306BF915C4d645ff596e518fAf3F9669b97016` on a fresh Anvil + `Deploy.s.sol`)
- `reviewAgents`: which account plays each role
- `reviewStatuses` / `reviewResolutions`: enum names in order (index = on-chain number)
- `roles`: role name to bytes32 ID

## Who does what

All accounts are Anvil's default test mnemonic (`test test test test test test test test test test test junk`).

| Role | Account | Address | Calls |
|---|---|---|---|
| COORDINATOR | 0 (deployer) | `0xf39F…2266` | `createReview`, `publish` |
| ANALYZER | 6 | `0x976E…0aa9` | `submitAnalysis` |
| CHECKER | 7 | `0x14dC…9955` | `submitCheck` |
| EXPLAINER | 8 | `0x2361…1E8f` | `submitExplanation` |
| VERIFIER | 9 | `0xa0Ee…9720` | `recordVerification` |
| HUMAN_REVIEWER | 2 (voterB) | `0x3C44…93BC` | `resolve` |

The deployer also holds `DEFAULT_ADMIN_ROLE`, so agent accounts can be swapped with `grantRole` / `revokeRole`.

## Status flow

```
createReview ──> CREATED ──submitAnalysis──> ANALYZED ──submitCheck──> CHECKED ──submitExplanation──> EXPLAINED
                                                                          ^                             │
                                                                          │  1st failed verification    │ recordVerification
                                                                          └─────────────────────────────┤
                                                                                                        ├─ passed ──> VERIFIED ──publish──> PUBLISHED
                                                                                                        └─ 2nd fail ─> NEEDS_REVIEW

reportFailure (from CREATED / ANALYZED / CHECKED / EXPLAINED) ──> FAILED
resolve (from NEEDS_REVIEW or FAILED): ACCEPTED_CORRECTED ──> PUBLISHED, anything else ──> CLOSED
re-review: createReview(proposalId, previousReviewId) once the latest review is CLOSED or FAILED
```

**Enums** (the index is the number the contract returns):

| # | Status | | # | Resolution |
|---|---|---|---|---|
| 0 | NONE | | 0 | NONE |
| 1 | CREATED | | 1 | ACCEPTED_CORRECTED |
| 2 | ANALYZED | | 2 | UNRESOLVED |
| 3 | CHECKED | | 3 | OUT_OF_COVERAGE |
| 4 | EXPLAINED | | 4 | REANALYSIS_REQUESTED |
| 5 | VERIFIED | | | |
| 6 | PUBLISHED | | | |
| 7 | NEEDS_REVIEW | | | |
| 8 | FAILED | | | |
| 9 | CLOSED | | | |

## Which file each hash commits to

Every hash is `keccak256` of the **exact bytes of the file as written to disk**. Write the file once, then hash those bytes. Never re-serialize the JSON before hashing, or the hash won't match the file.

| Call | Hash | File |
|---|---|---|
| `submitAnalysis` | `hash` | `evidence/<proposalId>.json` (decoder + simulator output) |
| `submitCheck` | `hash` | `warnings/<proposalId>.json` (rule output) |
| `submitExplanation` | `hash` | the LLM report for this attempt |
| `recordVerification` | `reportHash` | the report that passed (required only when `passed`) |
| `recordVerification` | `verificationHash` | the verifier's result file (always required) |
| `reportFailure` | `evidenceHash` | optional, e.g. an error log; `0x00…00` if none |
| `resolve` | `noteHash` / `correctedReportHash` | the reviewer's note (optional) / the corrected report (required for ACCEPTED_CORRECTED) |

With viem: `keccak256(readFileSync(path))`.

## Functions

Every pipeline call takes both `reviewId` and `proposalId`. The contract rejects a mismatch, so results can't be filed under the wrong proposal.

### `createReview(uint256 proposalId, uint256 previousReviewId) → uint256 reviewId`
- **Caller:** COORDINATOR
- **Status:** none → CREATED
- Calls `governor.state(proposalId)`, so a proposal that doesn't exist reverts (`GovernorNonexistentProposal`).
- **Only one review per proposal at a time.** For a first review pass `previousReviewId = 0`; if a review already exists this reverts `ReviewAlreadyExists`.
- For a re-review, `previousReviewId` must be the latest review of the same proposal and be CLOSED or FAILED, otherwise `InvalidPreviousReview`.
- Review IDs start at 1. Read the new ID from the `ReviewCreated` event or `latestReviewFor(proposalId)`.

### `submitAnalysis(uint256 reviewId, uint256 proposalId, bytes32 hash)`
- **Caller:** ANALYZER. **Status:** CREATED → ANALYZED. Stores `analysisHash`.

### `submitCheck(uint256 reviewId, uint256 proposalId, bytes32 hash)`
- **Caller:** CHECKER. **Status:** ANALYZED → CHECKED. Stores `checkHash`.

### `submitExplanation(uint256 reviewId, uint256 proposalId, bytes32 hash)`
- **Caller:** EXPLAINER. **Status:** CHECKED → EXPLAINED.
- Appends to `explanationHashes`. Every attempt is kept, in order.

### `recordVerification(uint256 reviewId, uint256 proposalId, bool passed, bytes32 reportHash, bytes32 verificationHash)`
- **Caller:** VERIFIER. **Status:** must be EXPLAINED.
- Reverts `MissingEvidence` unless the analysis hash, the check hash and at least one explanation exist.
- `verificationHash` is always required; `reportHash` only when `passed` (otherwise `ZeroHash`).
- **passed** → VERIFIED (stores both hashes)
- **failed, 1st attempt** → back to CHECKED: submit one corrected explanation, then verify again
- **failed, 2nd attempt** → NEEDS_REVIEW (a human takes over)

### `publish(uint256 reviewId)`
- **Caller:** COORDINATOR. **Status:** VERIFIED → PUBLISHED. Sets `finalReportHash = reportHash`.

### `reportFailure(uint256 reviewId, uint256 proposalId, bytes32 reasonCode, bytes32 evidenceHash)`
- **Caller:** the role responsible for the next stage (CREATED → ANALYZER, ANALYZED → CHECKER, CHECKED → EXPLAINER, EXPLAINED → VERIFIER), or COORDINATOR.
- **Status:** CREATED / ANALYZED / CHECKED / EXPLAINED → FAILED.
- **For infrastructure problems only** (RPC down, tool crashed, LLM API unavailable). A proposal whose simulation reverts is normal evidence: submit it with `submitAnalysis`.
- `reasonCode` is required: a short label packed into bytes32, e.g. `stringToHex("LLM_UNAVAILABLE", { size: 32 })` in viem.

### `resolve(uint256 reviewId, Resolution outcome, bytes32 noteHash, bytes32 correctedReportHash)`
- **Caller:** HUMAN_REVIEWER. **Status:** must be NEEDS_REVIEW or FAILED.
- `ACCEPTED_CORRECTED` (needs `correctedReportHash`) → PUBLISHED with `finalReportHash = correctedReportHash`
- `UNRESOLVED`, `OUT_OF_COVERAGE`, `REANALYSIS_REQUESTED` → CLOSED. For reanalysis, the coordinator then calls `createReview(proposalId, thisReviewId)`.
- `NONE` reverts `InvalidOutcome`.

### Views
- `getReview(uint256 reviewId) → Review`: the full record (reverts `UnknownReview` for an unknown ID)
- `getReviewsForProposal(uint256 proposalId) → uint256[]`: every review of a proposal, oldest first
- `latestReviewFor(uint256 proposalId) → uint256`: newest review, or 0 if none
- `reviewCount() → uint256`

`Review` fields, in order: `proposalId, previousReviewId, status, resolution, analysisHash, checkHash, explanationHashes[], verificationAttempts, reportHash, verificationHash, finalReportHash, createdAt, updatedAt`.

## Events (the public history)

| Event | When |
|---|---|
| `ReviewCreated(reviewId, proposalId, previousReviewId, by)` | `createReview` |
| `ArtifactSubmitted(reviewId, stage, hash, by)` | analysis / check / explanation; `stage` = the status the review moved into |
| `VerificationRecorded(reviewId, passed, attempt, reportHash, verificationHash, by)` | every verification, passed or not |
| `StatusChanged(reviewId, from, to)` | **every** status change (one internal helper emits it) |
| `ReviewFailed(reviewId, atStatus, reasonCode, evidenceHash, by)` | `reportFailure` |
| `ReviewResolved(reviewId, outcome, noteHash, correctedReportHash, by)` | `resolve` |

For the dashboard's "review history", read `StatusChanged` (plus the others for detail) filtered by `reviewId`, which is indexed.

## Errors

| Error | Meaning |
|---|---|
| `AccessControlUnauthorizedAccount(account, role)` | wrong account for this call (from OpenZeppelin) |
| `UnknownReview(reviewId)` | no such review |
| `WrongProposal(reviewId, expected, given)` | `proposalId` doesn't match the review |
| `InvalidStatus(current, expected)` | stage out of order or submitted twice |
| `ZeroHash()` | a required hash or reason code is zero |
| `MissingEvidence(reviewId)` | verifying without the earlier hashes |
| `ReviewAlreadyExists(proposalId, latestReviewId)` | second review without linking the latest one |
| `InvalidPreviousReview(previousReviewId)` | bad re-review link |
| `CannotFailFromStatus(current)` | `reportFailure` when the review isn't mid-pipeline |
| `NotAllowedToReportFailure(account, current)` | wrong account for `reportFailure` |
| `CannotResolveFromStatus(current)` | `resolve` when not NEEDS_REVIEW or FAILED |
| `InvalidOutcome()` | `resolve` with NONE |
| `GovernorNonexistentProposal(proposalId)` | `createReview` for a proposal the governor doesn't know |

## Calling it from TypeScript (viem)

```ts
import { createWalletClient, http, keccak256 } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { readFileSync } from "node:fs";

const MNEMONIC = "test test test test test test test test test test test junk";
const deployments = JSON.parse(readFileSync("../contracts/deployments.json", "utf8"));
const abi = JSON.parse(readFileSync("../abis/ReviewManager.json", "utf8"));
const address = deployments.contracts.ReviewManager;

// one wallet per role, by anvil account index
const wallet = (index: number) =>
  createWalletClient({ account: mnemonicToAccount(MNEMONIC, { addressIndex: index }), chain: foundry, transport: http() });

const analyzer = wallet(6);
const evidenceHash = keccak256(readFileSync(`evidence/${proposalId}.json`)); // exact file bytes

await analyzer.writeContract({
  address, abi, functionName: "submitAnalysis",
  args: [reviewId, BigInt(proposalId), evidenceHash],
});
```

Wait for each transaction's receipt before sending the next stage, since the next call depends on the new status. To see the whole flow end to end, run `contracts/script/demo-review.sh` after a fresh Anvil, Deploy, Proposals and `cast rpc anvil_mine 2`.

These are Anvil's public test keys: local use only.
