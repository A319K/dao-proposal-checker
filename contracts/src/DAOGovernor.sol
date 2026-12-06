// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Governor} from "@openzeppelin/contracts/governance/Governor.sol";
import {GovernorSettings} from "@openzeppelin/contracts/governance/extensions/GovernorSettings.sol";
import {GovernorCountingSimple} from "@openzeppelin/contracts/governance/extensions/GovernorCountingSimple.sol";
import {GovernorVotes} from "@openzeppelin/contracts/governance/extensions/GovernorVotes.sol";
import {GovernorVotesQuorumFraction} from "@openzeppelin/contracts/governance/extensions/GovernorVotesQuorumFraction.sol";
import {GovernorTimelockControl} from "@openzeppelin/contracts/governance/extensions/GovernorTimelockControl.sol";
import {IVotes} from "@openzeppelin/contracts/governance/utils/IVotes.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @title DAOGovernor
/// @notice Runs the proposal lifecycle for the test DAO.
///
/// ROLE IN THE SYSTEM
///  - Owns NOTHING. Holds no USDC and no roles on ProtocolConfig.
///  - Reads voting power from GovToken (getPastVotes at each proposal's snapshot).
///  - When a vote passes, it asks the TimelockController to schedule the calls,
///    and later to execute them. The timelock is msg.sender at every target.
///  - Because it owns nothing, the DAO can replace it with a new Governor
///    (via a proposal) without moving any funds.
contract DAOGovernor is
    Governor,
    GovernorSettings,
    GovernorCountingSimple,
    GovernorVotes,
    GovernorVotesQuorumFraction,
    GovernorTimelockControl
{

    constructor(IVotes token, TimelockController timelock)
    Governor("DAOGovernor")
    GovernorSettings(
    1,  // votingDelay is 1 block between propose and voting opening
    200, // votingPeriod - voting stays open for 200 blocks (long enough that sample proposals stay Active for the demo)
    0   // proposalThreshold is 0 so anyone can propose
    )
    GovernorVotes(token)
    GovernorVotesQuorumFraction(4) // For + Abstain votes must reach 4% of total suppply
    GovernorTimelockControl(timelock)
    {}

    // ── Required overrides
    // solidity makes us pick when two parents both have a version
    // all of these just call super, which ends up at the extensions verision

    //governer vs settings - use the threshold from settings (0)
    function proposalThreshold()
    public
    view
    override(Governor, GovernorSettings)
    returns (uint256)
    {
        return super.proposalThreshold();
    }

    // The rest are Governor vs GovernorTimelockControl
    //timelock extension takes over queueing, executing, and cancelling

    function state(uint256 proposalId)
    public
    view
    override(Governor, GovernorTimelockControl)
    returns (ProposalState)
    {
        return super.state(proposalId);
    }

    // with a timelock every passed proposal has to be queued before it can execute
    function proposalNeedsQueuing(uint256 proposalId)
    public
    view
    override(Governor, GovernorTimelockControl)
    returns (bool)
    {
        return super.proposalNeedsQueuing(proposalId);
    }

    // queue() ends up calling timelock.scheduleBatch. returns when its ready to execute
    function _queueOperations(
        uint256 proposalId,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) returns (uint48) {
        return super._queueOperations(proposalId, targets, values, calldatas, descriptionHash);
    }

    // execute() ends up calling timelock.executeBatch. the timelock is the one making the calls
    function _executeOperations(
        uint256 proposalId,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) {
        super._executeOperations(proposalId, targets, values, calldatas, descriptionHash);
    }

    // cancelling also cancels it in the timelock if it was already queued
    function _cancel(
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        bytes32 descriptionHash
    ) internal override(Governor, GovernorTimelockControl) returns (uint256) {
        return super._cancel(targets, values, calldatas, descriptionHash);
    }

    // who actually acts for the dao. its the timelock not this contract
    function _executor()
    internal
    view
    override(Governor, GovernorTimelockControl)
    returns (address)
    {
        return super._executor();
    }
}