// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";

/// @title ReviewManager
/// @notice tracks each proposal review on chain as it moves through the offchain pipeline
///         (analyzer -> rule checker -> llm explainer -> verifier -> publish)
///
/// what it does:
///  - enforces WHO can submit each stage (roles) and in WHAT ORDER (status machine)
///  - stores a hash of each stages result, written once
///  - keeps a public history through events
///
/// what it does NOT do: check whether the analysis is actually correct.
/// it proves who submitted what and when, not that the content is right
contract ReviewManager is AccessControl {
    // roles. one per pipeline stage, plus a coordinator that opens/publishes reviews
    // and a human reviewer that settles the ones the pipeline couldnt
    bytes32 public constant COORDINATOR_ROLE = keccak256("COORDINATOR_ROLE");
    bytes32 public constant ANALYZER_ROLE = keccak256("ANALYZER_ROLE");
    bytes32 public constant CHECKER_ROLE = keccak256("CHECKER_ROLE");
    bytes32 public constant EXPLAINER_ROLE = keccak256("EXPLAINER_ROLE");
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");
    bytes32 public constant HUMAN_REVIEWER_ROLE = keccak256("HUMAN_REVIEWER_ROLE");

    // order matters, teammates mirror these in typescript (NONE = 0, CREATED = 1, ...)
    enum Status {
        NONE,
        CREATED,
        ANALYZED,
        CHECKED,
        EXPLAINED,
        VERIFIED,
        PUBLISHED,
        NEEDS_REVIEW,
        FAILED,
        CLOSED
    }

    enum Resolution {
        NONE,
        ACCEPTED_CORRECTED,
        UNRESOLVED,
        OUT_OF_COVERAGE,
        REANALYSIS_REQUESTED
    }

    // first failed verification sends it back for one correction, the second one goes to a human
    uint8 public constant MAX_VERIFICATION_ATTEMPTS = 2;

    struct Review {
        uint256 proposalId;
        uint256 previousReviewId; // 0 = this is the first review of the proposal
        Status status;
        Resolution resolution;
        bytes32 analysisHash;
        bytes32 checkHash;
        bytes32[] explanationHashes; // every attempt is kept, in order
        uint8 verificationAttempts;
        bytes32 reportHash;
        bytes32 verificationHash;
        bytes32 finalReportHash; // set when published (either verified or human corrected)
        uint64 createdAt;
        uint64 updatedAt;
    }

    // the dao governor whose proposals get reviewed. set once at deploy
    IGovernor public immutable governor;

    // review ids start at 1, so 0 always means "no review"
    uint256 public reviewCount;
    mapping(uint256 => Review) private _reviews;
    mapping(uint256 => uint256[]) private _reviewsByProposal;

    // events: the public history
    event ReviewCreated(
        uint256 indexed reviewId, uint256 indexed proposalId, uint256 previousReviewId, address indexed by
    );
    // stage = the status the review moved into (ANALYZED, CHECKED or EXPLAINED)
    event ArtifactSubmitted(uint256 indexed reviewId, Status stage, bytes32 hash, address indexed by);
    event VerificationRecorded(
        uint256 indexed reviewId,
        bool passed,
        uint8 attempt,
        bytes32 reportHash,
        bytes32 verificationHash,
        address indexed by
    );
    event StatusChanged(uint256 indexed reviewId, Status from, Status to);
    event ReviewFailed(
        uint256 indexed reviewId, Status atStatus, bytes32 reasonCode, bytes32 evidenceHash, address indexed by
    );
    event ReviewResolved(
        uint256 indexed reviewId,
        Resolution outcome,
        bytes32 noteHash,
        bytes32 correctedReportHash,
        address indexed by
    );

    // errors
    error ZeroAddress();
    error UnknownReview(uint256 reviewId);
    error WrongProposal(uint256 reviewId, uint256 expected, uint256 given);
    error InvalidStatus(Status current, Status expected);
    error ZeroHash();
    error MissingEvidence(uint256 reviewId);
    error InvalidPreviousReview(uint256 previousReviewId);
    error ReviewAlreadyExists(uint256 proposalId, uint256 latestReviewId);
    error CannotFailFromStatus(Status current);
    error NotAllowedToReportFailure(address account, Status current);
    error CannotResolveFromStatus(Status current);
    error InvalidOutcome();

    constructor(address admin, IGovernor governor_) {
        if (admin == address(0) || address(governor_) == address(0)) revert ZeroAddress();
        governor = governor_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    // ── coordinator ──

    // opens a review for a proposal. previousReviewId links a re-review to the one before it
    function createReview(uint256 proposalId, uint256 previousReviewId)
        external
        onlyRole(COORDINATOR_ROLE)
        returns (uint256 reviewId)
    {
        // reverts with GovernorNonexistentProposal if the proposal doesnt exist
        governor.state(proposalId);

        uint256 latest = latestReviewFor(proposalId);
        if (previousReviewId == 0) {
            // no parallel reviews of the same proposal. a re-review has to point at the old one
            if (latest != 0) revert ReviewAlreadyExists(proposalId, latest);
        } else {
            // the old review has to be the latest one for this proposal and be finished (CLOSED or FAILED)
            Review storage prev = _reviews[previousReviewId];
            if (
                previousReviewId != latest || prev.proposalId != proposalId
                    || (prev.status != Status.CLOSED && prev.status != Status.FAILED)
            ) revert InvalidPreviousReview(previousReviewId);
        }

        reviewId = ++reviewCount;
        Review storage r = _reviews[reviewId];
        r.proposalId = proposalId;
        r.previousReviewId = previousReviewId;
        r.createdAt = uint64(block.timestamp);
        _reviewsByProposal[proposalId].push(reviewId);

        emit ReviewCreated(reviewId, proposalId, previousReviewId, msg.sender);
        _setStatus(reviewId, r, Status.CREATED);
    }

    // VERIFIED -> PUBLISHED. the verified report becomes the final one
    function publish(uint256 reviewId) external onlyRole(COORDINATOR_ROLE) {
        Review storage r = _existing(reviewId);
        _requireStatus(r, Status.VERIFIED);
        r.finalReportHash = r.reportHash;
        _setStatus(reviewId, r, Status.PUBLISHED);
    }

    // ── pipeline stages ──

    // CREATED -> ANALYZED
    function submitAnalysis(uint256 reviewId, uint256 proposalId, bytes32 hash) external onlyRole(ANALYZER_ROLE) {
        Review storage r = _advance(reviewId, proposalId, hash, Status.CREATED, Status.ANALYZED);
        r.analysisHash = hash;
    }

    // ANALYZED -> CHECKED
    function submitCheck(uint256 reviewId, uint256 proposalId, bytes32 hash) external onlyRole(CHECKER_ROLE) {
        Review storage r = _advance(reviewId, proposalId, hash, Status.ANALYZED, Status.CHECKED);
        r.checkHash = hash;
    }

    // CHECKED -> EXPLAINED. after a failed verification it comes back here once for a corrected explanation
    function submitExplanation(uint256 reviewId, uint256 proposalId, bytes32 hash)
        external
        onlyRole(EXPLAINER_ROLE)
    {
        Review storage r = _advance(reviewId, proposalId, hash, Status.CHECKED, Status.EXPLAINED);
        r.explanationHashes.push(hash);
    }

    // EXPLAINED -> VERIFIED (passed), back to CHECKED (1st fail), or NEEDS_REVIEW (2nd fail)
    function recordVerification(
        uint256 reviewId,
        uint256 proposalId,
        bool passed,
        bytes32 reportHash,
        bytes32 verificationHash
    ) external onlyRole(VERIFIER_ROLE) {
        Review storage r = _checked(reviewId, proposalId, Status.EXPLAINED);
        if (r.analysisHash == 0 || r.checkHash == 0 || r.explanationHashes.length == 0) {
            revert MissingEvidence(reviewId);
        }
        // the verification result always needs evidence. a report only exists when it passed
        if (verificationHash == 0 || (passed && reportHash == 0)) revert ZeroHash();

        uint8 attempt = ++r.verificationAttempts;
        emit VerificationRecorded(reviewId, passed, attempt, reportHash, verificationHash, msg.sender);

        if (passed) {
            r.reportHash = reportHash;
            r.verificationHash = verificationHash;
            _setStatus(reviewId, r, Status.VERIFIED);
        } else if (attempt < MAX_VERIFICATION_ATTEMPTS) {
            _setStatus(reviewId, r, Status.CHECKED); // one correction allowed
        } else {
            _setStatus(reviewId, r, Status.NEEDS_REVIEW);
        }
    }

    // ── failures and humans ──

    // for infra problems (rpc down, tool crashed), not for bad analysis results.
    // a reverted simulation is normal evidence, not a failure.
    // whoever owns the next stage (or the coordinator) can call it
    function reportFailure(uint256 reviewId, uint256 proposalId, bytes32 reasonCode, bytes32 evidenceHash)
        external
    {
        Review storage r = _existing(reviewId);
        if (r.proposalId != proposalId) revert WrongProposal(reviewId, r.proposalId, proposalId);
        if (reasonCode == 0) revert ZeroHash();

        bytes32 stageRole = _nextStageRole(r.status); // reverts if the review isnt mid pipeline
        if (!hasRole(stageRole, msg.sender) && !hasRole(COORDINATOR_ROLE, msg.sender)) {
            revert NotAllowedToReportFailure(msg.sender, r.status);
        }

        emit ReviewFailed(reviewId, r.status, reasonCode, evidenceHash, msg.sender);
        _setStatus(reviewId, r, Status.FAILED);
    }

    // a human settles a review the pipeline couldnt finish (NEEDS_REVIEW or FAILED)
    function resolve(uint256 reviewId, Resolution outcome, bytes32 noteHash, bytes32 correctedReportHash)
        external
        onlyRole(HUMAN_REVIEWER_ROLE)
    {
        Review storage r = _existing(reviewId);
        if (r.status != Status.NEEDS_REVIEW && r.status != Status.FAILED) revert CannotResolveFromStatus(r.status);
        if (outcome == Resolution.NONE) revert InvalidOutcome();

        r.resolution = outcome;
        emit ReviewResolved(reviewId, outcome, noteHash, correctedReportHash, msg.sender);

        if (outcome == Resolution.ACCEPTED_CORRECTED) {
            // the human fixed the report, so their version gets published
            if (correctedReportHash == 0) revert ZeroHash();
            r.finalReportHash = correctedReportHash;
            _setStatus(reviewId, r, Status.PUBLISHED);
        } else {
            // UNRESOLVED / OUT_OF_COVERAGE / REANALYSIS_REQUESTED all end the review.
            // for reanalysis the coordinator opens a new review pointing back at this one
            _setStatus(reviewId, r, Status.CLOSED);
        }
    }

    // ── views ──

    function getReview(uint256 reviewId) external view returns (Review memory) {
        return _existing(reviewId);
    }

    function getReviewsForProposal(uint256 proposalId) external view returns (uint256[] memory) {
        return _reviewsByProposal[proposalId];
    }

    // 0 if the proposal has never been reviewed
    function latestReviewFor(uint256 proposalId) public view returns (uint256) {
        uint256[] storage ids = _reviewsByProposal[proposalId];
        return ids.length == 0 ? 0 : ids[ids.length - 1];
    }

    // ── internal helpers ──

    // the shared checks for every stage submit, then the status change
    function _advance(uint256 reviewId, uint256 proposalId, bytes32 hash, Status expected, Status next)
        internal
        returns (Review storage r)
    {
        r = _checked(reviewId, proposalId, expected);
        if (hash == 0) revert ZeroHash();
        emit ArtifactSubmitted(reviewId, next, hash, msg.sender);
        _setStatus(reviewId, r, next);
    }

    // review exists, belongs to this proposal, and is at the expected status
    function _checked(uint256 reviewId, uint256 proposalId, Status expected) internal view returns (Review storage r) {
        r = _existing(reviewId);
        if (r.proposalId != proposalId) revert WrongProposal(reviewId, r.proposalId, proposalId);
        _requireStatus(r, expected);
    }

    function _existing(uint256 reviewId) internal view returns (Review storage r) {
        r = _reviews[reviewId];
        if (r.status == Status.NONE) revert UnknownReview(reviewId);
    }

    function _requireStatus(Review storage r, Status expected) internal view {
        if (r.status != expected) revert InvalidStatus(r.status, expected);
    }

    // the ONLY place a status ever changes, so every change gets a StatusChanged event
    function _setStatus(uint256 reviewId, Review storage r, Status to) internal {
        Status from = r.status;
        r.status = to;
        r.updatedAt = uint64(block.timestamp);
        emit StatusChanged(reviewId, from, to);
    }

    // which role is responsible for the next step at each mid pipeline status
    function _nextStageRole(Status s) internal pure returns (bytes32) {
        if (s == Status.CREATED) return ANALYZER_ROLE;
        if (s == Status.ANALYZED) return CHECKER_ROLE;
        if (s == Status.CHECKED) return EXPLAINER_ROLE;
        if (s == Status.EXPLAINED) return VERIFIER_ROLE;
        revert CannotFailFromStatus(s);
    }
}
