// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {GovToken} from "../src/GovToken.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {DAOGovernor} from "../src/DAOGovernor.sol";
import {ProtocolConfig} from "../src/ProtocolConfig.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {IVotes} from "@openzeppelin/contracts/governance/utils/IVotes.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// End-to-end test: deploys and wires the whole DAO, then pushes real proposals
/// through propose -> vote -> queue -> execute.
///
/// Two clocks are in play:
///   - Governor (votingDelay / votingPeriod) uses the TOKEN's clock = BLOCKS  -> vm.roll
///   - Timelock (minDelay) uses block.timestamp = SECONDS                    -> vm.warp
contract DAOTest is Test {
    GovToken token;
    MockUSDC usdc;
    TimelockController timelock;
    DAOGovernor governor;
    ProtocolConfig config;

    address voter = makeAddr("voter");
    address recipient = makeAddr("recipient");

    uint256 constant MIN_DELAY = 60; // seconds
    uint256 constant TREASURY_USDC = 1_000_000e6; // 1M USDC (6 decimals)
    uint256 constant VOTER_GOV = 100_000e18; // 10% of GOV supply (quorum is 4%)

    function setUp() public {
        // Explicit block numbers (see the vm.roll lint warning from GovToken.t.sol)
        vm.roll(10);

        // ── 1. Governance token: the test contract (deployer) gets all 1M GOV ──
        token = new GovToken();

        // ── 2. Timelock, with the deployer as TEMPORARY admin ──
        //   proposers: none yet (the governor doesn't exist yet: chicken-and-egg)
        //   executors: [address(0)] = anyone may execute once an operation is ready
        address[] memory proposers = new address[](0);
        address[] memory executors = new address[](1);
        executors[0] = address(0);
        timelock = new TimelockController(MIN_DELAY, proposers, executors, address(this));

        // ── 3. Governor, pointed at the token (votes) and the timelock (execution) ──
        governor = new DAOGovernor(IVotes(address(token)), timelock);

        // ── 4. Wire roles, then give up the deployer's admin ──
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.grantRole(timelock.CANCELLER_ROLE(), address(governor));
        // renounceRole(role, callerConfirmation): confirmation must equal msg.sender
        timelock.renounceRole(timelock.DEFAULT_ADMIN_ROLE(), address(this));

        // ── 5. ProtocolConfig, owned by the timelock from the first block ──
        config = new ProtocolConfig(address(timelock));

        // ── 6. Treasury: the TIMELOCK holds the money ──
        usdc = new MockUSDC();
        usdc.mint(address(timelock), TREASURY_USDC);

        // ── 7. Voter: gets GOV and self-delegates (no delegate = no votes) ──
        token.transfer(voter, VOTER_GOV);
        vm.prank(voter);
        token.delegate(voter);

        // Move one block forward so the voter's votes (checkpointed at block 10)
        // are in the past before any proposal snapshots them.
        vm.roll(11);
    }

    // ════════════════════════════════════════════════════════════════════
    //  WIRING: is the DAO set up safely?
    // ════════════════════════════════════════════════════════════════════

    // Only the governor can schedule work in the timelock
    function test_GovernorIsProposerAndCanceller() public view {
        assertTrue(timelock.hasRole(timelock.PROPOSER_ROLE(), address(governor)));
        assertTrue(timelock.hasRole(timelock.CANCELLER_ROLE(), address(governor)));
    }

    // After setup, nobody but the timelock itself administers the timelock
    function test_DeployerHasNoAdmin() public view {
        assertFalse(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(this)));
        assertTrue(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(timelock)));
    }

    // ProtocolConfig permissions can only change through proposals
    function test_TimelockAdministersConfig() public view {
        assertTrue(config.hasRole(config.DEFAULT_ADMIN_ROLE(), address(timelock)));
        assertFalse(config.hasRole(config.DEFAULT_ADMIN_ROLE(), address(this)));
    }

    // The treasury lives in the timelock, not the governor
    function test_TreasuryHeldByTimelock() public view {
        assertEq(usdc.balanceOf(address(timelock)), TREASURY_USDC);
        assertEq(usdc.balanceOf(address(governor)), 0);
    }

    // The deployer can't bypass voting by scheduling directly in the timelock
    function test_DeployerCannotScheduleDirectly() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas,) = _transferProposal();
        bytes32 proposerRole = timelock.PROPOSER_ROLE();

        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, address(this), proposerRole
            )
        );
        timelock.scheduleBatch(targets, values, calldatas, bytes32(0), bytes32(0), MIN_DELAY);
    }

    // ════════════════════════════════════════════════════════════════════
    //  LIFECYCLE: the full happy path, one step at a time
    // ════════════════════════════════════════════════════════════════════

    // A treasury transfer goes propose -> vote -> queue -> execute and moves real USDC
    function test_FullLifecycle_TreasuryTransfer() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description) =
                        _transferProposal();
        bytes32 descriptionHash = keccak256(bytes(description));

        // ── PROPOSE ── (threshold is 0, so anyone could; we use the voter)
        vm.prank(voter);
        uint256 proposalId = governor.propose(targets, values, calldatas, description);

        // The proposal ID is just a hash of the four inputs: same inputs = same ID
        assertEq(proposalId, governor.hashProposal(targets, values, calldatas, descriptionHash));
        _assertState(proposalId, IGovernor.ProposalState.Pending);

        // ── VOTE ── voting opens the block AFTER the snapshot
        vm.roll(governor.proposalSnapshot(proposalId) + 1);
        _assertState(proposalId, IGovernor.ProposalState.Active);

        vm.prank(voter);
        governor.castVote(proposalId, 1); // 0 = Against, 1 = For, 2 = Abstain

        // Voting closes after the deadline block
        vm.roll(governor.proposalDeadline(proposalId) + 1);
        _assertState(proposalId, IGovernor.ProposalState.Succeeded);

        // ── QUEUE ── Governor calls timelock.scheduleBatch. Anyone can trigger this.
        // Note: queue/execute take the HASH of the description, not the string.
        governor.queue(targets, values, calldatas, descriptionHash);
        _assertState(proposalId, IGovernor.ProposalState.Queued);

        // ETA = when the timelock will allow execution (a TIMESTAMP, in seconds)
        uint256 eta = governor.proposalEta(proposalId);
        assertEq(eta, block.timestamp + MIN_DELAY);

        // ── EXECUTE ── after the delay. The TIMELOCK makes the call, so it is
        // msg.sender at MockUSDC and the USDC leaves the timelock's balance.
        vm.warp(eta);
        governor.execute(targets, values, calldatas, descriptionHash);
        _assertState(proposalId, IGovernor.ProposalState.Executed);

        assertEq(usdc.balanceOf(recipient), 50_000e6);
        assertEq(usdc.balanceOf(address(timelock)), TREASURY_USDC - 50_000e6);
    }

    // One proposal can batch several calls; they run in order, all-or-nothing.
    // Admin can GRANT a role but doesn't automatically HAVE it, so the timelock
    // grants itself PARAM_SETTER_ROLE first, then sets the fee.
    function test_FullLifecycle_ConfigChange() public {
        address[] memory targets = new address[](2);
        uint256[] memory values = new uint256[](2);
        bytes[] memory calldatas = new bytes[](2);

        targets[0] = address(config);
        calldatas[0] = abi.encodeCall(IAccessControl.grantRole, (config.PARAM_SETTER_ROLE(), address(timelock)));

        targets[1] = address(config);
        calldatas[1] = abi.encodeCall(ProtocolConfig.setFee, (500)); // 5%

        string memory description = "Enable fee setting and set protocol fee to 5%";

        uint256 proposalId = _passAndQueue(targets, values, calldatas, description);

        vm.warp(governor.proposalEta(proposalId));
        governor.execute(targets, values, calldatas, keccak256(bytes(description)));

        assertTrue(config.hasRole(config.PARAM_SETTER_ROLE(), address(timelock)));
        assertEq(config.feeBps(), 500);
    }

    // ════════════════════════════════════════════════════════════════════
    //  FAILURE CASES: the safety properties
    // ════════════════════════════════════════════════════════════════════

    // The timelock delay can't be skipped
    function test_CannotExecuteBeforeDelay() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description) =
                        _transferProposal();
        _passAndQueue(targets, values, calldatas, description);

        // No vm.warp: still inside the delay. The timelock rejects it.
        // (Bare expectRevert: the timelock's error encodes internal operation
        //  state bits; matching it exactly isn't the point of this test.)
        vm.expectRevert();
        governor.execute(targets, values, calldatas, keccak256(bytes(description)));

        assertEq(usdc.balanceOf(recipient), 0);
    }

    // If nobody votes, quorum isn't reached and the proposal fails
    function test_NoQuorumIsDefeated() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description) =
                        _transferProposal();

        vm.prank(voter);
        uint256 proposalId = governor.propose(targets, values, calldatas, description);

        vm.roll(governor.proposalDeadline(proposalId) + 1);
        _assertState(proposalId, IGovernor.ProposalState.Defeated);
    }

    // Against votes don't count toward quorum, and Against > For defeats it
    function test_AgainstVoteDefeats() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description) =
                        _transferProposal();

        vm.prank(voter);
        uint256 proposalId = governor.propose(targets, values, calldatas, description);

        vm.roll(governor.proposalSnapshot(proposalId) + 1);
        vm.prank(voter);
        governor.castVote(proposalId, 0); // Against

        vm.roll(governor.proposalDeadline(proposalId) + 1);
        _assertState(proposalId, IGovernor.ProposalState.Defeated);
    }

    // Tokens acquired AFTER the snapshot can't vote on that proposal
    function test_VotesAfterSnapshotDontCount() public {
        (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description) =
                        _transferProposal();

        vm.prank(voter);
        uint256 proposalId = governor.propose(targets, values, calldatas, description);

        // After the snapshot, a latecomer gets tokens and delegates
        address latecomer = makeAddr("latecomer");
        vm.roll(governor.proposalSnapshot(proposalId) + 1);
        token.transfer(latecomer, 500_000e18);
        vm.prank(latecomer);
        token.delegate(latecomer);

        // Their vote goes through but carries zero weight
        vm.prank(latecomer);
        uint256 weight = governor.castVote(proposalId, 1);
        assertEq(weight, 0);
    }

    // ════════════════════════════════════════════════════════════════════
    //  HELPERS
    // ════════════════════════════════════════════════════════════════════

    // Proposal: send 50,000 USDC from the treasury to `recipient`
    function _transferProposal()
    internal
    view
    returns (address[] memory targets, uint256[] memory values, bytes[] memory calldatas, string memory description)
    {
        targets = new address[](1);
        values = new uint256[](1); // 0 ETH sent with the call
        calldatas = new bytes[](1);

        targets[0] = address(usdc);
        // The calldata is exactly what your team's decoder will decode:
        // selector of transfer(address,uint256) + ABI-encoded args
        calldatas[0] = abi.encodeCall(IERC20.transfer, (recipient, 50_000e6));
        description = "Send 50,000 USDC to recipient";
    }

    // propose -> vote For -> roll past deadline -> queue. Returns the proposalId.
    function _passAndQueue(
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        string memory description
    ) internal returns (uint256 proposalId) {
        vm.prank(voter);
        proposalId = governor.propose(targets, values, calldatas, description);

        vm.roll(governor.proposalSnapshot(proposalId) + 1);
        vm.prank(voter);
        governor.castVote(proposalId, 1);

        vm.roll(governor.proposalDeadline(proposalId) + 1);
        governor.queue(targets, values, calldatas, keccak256(bytes(description)));
    }

    function _assertState(uint256 proposalId, IGovernor.ProposalState expected) internal view {
        assertEq(uint8(governor.state(proposalId)), uint8(expected));
    }
}