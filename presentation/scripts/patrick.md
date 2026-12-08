# Presentation script: Patrick

## Overview

Patrick presents slides 3, 4, 9, 16 and 17 (about 4:55).

| Slide | Topic | Target time |
| --- | --- | --- |
| 3 | Real governance attacks | 0:40 |
| 4 | Related work | 0:45 |
| 9 | Decoder and simulator | 1:00 |
| 16 | Challenges and lessons | 1:15 |
| 17 | Next steps, business and legal | 1:15 |

- Say it in your own words; don't read it word for word.
- Wait for each slide to finish animating (1–2 seconds) before you start talking.
- Use the keyboard or a clicker to advance: clicking anywhere on the slide also advances it.

## Script

### Slide 3 · Real governance attacks (0:40)

This isn't hypothetical. In 2023, someone took over Tornado Cash's governance with a proposal that claimed to match an earlier, honest one, but had hidden logic that gave them control. And in 2022, Beanstalk lost about 182 million dollars when an attacker used a flash loan to buy enough votes to pass a proposal that drained the protocol. In both cases, the danger was in the code, not the description.

### Slide 4 · Related work (0:45)

There are tools that help. Tally is a governance frontend that can simulate proposals. Snapshot handles off-chain voting. Tenderly simulates transactions, and Seatbelt, from Uniswap Labs, replays proposals and reports state changes.

But we didn't find one tool that combines decoding, simulation, security rules, an explanation that's actually checked, and an auditable review record, all aimed at regular voters. Jiya will walk through what we set out to answer.

### Slide 9 · Decoder and simulator (1:00)

The first step is figuring out what would actually happen. The decoder takes the raw calldata and turns it into readable actions: amounts with the right decimals, and account and role names. If it sees a function or address it doesn't recognize, it flags it instead of guessing.

Then the simulator takes a snapshot of the chain, runs the proposal as the timelock, records how balances, allowances, roles and voting power change, and then rolls the chain back.

Here's the treasury-drain proposal. It says "move treasury USDC to a new multisig for safekeeping." The simulation shows the whole million going straight to the attacker. Next, Jiya will show how we flag that.

### Slide 16 · Challenges and lessons (1:15)

A few things went wrong along the way. The biggest: a cached block number made the simulator silently read the wrong "before" state. Nothing crashed, it just produced wrong evidence, and that's worse than a crash because you don't notice it.

Second, the simulation and the on-chain recording used the same chain. Since simulations roll the chain back, a rollback could have erased real review transactions. Now all writes go through one queue.

Other lessons: keep the LLM away from the math and let code do the computing. Matching proposals by exact description text turned out to be fragile. And allowing only one review per proposal keeps the record clean, but it means a published review can't be redone.

### Slide 17 · Next steps, business and legal (1:15)

Next steps would be supporting real DAOs, automatically monitoring new proposals, letting independent operators run reviews, and covering more types of actions like contract upgrades.

On the business side, this could be a subscription or hosted monitoring service for DAO communities and delegates.

Legally, there are real questions. Who's liable if the checker misses an attack? It needs clear "this is not a security audit" disclaimers. People may trust "no concerns detected" too much. And reviewers' identities and activity are public on-chain.

And to be clear about limitations: we tested on one controlled DAO, only with the action types we wrote rules for, and "no defined concerns" never means "safe." Justin will close us out.

## Sources to know for Q&A

These are linked in the speaker notes of slides 3 and 4 (press N while presenting).

- Tornado Cash (May 20, 2023): the attacker gave themselves about 1.2 million votes, more than the roughly 700,000 legitimate ones.
- Beanstalk (April 17, 2022): about $182M was lost through the malicious proposal BIP-18; the attacker kept about $76M.
