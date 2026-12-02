// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// ── 1. IMPORTS ──
import {Test} from "forge-std/Test.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract MockUSDCTest is Test {
    MockUSDC usdc;
    address treasury = makeAddr("treasury");

    function setUp() public {
        usdc = new MockUSDC();
    }


    // decimals should be 6, like real USDC
    function test_DecimalsIsSix() public view {
        assertEq(uint256(usdc.decimals()), 6);
    }

    // minting gives exactly the amount minted, and increases total supply
    function test_MintGivesBalance() public {
        usdc.mint(treasury, 100_000e6);
        assertEq(usdc.balanceOf(treasury), 100_000e6);
        assertEq(usdc.totalSupply(), 100_000e6);

    }

    function test_AmountsUseSixDecimals() public {
        usdc.mint(treasury, 1_000e6);

        uint256 wholeTokens = usdc.balanceOf(treasury) / 10 ** usdc.decimals();
        assertEq(wholeTokens, 1_000);
    }
}