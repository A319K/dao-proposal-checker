# Final presentation

- `dao-checker-presentation.html`: the slide deck. Open it in a browser.
  - Arrow keys or space to move, N for speaker notes, F for fullscreen, T to switch theme, A to jump to the demo backup screenshots and back.
  - Print to PDF (Ctrl/Cmd+P) for the submitted version: one slide per page, notes hidden.
- `scripts/`: each presenter's script (Aiden, Patrick, Jiya, Justin).
- `screenshots/`: the demo backup screenshots the deck loads. Add these five files, taken from a fresh-chain run:
  - `01-dao-panel.png`: the dashboard's "The DAO" panel
  - `02-benign.png`: BENIGN result, published on chain
  - `03-disguised.png`: DISGUISED result with the critical warning
  - `04-onchain-history.png`: the "On-chain review" history for DISGUISED
  - `05-unauthorized.png`: terminal output of `contracts/script/demo-review.sh` showing the rejection

  After adding them, adjust each callout's `--x` / `--y` in the HTML so it points at the right spot.

Still to fill in: the LLM explanation accuracy on the results slide, and everyone's chat links on the AI acknowledgment slide.
