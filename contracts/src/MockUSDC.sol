// SPDC-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockUSDC
/// @notice Test only stand-in for USDC. 6 decimals and anyone can mint
contract MockUSDC is ERC20 {
    constructor() ERC20("Mock USDC", "USDC") {}

    //real USDC uses 6 decimals so 1 USDC is 1,000,000 units
    function decimals() public pure override returns (uint8) {
        return 6;
    }

    //anyone can create tokens
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}