// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {ReviewManager} from "../src/ReviewManager.sol";
import {DAOGovernor} from "../src/DAOGovernor.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// runs the real deploy (dao + review manager with the real agent accounts),
/// makes one real proposal, then pushes reviews of it through every path
contract ReviewManagerTest is Test {
    string constant MNEMONIC = "test test test test test test test test test test test junk";

    ReviewManager rm;
    DAOGovernor governor;
    uint256 proposalId;

    // same accounts Deploy.s.sol gives the roles to
    address coordinator; // account 0
    address analyzer;    // account 6
    address checker;     // account 7
    address explainer;   // account 8
    address verifier;    // account 9
    address human;       // account 2
    address rando = makeAddr("rando");

    // role ids saved up front so a getter call never eats a vm.prank
    bytes32 COORDINATOR_ROLE;
    bytes32 ANALYZER_ROLE;
    bytes32 CHECKER_ROLE;
    bytes32 EXPLAINER_ROLE;
    bytes32 VERIFIER_ROLE;
    bytes32 HUMAN_REVIEWER_ROLE;

    // fake artifact hashes, any nonzero bytes32 works
    bytes32 constant ANALYSIS = keccak256("analysis");
    bytes32 constant CHECK = keccak256("check");
    bytes32 constant EXPLANATION_1 = keccak256("explanation 1");
    bytes32 constant EXPLANATION_2 = keccak256("explanation 2");
    bytes32 constant REPORT = keccak256("report");
    bytes32 constant VERIFICATION = keccak256("verification");
    bytes32 constant VERIFICATION_FAIL = keccak256("verification failed");
    bytes32 constant REASON = "RPC_DOWN";
    bytes32 constant NOTE = keccak256("human note");
    bytes32 constant CORRECTED = keccak256("corrected report");

    function setUp() public {
        coordinator = _acct(0);
        analyzer = _acct(6);
        checker = _acct(7);
        explainer = _acct(8);
        verifier = _acct(9);
        human = _acct(2);

        // the deployer needs eth for the treasury transfer in deployDao
        vm.deal(coordinator, 100 ether);

        Deploy deploy = new Deploy();
        deploy.deployDao();
        deploy.deployReviewManager();
        rm = deploy.reviewManager();
        governor = deploy.governor();
        MockUSDC usdc = deploy.usdc();

        COORDINATOR_ROLE = rm.COORDINATOR_ROLE();
        ANALYZER_ROLE = rm.ANALYZER_ROLE();
        CHECKER_ROLE = rm.CHECKER_ROLE();
        EXPLAINER_ROLE = rm.EXPLAINER_ROLE();
        VERIFIER_ROLE = rm.VERIFIER_ROLE();
        HUMAN_REVIEWER_ROLE = rm.HUMAN_REVIEWER_ROLE();

        // one real proposal for the reviews to point at
        address[] memory t = new address[](1);
        uint256[] memory v = new uint256[](1);
        bytes[] memory c = new bytes[](1);
        t[0] = address(usdc);
        c[0] = abi.encodeCall(IERC20.transfer, (_acct(5), 10_000e6));
        vm.prank(_acct(1));
        proposalId = governor.propose(t, v, c, "Grant 10,000 USDC to account 5 for frontend development");
    }

    // ── deploy wiring ──

    function test_DeployGivesEachRoleToTheRightAccount() public view {
        assertTrue(rm.hasRole(rm.DEFAULT_ADMIN_ROLE(), coordinator));
        assertTrue(rm.hasRole(COORDINATOR_ROLE, coordinator));
        assertTrue(rm.hasRole(ANALYZER_ROLE, analyzer));
        assertTrue(rm.hasRole(CHECKER_ROLE, checker));
        assertTrue(rm.hasRole(EXPLAINER_ROLE, explainer));
        assertTrue(rm.hasRole(VERIFIER_ROLE, verifier));
        assertTrue(rm.hasRole(HUMAN_REVIEWER_ROLE, human));
        // stages are separated: the analyzer cant also check
        assertFalse(rm.hasRole(CHECKER_ROLE, analyzer));
        assertEq(address(rm.governor()), address(governor));
    }

    function test_ConstructorRejectsZeroAddresses() public {
        vm.expectRevert(ReviewManager.ZeroAddress.selector);
        new ReviewManager(address(0), IGovernor(address(governor)));
        vm.expectRevert(ReviewManager.ZeroAddress.selector);
        new ReviewManager(coordinator, IGovernor(address(0)));
    }

    // ── happy path ──

    function test_HappyPath_CreatedToPublished() public {
        uint256 id = _create();
        assertEq(id, 1); // ids start at 1

        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, ANALYSIS);
        vm.prank(checker);
        rm.submitCheck(id, proposalId, CHECK);
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_1);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);
        vm.prank(coordinator);
        rm.publish(id);

        ReviewManager.Review memory r = rm.getReview(id);
        assertEq(r.proposalId, proposalId);
        assertEq(r.previousReviewId, 0);
        assertEq(uint8(r.status), uint8(ReviewManager.Status.PUBLISHED));
        assertEq(uint8(r.resolution), uint8(ReviewManager.Resolution.NONE));
        assertEq(r.analysisHash, ANALYSIS);
        assertEq(r.checkHash, CHECK);
        assertEq(r.explanationHashes.length, 1);
        assertEq(r.explanationHashes[0], EXPLANATION_1);
        assertEq(r.verificationAttempts, 1);
        assertEq(r.reportHash, REPORT);
        assertEq(r.verificationHash, VERIFICATION);
        assertEq(r.finalReportHash, REPORT);
        assertGt(r.createdAt, 0);
        assertGe(r.updatedAt, r.createdAt);

        assertEq(rm.reviewCount(), 1);
        assertEq(rm.latestReviewFor(proposalId), id);
        assertEq(rm.getReviewsForProposal(proposalId).length, 1);
    }

    // ── who can call what ──

    function test_UnauthorizedCallerRevertsAtEveryStage() public {
        // create
        _expectUnauthorized(rando, COORDINATOR_ROLE);
        vm.prank(rando);
        rm.createReview(proposalId, 0);
        uint256 id = _create();

        // analysis: a random address, and a different agent, both get rejected
        _expectUnauthorized(rando, ANALYZER_ROLE);
        vm.prank(rando);
        rm.submitAnalysis(id, proposalId, ANALYSIS);
        _expectUnauthorized(checker, ANALYZER_ROLE);
        vm.prank(checker);
        rm.submitAnalysis(id, proposalId, ANALYSIS);
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, ANALYSIS);

        // check
        _expectUnauthorized(analyzer, CHECKER_ROLE);
        vm.prank(analyzer);
        rm.submitCheck(id, proposalId, CHECK);
        vm.prank(checker);
        rm.submitCheck(id, proposalId, CHECK);

        // explanation
        _expectUnauthorized(rando, EXPLAINER_ROLE);
        vm.prank(rando);
        rm.submitExplanation(id, proposalId, EXPLANATION_1);
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_1);

        // verification
        _expectUnauthorized(explainer, VERIFIER_ROLE);
        vm.prank(explainer);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);

        // publish
        _expectUnauthorized(verifier, COORDINATOR_ROLE);
        vm.prank(verifier);
        rm.publish(id);
    }

    // ── order ──

    function test_SkippingAStageReverts() public {
        uint256 id = _create();

        vm.expectRevert(_invalidStatus(ReviewManager.Status.CREATED, ReviewManager.Status.ANALYZED));
        vm.prank(checker);
        rm.submitCheck(id, proposalId, CHECK);

        vm.expectRevert(_invalidStatus(ReviewManager.Status.CREATED, ReviewManager.Status.CHECKED));
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_1);

        vm.expectRevert(_invalidStatus(ReviewManager.Status.CREATED, ReviewManager.Status.EXPLAINED));
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);
    }

    function test_WrongProposalIdReverts() public {
        uint256 id = _create();
        uint256 otherId = proposalId + 1;

        vm.expectRevert(abi.encodeWithSelector(ReviewManager.WrongProposal.selector, id, proposalId, otherId));
        vm.prank(analyzer);
        rm.submitAnalysis(id, otherId, ANALYSIS);
    }

    // written once: the second submit fails because the review already moved past that stage
    function test_DuplicateSubmissionReverts() public {
        uint256 id = _create();
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, ANALYSIS);

        vm.expectRevert(_invalidStatus(ReviewManager.Status.ANALYZED, ReviewManager.Status.CREATED));
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, keccak256("a different analysis"));

        assertEq(rm.getReview(id).analysisHash, ANALYSIS); // original kept
    }

    function test_ZeroHashReverts() public {
        uint256 id = _create();
        vm.expectRevert(ReviewManager.ZeroHash.selector);
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, bytes32(0));

        _toExplained(id);
        // a passed verification needs a report hash
        vm.expectRevert(ReviewManager.ZeroHash.selector);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, bytes32(0), VERIFICATION);
        // and every verification needs evidence
        vm.expectRevert(ReviewManager.ZeroHash.selector);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, false, bytes32(0), bytes32(0));
    }

    function test_UnknownReviewReverts() public {
        vm.expectRevert(abi.encodeWithSelector(ReviewManager.UnknownReview.selector, 99));
        vm.prank(analyzer);
        rm.submitAnalysis(99, proposalId, ANALYSIS);

        vm.expectRevert(abi.encodeWithSelector(ReviewManager.UnknownReview.selector, 99));
        rm.getReview(99);
    }

    function test_CreateReview_NonexistentProposalReverts() public {
        uint256 fakeId = 12345;
        vm.expectRevert(abi.encodeWithSelector(IGovernor.GovernorNonexistentProposal.selector, fakeId));
        vm.prank(coordinator);
        rm.createReview(fakeId, 0);
    }

    // ── verification paths ──

    function test_VerifyFail_Correction_ThenPass() public {
        uint256 id = _create();
        _toExplained(id);

        // first verification fails -> back to CHECKED for one correction
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, false, bytes32(0), VERIFICATION_FAIL);
        assertEq(uint8(rm.getReview(id).status), uint8(ReviewManager.Status.CHECKED));

        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_2);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);

        ReviewManager.Review memory r = rm.getReview(id);
        assertEq(uint8(r.status), uint8(ReviewManager.Status.VERIFIED));
        assertEq(r.verificationAttempts, 2);
        // both explanations kept, in order
        assertEq(r.explanationHashes.length, 2);
        assertEq(r.explanationHashes[0], EXPLANATION_1);
        assertEq(r.explanationHashes[1], EXPLANATION_2);
    }

    function test_VerifyFailTwice_GoesToNeedsReview_ThirdExplanationReverts() public {
        uint256 id = _create();
        _toNeedsReview(id);

        ReviewManager.Review memory r = rm.getReview(id);
        assertEq(uint8(r.status), uint8(ReviewManager.Status.NEEDS_REVIEW));
        assertEq(r.verificationAttempts, rm.MAX_VERIFICATION_ATTEMPTS());

        vm.expectRevert(_invalidStatus(ReviewManager.Status.NEEDS_REVIEW, ReviewManager.Status.CHECKED));
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, keccak256("explanation 3"));
    }

    function test_PublishBeforeVerifiedReverts() public {
        uint256 id = _create();
        _toExplained(id);

        vm.expectRevert(_invalidStatus(ReviewManager.Status.EXPLAINED, ReviewManager.Status.VERIFIED));
        vm.prank(coordinator);
        rm.publish(id);
    }

    // ── failures ──

    function test_ReportFailure_WrongRoleReverts_RightRoleFails() public {
        uint256 id = _create();

        // at CREATED the analyzer owns the next step, so the checker cant report a failure
        vm.expectRevert(
            abi.encodeWithSelector(
                ReviewManager.NotAllowedToReportFailure.selector, checker, ReviewManager.Status.CREATED
            )
        );
        vm.prank(checker);
        rm.reportFailure(id, proposalId, REASON, ANALYSIS);

        vm.expectEmit(address(rm));
        emit ReviewManager.ReviewFailed(id, ReviewManager.Status.CREATED, REASON, ANALYSIS, analyzer);
        vm.expectEmit(address(rm));
        emit ReviewManager.StatusChanged(id, ReviewManager.Status.CREATED, ReviewManager.Status.FAILED);
        vm.prank(analyzer);
        rm.reportFailure(id, proposalId, REASON, ANALYSIS);

        assertEq(uint8(rm.getReview(id).status), uint8(ReviewManager.Status.FAILED));
    }

    function test_ReportFailure_CoordinatorCanAlwaysReport() public {
        uint256 id = _create();
        _toExplained(id);

        vm.prank(coordinator);
        rm.reportFailure(id, proposalId, REASON, bytes32(0));
        assertEq(uint8(rm.getReview(id).status), uint8(ReviewManager.Status.FAILED));
    }

    function test_ReportFailure_OnlyMidPipeline() public {
        uint256 id = _create();
        _toExplained(id);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);

        // VERIFIED has no next pipeline stage, so theres nothing to fail
        vm.expectRevert(
            abi.encodeWithSelector(ReviewManager.CannotFailFromStatus.selector, ReviewManager.Status.VERIFIED)
        );
        vm.prank(coordinator);
        rm.reportFailure(id, proposalId, REASON, bytes32(0));
    }

    // ── human resolution ──

    function test_Resolve_OnlyHumanReviewer() public {
        uint256 id = _create();
        _toNeedsReview(id);

        _expectUnauthorized(coordinator, HUMAN_REVIEWER_ROLE);
        vm.prank(coordinator);
        rm.resolve(id, ReviewManager.Resolution.UNRESOLVED, NOTE, bytes32(0));
    }

    function test_Resolve_OnlyFromNeedsReviewOrFailed() public {
        uint256 id = _create();
        vm.expectRevert(
            abi.encodeWithSelector(ReviewManager.CannotResolveFromStatus.selector, ReviewManager.Status.CREATED)
        );
        vm.prank(human);
        rm.resolve(id, ReviewManager.Resolution.UNRESOLVED, NOTE, bytes32(0));
    }

    function test_Resolve_AcceptedCorrected_Publishes() public {
        uint256 id = _create();
        _toNeedsReview(id);

        // NONE isnt a real outcome
        vm.expectRevert(ReviewManager.InvalidOutcome.selector);
        vm.prank(human);
        rm.resolve(id, ReviewManager.Resolution.NONE, NOTE, CORRECTED);

        // accepting a corrected report needs the corrected report hash
        vm.expectRevert(ReviewManager.ZeroHash.selector);
        vm.prank(human);
        rm.resolve(id, ReviewManager.Resolution.ACCEPTED_CORRECTED, NOTE, bytes32(0));

        vm.expectEmit(address(rm));
        emit ReviewManager.ReviewResolved(id, ReviewManager.Resolution.ACCEPTED_CORRECTED, NOTE, CORRECTED, human);
        vm.expectEmit(address(rm));
        emit ReviewManager.StatusChanged(id, ReviewManager.Status.NEEDS_REVIEW, ReviewManager.Status.PUBLISHED);
        vm.prank(human);
        rm.resolve(id, ReviewManager.Resolution.ACCEPTED_CORRECTED, NOTE, CORRECTED);

        ReviewManager.Review memory r = rm.getReview(id);
        assertEq(uint8(r.status), uint8(ReviewManager.Status.PUBLISHED));
        assertEq(uint8(r.resolution), uint8(ReviewManager.Resolution.ACCEPTED_CORRECTED));
        assertEq(r.finalReportHash, CORRECTED);
    }

    // the other three outcomes all close the review. chained as re-reviews of the same proposal
    function test_Resolve_OtherOutcomesClose() public {
        ReviewManager.Resolution[3] memory outcomes = [
            ReviewManager.Resolution.UNRESOLVED,
            ReviewManager.Resolution.OUT_OF_COVERAGE,
            ReviewManager.Resolution.REANALYSIS_REQUESTED
        ];
        uint256 prev = 0;
        for (uint256 i = 0; i < outcomes.length; i++) {
            vm.prank(coordinator);
            uint256 id = rm.createReview(proposalId, prev);
            vm.prank(analyzer);
            rm.reportFailure(id, proposalId, REASON, bytes32(0)); // -> FAILED

            vm.prank(human);
            rm.resolve(id, outcomes[i], NOTE, bytes32(0));

            ReviewManager.Review memory r = rm.getReview(id);
            assertEq(uint8(r.status), uint8(ReviewManager.Status.CLOSED));
            assertEq(uint8(r.resolution), uint8(outcomes[i]));
            assertEq(r.finalReportHash, bytes32(0));
            prev = id;
        }
    }

    // ── re-reviews ──

    function test_ReReview_AfterReanalysisRequested() public {
        uint256 first = _create();
        _toNeedsReview(first);
        vm.prank(human);
        rm.resolve(first, ReviewManager.Resolution.REANALYSIS_REQUESTED, NOTE, bytes32(0));

        vm.expectEmit(address(rm));
        emit ReviewManager.ReviewCreated(2, proposalId, first, coordinator);
        vm.prank(coordinator);
        uint256 second = rm.createReview(proposalId, first);

        assertEq(rm.getReview(second).previousReviewId, first);
        uint256[] memory ids = rm.getReviewsForProposal(proposalId);
        assertEq(ids.length, 2);
        assertEq(ids[0], first);
        assertEq(ids[1], second);
        assertEq(rm.latestReviewFor(proposalId), second);

        // the new review runs the whole pipeline again from scratch
        vm.prank(analyzer);
        rm.submitAnalysis(second, proposalId, ANALYSIS);
        assertEq(uint8(rm.getReview(second).status), uint8(ReviewManager.Status.ANALYZED));
    }

    function test_ReReview_PointingAtActiveReviewReverts() public {
        uint256 first = _create(); // still CREATED, so its active
        vm.expectRevert(abi.encodeWithSelector(ReviewManager.InvalidPreviousReview.selector, first));
        vm.prank(coordinator);
        rm.createReview(proposalId, first);
    }

    function test_SecondReviewWithoutLinkReverts() public {
        uint256 first = _create();
        vm.expectRevert(abi.encodeWithSelector(ReviewManager.ReviewAlreadyExists.selector, proposalId, first));
        vm.prank(coordinator);
        rm.createReview(proposalId, 0);
    }

    // ── events ──

    function test_Events_CreateAndSubmit() public {
        vm.expectEmit(address(rm));
        emit ReviewManager.ReviewCreated(1, proposalId, 0, coordinator);
        vm.expectEmit(address(rm));
        emit ReviewManager.StatusChanged(1, ReviewManager.Status.NONE, ReviewManager.Status.CREATED);
        uint256 id = _create();

        vm.expectEmit(address(rm));
        emit ReviewManager.ArtifactSubmitted(id, ReviewManager.Status.ANALYZED, ANALYSIS, analyzer);
        vm.expectEmit(address(rm));
        emit ReviewManager.StatusChanged(id, ReviewManager.Status.CREATED, ReviewManager.Status.ANALYZED);
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, ANALYSIS);
    }

    function test_Events_Verification() public {
        uint256 id = _create();
        _toExplained(id);

        vm.expectEmit(address(rm));
        emit ReviewManager.VerificationRecorded(id, true, 1, REPORT, VERIFICATION, verifier);
        vm.expectEmit(address(rm));
        emit ReviewManager.StatusChanged(id, ReviewManager.Status.EXPLAINED, ReviewManager.Status.VERIFIED);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, true, REPORT, VERIFICATION);
    }

    // ── helpers ──

    function _acct(uint32 i) internal pure returns (address) {
        return vm.addr(vm.deriveKey(MNEMONIC, i));
    }

    function _create() internal returns (uint256 id) {
        vm.prank(coordinator);
        id = rm.createReview(proposalId, 0);
    }

    // CREATED -> ANALYZED -> CHECKED -> EXPLAINED
    function _toExplained(uint256 id) internal {
        vm.prank(analyzer);
        rm.submitAnalysis(id, proposalId, ANALYSIS);
        vm.prank(checker);
        rm.submitCheck(id, proposalId, CHECK);
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_1);
    }

    // two failed verifications in a row
    function _toNeedsReview(uint256 id) internal {
        _toExplained(id);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, false, bytes32(0), VERIFICATION_FAIL);
        vm.prank(explainer);
        rm.submitExplanation(id, proposalId, EXPLANATION_2);
        vm.prank(verifier);
        rm.recordVerification(id, proposalId, false, bytes32(0), VERIFICATION_FAIL);
    }

    function _expectUnauthorized(address who, bytes32 role) internal {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, who, role));
    }

    function _invalidStatus(ReviewManager.Status current, ReviewManager.Status expected)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(ReviewManager.InvalidStatus.selector, current, expected);
    }
}
