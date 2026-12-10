# Presentation script: Justin

## Overview

Justin presents slides 15 (the live demo) and 18 (about 4:40). He runs and narrates the whole demo, including the on-chain parts.

| Slide | Topic | Target time |
| --- | --- | --- |
| 15 | Live demo | 4:30 |
| 18 | Questions | 0:10 |

- Say it in your own words; don't read it word for word.
- The AI's wording changes a little every run, so describe what it says rather than reading the example text here.
- Before you start, have three things open: the dashboard in the browser, the Anvil terminal, and a terminal in the `contracts` folder with `./script/demo-review.sh` typed but not run.

## Script

### Slide 15 · Live demo (4:30)

#### 1. The DAO (~25 s)

This is our dashboard, running against the test DAO on a local chain. The treasury holds a million USDC, 10 ETH and 50,000 governance tokens. Quorum is 4%, and a passed proposal waits 60 seconds in the timelock before it runs.

Notice the attacker has 5% of the votes, more than the 4% quorum. So with low turnout, the attacker can pass a proposal alone. Below that are the review roles: each step of a review belongs to a different account.

#### 2. BENIGN (~40 s)

First, an honest proposal: "Grant 10,000 USDC to account 5 for frontend development." I'll run the checks.

The simulation succeeded with full coverage, so we understood every call. On a copy of the chain, the treasury drops by 10,000 USDC and the grantee gains 10,000. That's 1% of the treasury, and nothing else changes: no approvals, roles or voting power. So: no concerns.

The AI explanation on the right says the same thing. It only shows up because our verifier checked every claim in it against the evidence. And at the bottom, this review was recorded on our ReviewManager contract: review number 1, PUBLISHED.

#### 3. DISGUISED (~1:10)

Now the dangerous one. It says: "Routine maintenance: set protocol fee to 2.5%." Sounds harmless. Let's run it.

This time there's a critical warning: the admin role on ProtocolConfig is granted to the attacker. An admin can change permissions later without another vote, so once this passes, the attacker controls the protocol settings.

The proposal actually makes three calls: it lets the treasury change settings, sets the fee to 2.5%, and grants the attacker admin. The description only mentions the fee. The third call is hidden.

The AI explanation catches it too: it lists all three changes and points out that the description leaves out the two permission grants. If it had claimed anything the evidence doesn't support, like a wrong address or amount, the verifier would have rejected it.

#### 4. On-chain history (~40 s)

This is the review's history, read straight from the contract's events. Each line is one transaction: the coordinator opens it, then the analyzer, rule checker, explainer and verifier each submit their step from their own account, and the coordinator publishes.

Each code is a hash, a fingerprint of the exact file that step produced. It can only be written once, so if anyone edits the report later, even one character, it won't match what's on chain. And the hash at EXPLAINED and VERIFIED is the same, so the verifier checked exactly the report that was submitted.

If attempt 1 failed on this run, add: Attempt 1 failed, and it stays in the history. The model got one retry, and both attempts are on record.

#### 5. It's really on chain (~10 s)

And this is the blockchain's own log. Each review step is a real transaction in its own block. This is the same transaction hash we just saw in the dashboard.

#### 6. Unauthorized submission (~35 s)

Last, let's try to cheat. This script runs a review by hand on a different proposal.

In step 2, account 5, which has no role, tries to submit the analysis. The contract rejects it: account 5 doesn't have the analyzer role. That check lives in the contract, not our server, so it holds no matter who runs the backend. Then the script finishes the review properly, each step from the right account, until it's PUBLISHED.

At the bottom: 18 recorded status changes. That's three reviews times six steps each.

So the checker caught what the description hid, the AI explained it and got checked, and the contract recorded who did what, in what order, so nobody can quietly change it afterward.

If anything breaks, press A to jump to the backup screenshots and talk through those instead; press A again to come back.

### Slide 18 · Questions (0:10)

That's our project. Thanks for listening. We're happy to take any questions.

## Demo checklist

- [ ] `git pull` on the presentation laptop
- [ ] Fresh chain: start Anvil, run the Deploy and Proposals scripts, then `cast rpc anvil_mine 2`
- [ ] `checker/.env` has the API key, and `npm run dashboard` is running
- [ ] Dashboard open, and BENIGN and DISGUISED not yet run on this chain
- [ ] Anvil terminal visible, and a terminal in `contracts` with `./script/demo-review.sh` typed
- [ ] Rehearsed end to end at least once on this laptop, then reset the chain
