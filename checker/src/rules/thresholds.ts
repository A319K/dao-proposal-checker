// Policy knobs: change them here only. Percentages are basis points (100 bps = 1%).
export const TREASURY_OUTFLOW_HIGH_BPS = 1000n; // treasury loses >= 10% of a token's balance
export const TREASURY_OUTFLOW_CRITICAL_BPS = 5000n; // >= 50%
export const APPROVAL_FINITE_THRESHOLD_TOKENS = 100_000n; // whole tokens (scaled by decimals in code)
export const UNLIMITED_ALLOWANCE_FLOOR = 2n ** 255n; // anything at or above this counts as "unlimited"
export const VOTING_POWER_MEDIUM_BPS = 100n; // gains >= 1% of total supply
export const VOTING_POWER_HIGH_BPS_FALLBACK = 400n; // used if quorum is missing from deployments.json
export const VOTING_JUMP_MEDIUM_BPS = 5000n; // fallback when supply is unknown: +50% of own power
export const VOTING_JUMP_HIGH_BPS = 10000n; // +100%
