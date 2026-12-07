# dao-proposal-checker

## Run the dashboard

```sh
cd checker
npm ci
npm run dashboard
```

Open the dashboard and choose a proposal from the presets in `contracts/proposals.json`. [Local dashboard](http://127.0.0.1:3000/)

## Local simulation

Start Anvil and deploy the test DAO with `script/Deploy.s.sol` from `contracts/`. The default RPC endpoint is `http://127.0.0.1:8545`. Set `RPC_URL` in `checker/.env` to use a different local node. Without Anvil, the dashboard shows the decoded calls and marks simulation as skipped.

## AI explanations

Set `OPENAI_API_KEY` in `checker/.env` and restart the dashboard. The backend sends the test proposal evidence and findings to GPT-6.2 Sol. The dashboard shows security results immediately and adds the explanation if the report passes verification.
