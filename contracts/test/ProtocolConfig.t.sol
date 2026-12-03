// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProtocolConfig} from "../src/ProtocolConfig.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

contract ProtocolConfigTest is Test {
    ProtocolConfig config;

    address admin = makeAddr("admin"); // stands in for the timelock
    address setter = makeAddr("setter");
    address pauser = makeAddr("pauser");
    address rando = makeAddr("rando");

    // Re-declared here so the test can emit the "expected" event for vm.expectEmit
    event FeeUpdated(uint256 oldFee, uint256 newFee);

    function setUp() public {
        config = new ProtocolConfig(admin);

        // Only the admin can grant roles.
        // startPrank (not prank): config.PARAM_SETTER_ROLE() is itself an external
        // call, so a single vm.prank would be used up by that getter instead of grantRole.
        vm.startPrank(admin);
        config.grantRole(config.PARAM_SETTER_ROLE(), setter);
        config.grantRole(config.PAUSER_ROLE(), pauser);
        vm.stopPrank();
    }

    // The admin passed to the constructor controls roles; the deployer gets nothing
    function test_AdminSetInConstructor() public view {
        assertTrue(config.hasRole(config.DEFAULT_ADMIN_ROLE(), admin));
        assertFalse(config.hasRole(config.DEFAULT_ADMIN_ROLE(), address(this)));
    }

    // Deploying with no admin would freeze the contract forever, so it reverts
    function test_RevertsWithZeroAdmin() public {
        vm.expectRevert(ProtocolConfig.ZeroAdmin.selector);
        new ProtocolConfig(address(0));
    }

    // A PARAM_SETTER_ROLE holder can change the fee
    function test_SetterCanSetFee() public {
        vm.prank(setter);
        config.setFee(250);

        assertEq(config.feeBps(), 250);
    }

    // Someone without the role is rejected, and the error says who and which role
    function test_RandoCannotSetFee() public {
        bytes32 role = config.PARAM_SETTER_ROLE(); // read BEFORE the prank

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, rando, role)
        );
        vm.prank(rando);
        config.setFee(250);
    }

    // The cap holds even for an authorized setter
    function test_FeeAboveMaxReverts() public {
        uint256 max = config.MAX_FEE_BPS();

        vm.expectRevert(abi.encodeWithSelector(ProtocolConfig.FeeTooHigh.selector, max + 1, max));
        vm.prank(setter);
        config.setFee(max + 1);
    }

    // Boundary: exactly the max is allowed (> not >=)
    function test_FeeAtMaxAllowed() public {
        uint256 max = config.MAX_FEE_BPS();

        vm.prank(setter);
        config.setFee(max);

        assertEq(config.feeBps(), max);
    }

    // setFee logs old and new values, which is what the simulator will read
    function test_SetFeeEmitsEvent() public {
        vm.expectEmit(address(config));
        emit FeeUpdated(0, 250);

        vm.prank(setter);
        config.setFee(250);
    }

    // A PAUSER_ROLE holder can pause and unpause
    function test_PauserCanPauseAndUnpause() public {
        vm.prank(pauser);
        config.setPaused(true);
        assertTrue(config.paused());

        vm.prank(pauser);
        config.setPaused(false);
        assertFalse(config.paused());
    }

    // Revoking a role takes effect immediately (what a "remove access" proposal does)
    function test_AdminCanRevokeSetter() public {
        bytes32 role = config.PARAM_SETTER_ROLE();

        vm.prank(admin);
        config.revokeRole(role, setter);

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, setter, role)
        );
        vm.prank(setter);
        config.setFee(250);
    }
}