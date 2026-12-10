# Presentation script: Aiden

## Overview

Aiden presents slides 1, 2, 6, 7, 12 and 13 (about 5:35).

| Slide | Topic | Target time |
| --- | --- | --- |
| 1 | Title | 0:20 |
| 2 | The problem | 1:00 |
| 6 | Architecture | 1:00 |
| 7 | The test DAO | 1:00 |
| 12 | ReviewManager | 1:00 |
| 13 | Blockchain vs. a database | 1:15 |

- Say it in your own words; don't read it word for word.
- Wait for each slide to finish animating (1–2 seconds) before you start talking.
- Use the keyboard or a clicker to advance: clicking anywhere on the slide also advances it.

## Script

Lines in *(italics)* are cues for what to point at; don't say them.

### Slide 1 · Title (0:20)

Hi everyone, I'm Aiden, and with me are Patrick, Jiya and Justin. Our project is a DAO Governance Proposal Security Checker. In one sentence: it shows DAO voters what a proposal will actually do before they vote on it, and it records the whole review on chain so anyone can audit it.

### Slide 2 · The problem (1:00)

*(Point to the left card.)* Here's the core problem. A DAO proposal has two parts. On the left is what voters read: a short description someone wrote. This one says "Routine maintenance: set protocol fee to 2.5%." Sounds harmless.

*(Point to the right card.)* On the right is what actually executes if it passes: three function calls. The first lets the treasury change the fee. The second sets the fee to 250 basis points, which is 2.5%. So far it matches. *(Point to the red call.)* But the third call gives the attacker the admin role: full control of the protocol settings. The description never mentions it.

Nothing on chain checks that the description matches the code. The calldata is public, but it's raw hex, and almost no voter can read it. So in practice, people vote on the description. That's the gap we're closing. Patrick will show you this has happened for real.

### Slide 6 · Architecture (1:00)

Here's how the system works, left to right. A proposal comes in. The decoder turns its raw calldata into readable actions, like "transfer 50,000 USDC to this address." The simulator then runs the proposal on a copy of the chain and records what would change: balances, approvals, roles and voting power. Six security rules check those changes and flag risks. An AI writes a plain-English explanation for voters, and a verifier, which is regular code, checks every claim in it against the evidence before we publish.

*(Point to the bottom bar.)* All of that runs off chain. But each step also reports to our ReviewManager smart contract, those dotted arrows. The contract records who did each step, in what order, and a hash of its result. So every review leaves a public trail. I'll come back to that contract in a few slides.

### Slide 7 · The test DAO (1:00)

To test this, we built our own DAO on a local Ethereum chain. *(Point left to right.)* The governance token gives voting power. The Governor is where proposals are created and voted on. A passed proposal goes to the timelock, which waits 60 seconds and then executes it. The timelock is also the treasury: it holds a million USDC, 10 ETH and 50,000 governance tokens, and it's the account that calls the contracts on the right.

After setup, the deployer gave up control of the treasury and the protocol settings, so the only way to change anything is a passed vote.

*(Point to the red bar.)* And here's the danger. Quorum is 4%, and our attacker holds 5% of the votes. If nobody else shows up, the attacker's proposal passes on its own, and low turnout is common in real DAOs. Jiya will walk through the 30 proposals we tested it with.

### Slide 12 · ReviewManager (1:00)

This is the ReviewManager, the contract I built. *(Point along the top row.)* Every review moves through these statuses in a fixed order: created, analyzed, checked, explained, verified, published. Each step has its own role, analyzer, checker, explainer and verifier, and each role is a different account. If the wrong account submits, or someone tries to skip a step, the contract rejects it. At each step it stores a hash of that step's output, and that hash can only be written once.

*(Point to the red loop.)* If the AI's explanation fails verification, the review goes back for one correction, and the failed attempt stays on record. A second failure goes to NEEDS_REVIEW, where a human reviewer decides. *(Point to FAILED.)* FAILED is only for infrastructure problems, like the AI service being down.

Every change emits an event, so the full history is public. The contract has 25 dedicated tests, 63 contract tests in total.

### Slide 13 · Blockchain vs. a database (1:15)

So the obvious question: why use a blockchain for this? Why not a normal database?

*(Point to the green card.)* Here's what the contract gives us. Only the right role can submit each step. Steps can't be skipped or reordered. Once a result's hash is recorded, it can't be quietly changed. And anyone can check the history themselves, without trusting us.

*(Point to the middle card.)* To be fair, a normal backend could run the same checks and keep the same logs. The difference is trust: you'd have to believe whoever runs that database never edited it.

*(Point to the red card.)* And we want to be honest about the limits. Neither one guarantees the analysis is correct. If an analyzer submits a wrong result, the hash faithfully records a wrong result. And right now, whoever deploys the contract picks the reviewers. The fix would be letting the DAO itself vote on who reviews.

So the takeaway: the contract makes the process auditable, not the analysis correct. Now Jiya will show how well it actually worked.
