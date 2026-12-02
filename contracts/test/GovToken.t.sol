// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {GovToken} from "../src/GovToken.sol";
import {Votes} from "@openzeppelin/contracts/governance/utils/Votes.sol";


contract GovTokenTest is Test {
    GovToken token;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    uint256 supply;

    function setUp() public {
        token = new GovToken();
        supply = token.INITIAL_SUPPLY();
    }

    // 1. holder starts with the whole supply
    function test_InitialSupplyGoesToDeployer() public {
        assertEq(token.totalSupply(), supply);
        assertEq(token.balanceOf(address(this)), supply);
    }

    // 2. balance without delegation = zero voting power
    function test_NoVotesBeforeDelegating() public {
        assertEq(token.balanceOf(address(this)), supply);
        assertEq(token.getVotes(address(this)), 0);
    }

    // 3. self-delegation activates voting power
    function test_SelfDelegateGivesVotes() public {
        token.delegate(address(this));

        assertEq(token.delegates(address(this)), address(this));
        assertEq(token.getVotes(address(this)), supply);
    }

    // 4. transfer to a non-delegated account
    function test_TransferMovesVotesAway() public {
        token.delegate(address(this));
        token.transfer(bob, supply / 2);

        assertEq(token.getVotes(address(this)), supply / 2);
        //bob has tokens but never delegated -> no votes
        assertEq(token.balanceOf(bob), supply / 2);
        assertEq(token.getVotes(bob), 0);
    }

    // 5. snapshots don't change when balances change later
    function test_PastVotesAreFrozen() public {
        token.delegate(address(this));
        uint256 snapshot = block.number;

        vm.roll(block.number + 1);
        token.transfer(bob, supply / 2);

        vm.roll(block.number + 1);

        assertEq(token.getPastVotes(address(this), snapshot), supply);
        assertEq(token.getVotes(address(this)), supply / 2);
    }

    // 6. you can't look up the present or future
    function test_PastVotesRevertsForCurrentBlock() public {
        vm.expectRevert(abi.encodeWithSelector(
            Votes.ERC5805FutureLookup.selector,
            block.number,
            uint48(block.number)
        )
        );
        token.getPastVotes(address(this), block.number);
    }

    //7 delegating to someone else gives them the votes
    function test_DelegateToAnotherAccount() public {
        token.delegate(alice);

        assertEq(token.getVotes(alice), supply);
        assertEq(token.getVotes(address(this)), 0);
        assertEq(token.balanceOf(alice), 0);
    }
}