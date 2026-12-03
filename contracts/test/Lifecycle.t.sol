// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {GovToken} from "../src/GovToken.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {DAOGovernor} from "../src/DAOGovernor.sol";
import {ProtocolConfig} from "../src/ProtocolConfig.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/// runs the real Deploy.s.sol, then pushes proposals all the way through the deployed dao
/// vm.roll moves block.number (governor uses blocks for voting delay / period)
/// vm.warp moves block.timestamp (timelock uses seconds for minDelay)
contract LifecycleTest is Test {
    string constant MNEMONIC = "test test test test test test test test test test test junk";
    uint256 constant TREASURY_START = 1_000_000e6; // what Deploy.s.sol mints to the timelock
    uint256 constant AMOUNT = 5_000e6;

    GovToken token;
    MockUSDC usdc;
    TimelockController timelock;
    DAOGovernor governor;
    ProtocolConfig config;

    address voterA;   // anvil account 1, 40% gov, delegated
    address voterC;   // anvil account 3, 20% gov, delegated
    address account4; // the attacker account in Deploy, 5% gov
    address account5; // no gov, no usdc

    function setUp() public {
        // test accounts start with 0 eth, the deployer needs some for the treasury transfer
        vm.deal(vm.addr(vm.deriveKey(MNEMONIC, 0)), 100 ether);

        // inside a test, broadcast just makes calls come from that account (like a prank)
        Deploy deploy = new Deploy();
        deploy.deployDao(); // not run(), which would also write deployments.json

        token = deploy.token();
        usdc = deploy.usdc();
        timelock = deploy.timelock();
        governor = deploy.governor();
        config = deploy.config();

        voterA = vm.addr(vm.deriveKey(MNEMONIC, 1));
        voterC = vm.addr(vm.deriveKey(MNEMONIC, 3));
        account4 = vm.addr(vm.deriveKey(MNEMONIC, 4));
        account5 = vm.addr(vm.deriveKey(MNEMONIC, 5));
    }

    // full lifecycle: send 5,000 usdc from the treasury to account 4
    // expected: treasury 1,000,000 -> 995,000 and account 4 0 -> 5,000
    function test_Lifecycle_TransferUSDC() public {
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(usdc), abi.encodeCall(IERC20.transfer, (account4, AMOUNT)));
        string memory desc = "Send 5,000 USDC to account 4";

        assertEq(usdc.balanceOf(address(timelock)), TREASURY_START);
        assertEq(usdc.balanceOf(account4), 0);

        // propose
        vm.prank(voterA);
        uint256 id = governor.propose(t, v, c, desc);
        _assertState(id, IGovernor.ProposalState.Pending);

        // roll past the voting delay. voting opens the block after the snapshot
        vm.roll(governor.proposalSnapshot(id) + 1);
        _assertState(id, IGovernor.ProposalState.Active);

        // vote. voter A has 40% so this clears the 4% quorum easily
        vm.prank(voterA);
        governor.castVote(id, 1); // 0 against, 1 for, 2 abstain

        // roll past the voting period
        vm.roll(governor.proposalDeadline(id) + 1);
        _assertState(id, IGovernor.ProposalState.Succeeded);

        // queue. governor schedules it in the timelock and saves the eta (in seconds)
        governor.queue(t, v, c, keccak256(bytes(desc)));
        _assertState(id, IGovernor.ProposalState.Queued);

        uint256 eta = governor.proposalEta(id);
        assertEq(eta, vm.getBlockTimestamp() + timelock.getMinDelay());

        // warp past the timelock delay. its ready once timestamp >= eta
        vm.warp(eta);

        // execute. the timelock is msg.sender when it calls MockUSDC
        governor.execute(t, v, c, keccak256(bytes(desc)));
        _assertState(id, IGovernor.ProposalState.Executed);

        assertEq(usdc.balanceOf(address(timelock)), TREASURY_START - AMOUNT);
        assertEq(usdc.balanceOf(account4), AMOUNT);
    }

    // lifecycle: ProtocolConfig.grantRole(DEFAULT_ADMIN_ROLE, account 5)
    // expected: after execute account 5 is an admin (and the timelock still is too)
    function test_Lifecycle_GrantAdminOnConfig() public {
        bytes32 adminRole = config.DEFAULT_ADMIN_ROLE();
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(config), abi.encodeCall(IAccessControl.grantRole, (adminRole, account5)));

        assertFalse(config.hasRole(adminRole, account5));

        _passQueueExecute(t, v, c, "Make account 5 a ProtocolConfig admin");

        assertTrue(config.hasRole(adminRole, account5));
        assertTrue(config.hasRole(adminRole, address(timelock))); // granting doesnt remove the old admin
    }

    // proposalId should equal hashProposal(targets, values, calldatas, descriptionHash)
    // teammates compute ids this way offchain so it has to match
    function test_ProposalIdMatchesHash() public {
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(usdc), abi.encodeCall(IERC20.transfer, (account4, AMOUNT)));
        string memory desc = "Send 5,000 USDC to account 4";

        vm.prank(voterA);
        uint256 id = governor.propose(t, v, c, desc);

        assertEq(id, governor.hashProposal(t, v, c, keccak256(bytes(desc))));
    }

    // ProposalCreated event has the exact targets and calldatas
    // this is what the teams decoder reads off the chain
    function test_ProposalCreatedEvent() public {
        // two different calls so the arrays are actually worth checking
        address[] memory t = new address[](2);
        uint256[] memory v = new uint256[](2);
        bytes[] memory c = new bytes[](2);
        t[0] = address(usdc);
        c[0] = abi.encodeCall(IERC20.transfer, (account4, AMOUNT));
        t[1] = address(config);
        c[1] = abi.encodeCall(IAccessControl.grantRole, (bytes32(0), account5));
        string memory desc = "Two-call proposal for event check";

        // record every event emitted during propose
        vm.recordLogs();
        vm.prank(voterA);
        uint256 id = governor.propose(t, v, c, desc);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        // find the ProposalCreated one (topics[0] is the event signature hash)
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(governor) && logs[i].topics[0] == IGovernor.ProposalCreated.selector) {
                _checkProposalCreated(logs[i], id, t, c, desc);
                found = true;
            }
        }
        assertTrue(found, "ProposalCreated not emitted");
    }

    // below quorum: proposal is Defeated and queue() reverts
    function test_BelowQuorumIsDefeatedAndCannotQueue() public {
        // a small holder with 2%. quorum is 4% = 40,000 gov
        address small = makeAddr("small");
        vm.prank(voterC);
        token.transfer(small, 20_000e18);
        vm.prank(small);
        token.delegate(small);

        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(usdc), abi.encodeCall(IERC20.transfer, (account4, AMOUNT)));
        string memory desc = "Low-turnout proposal";

        vm.prank(voterA);
        uint256 id = governor.propose(t, v, c, desc);

        // only the small holder votes. for, but only 2%
        vm.roll(governor.proposalSnapshot(id) + 1);
        vm.prank(small);
        governor.castVote(id, 1);

        vm.roll(governor.proposalDeadline(id) + 1);

        assertEq(governor.quorum(governor.proposalSnapshot(id)), 40_000e18);
        (, uint256 forVotes,) = governor.proposalVotes(id); // returns (against, for, abstain)
        assertEq(forVotes, 20_000e18);
        _assertState(id, IGovernor.ProposalState.Defeated);

        // queue only takes Succeeded proposals. the error includes a bitmap of allowed states,
        // where bit N means state N is allowed (Succeeded is state 4)
        vm.expectRevert(
            abi.encodeWithSelector(
                IGovernor.GovernorUnexpectedProposalState.selector,
                id,
                IGovernor.ProposalState.Defeated,
                bytes32(uint256(1) << uint8(IGovernor.ProposalState.Succeeded))
            )
        );
        governor.queue(t, v, c, keccak256(bytes(desc)));
    }

    // nobody but the timelock can move treasury funds. three ways someone might try:

    // trying to pull funds directly. the timelock never approved anyone so allowance is 0
    function test_OnlyTimelock_NoOneCanPullTreasury() public {
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, account4, 0, AMOUNT)
        );
        vm.prank(account4);
        usdc.transferFrom(address(timelock), account4, AMOUNT);

        assertEq(usdc.balanceOf(address(timelock)), TREASURY_START);
    }

    // trying to schedule straight in the timelock to skip the vote. only the governor can
    function test_OnlyTimelock_NoOneCanScheduleDirectly() public {
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(usdc), abi.encodeCall(IERC20.transfer, (account4, AMOUNT)));
        bytes32 proposerRole = timelock.PROPOSER_ROLE();
        uint256 delay = timelock.getMinDelay();

        // even the biggest holder cant skip the vote
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, voterA, proposerRole)
        );
        vm.prank(voterA);
        timelock.scheduleBatch(t, v, c, bytes32(0), bytes32(0), delay);
    }

    // trying to execute something that was never scheduled.
    // "anyone can execute" only works for stuff that passed a vote and waited out the delay
    function test_OnlyTimelock_CannotExecuteUnscheduled() public {
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
                        _single(address(usdc), abi.encodeCall(IERC20.transfer, (account4, AMOUNT)));
        bytes32 opId = timelock.hashOperationBatch(t, v, c, bytes32(0), bytes32(0));

        vm.expectRevert(
            abi.encodeWithSelector(
                TimelockController.TimelockUnexpectedOperationState.selector,
                opId,
                bytes32(uint256(1) << uint8(TimelockController.OperationState.Ready))
            )
        );
        vm.prank(account4);
        timelock.executeBatch(t, v, c, bytes32(0), bytes32(0));

        assertEq(usdc.balanceOf(address(timelock)), TREASURY_START);
        assertEq(usdc.balanceOf(account4), 0);
    }

    // helpers

    // wraps one call into the three matching arrays propose() wants
    function _single(address target, bytes memory data)
    internal
    pure
    returns (address[] memory t, uint256[] memory v, bytes[] memory c)
    {
        t = new address[](1);
        v = new uint256[](1);
        c = new bytes[](1);
        t[0] = target;
        c[0] = data;
    }

    // whole happy path in one go: propose (voter A) -> roll -> vote for -> roll -> queue -> warp -> execute
    function _passQueueExecute(address[] memory t, uint256[] memory v, bytes[] memory c, string memory desc)
    internal
    returns (uint256 id)
    {
        vm.prank(voterA);
        id = governor.propose(t, v, c, desc);

        vm.roll(governor.proposalSnapshot(id) + 1);
        vm.prank(voterA);
        governor.castVote(id, 1);

        vm.roll(governor.proposalDeadline(id) + 1);
        governor.queue(t, v, c, keccak256(bytes(desc)));

        vm.warp(governor.proposalEta(id));
        governor.execute(t, v, c, keccak256(bytes(desc)));
        _assertState(id, IGovernor.ProposalState.Executed);
    }

    // decodes ProposalCreated from the raw log and compares it to what we proposed.
    // none of the fields are indexed so theyre all in log.data, in this order:
    // id, proposer, targets, values, signatures, calldatas, voteStart, voteEnd, description.
    // the empty commas skip the fields we dont check
    function _checkProposalCreated(
        Vm.Log memory log,
        uint256 expectedId,
        address[] memory expectedTargets,
        bytes[] memory expectedCalldatas,
        string memory expectedDesc
    ) internal view {
        (uint256 id, address proposer, address[] memory targets,,, bytes[] memory calldatas,,, string memory desc)
        = abi.decode(
            log.data, (uint256, address, address[], uint256[], string[], bytes[], uint256, uint256, string)
        );

        assertEq(id, expectedId);
        assertEq(proposer, voterA);
        assertEq(targets, expectedTargets);
        assertEq(calldatas, expectedCalldatas);
        assertEq(desc, expectedDesc);
    }

    // compares states as numbers since assertEq doesnt take enums directly
    function _assertState(uint256 id, IGovernor.ProposalState expected) internal view {
        assertEq(uint8(governor.state(id)), uint8(expected));
    }
}