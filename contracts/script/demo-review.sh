#!/usr/bin/env bash
# demo: one full review of a sample proposal, each step sent from the right anvil account,
# plus one unauthorized submit that gets rejected.
# uses HONEST_GOV_REWARD by default so it doesnt clash with proposals the dashboard demo reviews
# (a proposal can only have one review). pick another with: ./contracts/script/demo-review.sh LABEL
# run after: fresh anvil -> Deploy -> Proposals -> cast rpc anvil_mine 2
# run from anywhere: ./contracts/script/demo-review.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# anvils public test mnemonic. --mnemonic-index N picks account N
M="test test test test test test test test test test test junk"
RM=$(jq -r .contracts.ReviewManager deployments.json)
LABEL=${1:-HONEST_GOV_REWARD}
PID=$(jq -r ".proposals.$LABEL.proposalId" proposals.json)
if [ "$PID" = "null" ]; then echo "no proposal labeled $LABEL in proposals.json"; exit 1; fi

# getReview returns the whole struct. this is its shape so cast can decode it
REVIEW_SIG="getReview(uint256)((uint256,uint256,uint8,uint8,bytes32,bytes32,bytes32[],uint8,bytes32,bytes32,bytes32,uint64,uint64))"

# status number -> name, straight from deployments.json (same order as the enum)
status() {
  local n
  n=$(cast call "$RM" "$REVIEW_SIG" "$1" | awk -F', ' '{print $3}')
  echo "   status: $(jq -r ".reviewStatuses[$n]" deployments.json)"
}

echo "1) coordinator (account 0) opens a review of $LABEL"
cast send "$RM" "createReview(uint256,uint256)" "$PID" 0 --mnemonic "$M" --mnemonic-index 0 > /dev/null
ID=$(cast call "$RM" "latestReviewFor(uint256)(uint256)" "$PID")
echo "   reviewId: $ID"; status "$ID"

echo "2) account 5 (no role) tries to submit the analysis -> rejected"
# some cast versions print the error name, others only its selector (0xe2517d3f), so check for either
if OUT=$(cast send "$RM" "submitAnalysis(uint256,uint256,bytes32)" "$ID" "$PID" "$(cast keccak analysis)" \
  --mnemonic "$M" --mnemonic-index 5 2>&1); then
  echo "   NOT rejected (this should never happen)"; exit 1
elif echo "$OUT" | grep -qE "AccessControlUnauthorizedAccount|0xe2517d3f"; then
  echo "   rejected by the contract: AccessControlUnauthorizedAccount (account 5 doesnt have ANALYZER_ROLE)"
else
  echo "   rejected, but with an unexpected error:"; echo "$OUT" | tail -1
fi

echo "3) analyzer (account 6) submits the analysis hash"
cast send "$RM" "submitAnalysis(uint256,uint256,bytes32)" "$ID" "$PID" "$(cast keccak analysis)" \
  --mnemonic "$M" --mnemonic-index 6 > /dev/null; status "$ID"

echo "4) checker (account 7) submits the rule check hash"
cast send "$RM" "submitCheck(uint256,uint256,bytes32)" "$ID" "$PID" "$(cast keccak check)" \
  --mnemonic "$M" --mnemonic-index 7 > /dev/null; status "$ID"

echo "5) explainer (account 8) submits the explanation hash"
cast send "$RM" "submitExplanation(uint256,uint256,bytes32)" "$ID" "$PID" "$(cast keccak explanation)" \
  --mnemonic "$M" --mnemonic-index 8 > /dev/null; status "$ID"

echo "6) verifier (account 9) records a pass with the report + verification hashes"
cast send "$RM" "recordVerification(uint256,uint256,bool,bytes32,bytes32)" "$ID" "$PID" true \
  "$(cast keccak report)" "$(cast keccak verification)" --mnemonic "$M" --mnemonic-index 9 > /dev/null; status "$ID"

echo "7) coordinator (account 0) publishes"
cast send "$RM" "publish(uint256)" "$ID" --mnemonic "$M" --mnemonic-index 0 > /dev/null; status "$ID"

echo "8) the whole review as stored on chain"
cast call "$RM" "$REVIEW_SIG" "$ID"

echo "9) public history: number of StatusChanged events for this contract"
cast logs --from-block 0 --address "$RM" "StatusChanged(uint256 indexed,uint8,uint8)" | grep -c transactionHash
