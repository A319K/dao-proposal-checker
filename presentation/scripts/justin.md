# Presentation script: Justin

## Overview

Justin presents slides 15 (the live demo) and 18 (about 4:40), and drives the dashboard during the demo while Aiden narrates the on-chain parts.

| Slide | Topic | Target time |
| --- | --- | --- |
| 15 | Live demo | 4:30 |
| 18 | Questions | 0:10 |

- Say it in your own words; don't read it word for word.
- Wait for each slide to finish animating (1–2 seconds) before you start talking.
- Use the keyboard or a clicker to advance: clicking anywhere on the slide also advances it.

## Script

### Slide 15 · Live demo (4:30)

1. Show the dashboard. Here's the dashboard. At the top is the DAO: the treasury, the voting rules, and voting power. Note the attacker has 5% and quorum is 4%.
2. Run BENIGN. This one's honest: it pays 10,000 USDC for frontend work. No concerns, and the explanation passed verification. Pause for Aiden: he narrates the on-chain publish.
3. Run DISGUISED. This one says "set the fee to 2.5%." The checker finds the hidden admin grant, flags it as critical, and the explanation calls it out.
4. Pause for Aiden: he walks through the on-chain review history.
5. Hand over to Aiden: he runs the demo script in the terminal, and the unauthorized submission gets rejected.

If anything breaks, press A to jump to the backup screenshots and talk through those instead; press A again to come back.

### Slide 18 · Questions (0:10)

That's our project. Thanks for listening. We're happy to take any questions.

## Demo checklist

- [ ] Fresh chain: start Anvil, run the Deploy and Proposals scripts, then mine 2 blocks
- [ ] The real API key is set and one test run worked on the presentation laptop
- [ ] Dashboard open, BENIGN not yet run on this chain
- [ ] Aiden's terminal open in the contracts folder
- [ ] Agree with Aiden on the two pauses (after BENIGN publishes, and on the review history)
- [ ] Rehearsed end to end at least once on this laptop
