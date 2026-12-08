# Presentation script: Aiden

## Overview

Aiden presents slides 1, 2, 6, 7, 12 and 13 (about 5:35) and narrates the on-chain part of the live demo.

| Slide | Topic | Target time |
| --- | --- | --- |
| 1 | Title | 0:20 |
| 2 | The problem | 1:00 |
| 6 | Architecture | 1:00 |
| 7 | The test DAO | 1:00 |
| 12 | ReviewManager | 1:00 |
| 13 | Blockchain vs. a database | 1:15 |
| 15 | Live demo (on-chain narration) | ~1:15 of Justin's 4:30 |

- Say it in your own words; don't read it word for word.
- Wait for each slide to finish animating (1–2 seconds) before you start talking.
- Use the keyboard or a clicker to advance: clicking anywhere on the slide also advances it.

## Script

### Slide 1 · Title (0:20)

Hi everyone, we're Aiden, Patrick, Jiya and Justin. Our project is a DAO Governance Proposal Security Checker: a tool that shows voters what a proposal actually does, before they vote on it.

### Slide 2 · The problem (1:00)

In a DAO, every proposal has two parts: a description that people read, and the code that actually runs if it passes. Nothing forces those two to match.

Here's one of our test proposals. The description says "routine maintenance: set the protocol fee to 2.5%." And the code does set the fee. But the third call quietly gives full admin rights to the attacker.

Technically, the calldata is public, so anyone could check. But realistically, almost no voter can read raw calldata. So people vote on the description, and that's the gap we're trying to close. Patrick will show you this isn't just hypothetical.

### Slide 6 · Architecture (1:00)

Here's the whole system. A proposal goes through a decoder that makes the calldata readable, then a simulator that runs it to see what would actually change. Then six security rules check the results, an LLM explains it in plain English, and a verifier checks that the explanation is actually true before we publish a report.

All of the analysis happens off-chain. But underneath it is our ReviewManager smart contract. Every stage records who did that step, in what order, and a hash of its result. So the review process itself leaves a public trail.

### Slide 7 · The test DAO (1:00)

To test this we built our own DAO. It has a governance token for voting power, a Governor contract where proposals and votes happen, and a timelock that executes passed proposals and also holds the treasury: a million USDC, 10 ETH and 50,000 governance tokens.

After setup, the deployer gave up control, so the only way to move money or change settings is a vote.

And here's the scary part: our attacker holds 5% of the votes, and quorum is only 4%. So if nobody else shows up to vote, the attacker's proposal just passes. That's why voters need to understand proposals before the vote, not after. Jiya will show the proposals we threw at it.

### Slide 12 · ReviewManager (1:00)

This is the contract I built. Every review moves through these steps in a fixed order: created, analyzed, checked, explained, verified, published. Each step can only be submitted by the account that holds that role, and each step's hash is written once and can never be overwritten.

If the AI's explanation fails verification, it gets one correction. That attempt stays in the history. If it fails again, it goes to a human reviewer. And every change emits an event, so anyone can audit the full history. It has 25 dedicated tests, 63 contract tests in total.

### Slide 13 · Blockchain vs. a database (1:15)

The obvious question is: why use a blockchain at all? Why not just a database?

Here's what the contract guarantees: only the right role can submit each step, steps can't be skipped, results can't be quietly changed later, and anyone can check the history without trusting us.

To be fair, a normal backend could do the same checks and logs. The difference is you'd have to trust whoever runs the database.

And we want to be honest about the limit: neither one guarantees the analysis is correct. If an analyzer submits a wrong result, the hash faithfully records the wrong result. And whoever deploys the contract picks the reviewers. So the contract makes the process auditable, not the analysis correct.

Now Jiya will show how well it actually worked.

## Demo narration (slide 15)

Justin drives the dashboard. Step in at these three moments; agree with Justin beforehand on when he pauses for you. Have a terminal already open in the `contracts` folder.

### After BENIGN finishes (~15 s)

When the "On-chain review: PUBLISHED" panel appears:

While that ran, every step was also recorded on our ReviewManager contract. Each stage was sent from a different account: the analyzer, the rule checker, the explainer, the verifier. And the contract only lets each account do its own step. Since the report passed verification, the coordinator published it.

### After DISGUISED, on the review history (~30–40 s)

This is the public history of the DISGUISED review, read straight from the contract's events. You can see it go CREATED, ANALYZED, CHECKED, EXPLAINED, VERIFIED, PUBLISHED. Each step was sent by a specific account, and each one has a hash.

That hash is a fingerprint of the exact file that stage produced: the simulation evidence, the rule warnings, the AI report. Each hash can only be written once. So if anyone edits the report later, even by one character, its fingerprint won't match what's on chain anymore.

If the AI's first report failed verification on this run, add: Notice the first report failed verification. It's still in the history. The model got one retry, and both attempts are kept. Nothing gets quietly overwritten.

### Unauthorized submission (~30 s)

In the terminal, run `./script/demo-review.sh`:

Now someone tries to cheat. Account 5 has no role, and it tries to submit an analysis result. The contract rejects it: wrong account, wrong role. The script then finishes the review properly, with each step from the right account.

This is the point of using a blockchain here: the rules for who can submit what, and in what order, are enforced by the contract itself, not by whoever runs our server.

### If someone asks in Q&A

The contract doesn't prove the analysis is correct. It proves who submitted what, in what order, and that nobody changed it afterward.
