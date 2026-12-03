// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title ProtocolConfig
/// @notice small settings contract the dao controls
///
/// how it fits in:
///  - the timelock holds DEFAULT_ADMIN_ROLE, so role changes only happen through passed proposals
///  - gives proposals something besides money to change (permissions and parameters).
///    this is the stuff the security checker looks at
contract ProtocolConfig is AccessControl {
    //  roles
    // a role is just a bytes32 id. convention is keccak256 of the name
    bytes32 public constant PARAM_SETTER_ROLE = keccak256("PARAM_SETTER_ROLE");
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    // parameters
    // fee in basis points, 100 bps = 1%. capped so even a passed proposal cant set something crazy
    uint256 public constant MAX_FEE_BPS = 1000; // 10%
    uint256 public feeBps;
    bool public paused;

    // events
    // logged on every change so offchain tools (and the simulator) can see what happened
    event FeeUpdated(uint256 oldFee, uint256 newFee);
    event PausedSet(bool paused);

    // errors
    // custom errors are cheaper than require strings and tests can match them exactly
    error FeeTooHigh(uint256 requested, uint256 max);
    error ZeroAdmin();

    // admin is a param instead of msg.sender bc the deployer isnt the owner.
    // the deploy script deploys this but the timelock should own it, so we pass the timelock in
    constructor(address admin) {
        if (admin == address(0)) revert ZeroAdmin();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);

    }

    // only PARAM_SETTER_ROLE can change the fee. reverts if its over the cap
    function setFee(uint256 newFee) external onlyRole(PARAM_SETTER_ROLE) {
        if (newFee > MAX_FEE_BPS) revert FeeTooHigh(newFee, MAX_FEE_BPS);

        uint256 oldFee = feeBps;
        feeBps = newFee;
        emit FeeUpdated(oldFee, newFee);
    }

    // only PAUSER_ROLE can pause or unpause
    function setPaused(bool _paused) external onlyRole(PAUSER_ROLE) {
        paused = _paused;
        emit PausedSet(_paused);
    }
}