// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {GovToken} from "../src/GovToken.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {DAOGovernor} from "../src/DAOGovernor.sol";
import {ProtocolConfig} from "../src/ProtocolConfig.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IVotes} from "@openzeppelin/contracts/governance/utils/IVotes.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {ReviewManager} from "../src/ReviewManager.sol";

/// deploys and wires up the whole test dao on a local anvil chain
///   terminal 1: anvil
///   terminal 2: forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast
contract Deploy is Script {
    // anvils default mnemonic. these keys are PUBLIC so local use only
    string constant MNEMONIC = "test test test test test test test test test test test junk";

    uint256 constant MIN_DELAY = 60; // seconds
    uint256 constant TREASURY_USDC = 1_000_000e6;
    uint256 constant TREASURY_ETH = 10 ether;

    uint256 constant VOTER_A_GOV = 400_000e18; // 40%
    uint256 constant VOTER_B_GOV = 300_000e18; // 30%
    uint256 constant VOTER_C_GOV = 200_000e18; // 20%
    uint256 constant ATTACKER_GOV = 50_000e18; //  5%

    // where the json goes, relative to contracts/ (needs fs_permissions in foundry.toml)
    string constant DEPLOYMENTS_PATH = "./deployments.json";

    // contracts are stored up here instead of as local variables in run().
    // solidity can only juggle ~16 local variables at once ("stack too deep" error),
    // and run() already has 10 keys/addresses
    GovToken public token;
    TimelockController public timelock;
    DAOGovernor public governor;
    ProtocolConfig public config;
    MockUSDC public usdc;
    ReviewManager public reviewManager;

    // the chains block number when the script started. every deploy tx lands after this,
    // so teammates can scan for events starting here
    uint256 public deployStartBlock;

    // what forge script calls. deploys, then writes deployments.json for the team.
    // tests call deployDao() directly so they dont overwrite the file
    function run() external {
        deployDao();
        deployReviewManager(); // after the whole dao, so the dao addresses and proposal ids dont change
        _writeDeployments();
    }

    // this used to be run(). renamed and made public so tests can call it
    function deployDao() public {
        require(block.chainid == 31337, "Deploy: local anvil only");
        deployStartBlock = vm.getBlockNumber();

        // keys and addresses (anvil accounts 0-4)
        // deriveKey turns the mnemonic + index into a private key, vm.addr turns that into an address
        uint256 deployerKey = vm.deriveKey(MNEMONIC, 0);
        address deployer = vm.addr(deployerKey);

        uint256 voterAKey = vm.deriveKey(MNEMONIC, 1);
        address voterA = vm.addr(voterAKey);

        uint256 voterBKey = vm.deriveKey(MNEMONIC, 2);
        address voterB = vm.addr(voterBKey);

        uint256 voterCKey = vm.deriveKey(MNEMONIC, 3);
        address voterC = vm.addr(voterCKey);

        uint256 attackerKey = vm.deriveKey(MNEMONIC, 4);
        address attacker = vm.addr(attackerKey);

        // ════════════════════════════════════════════════════════════
        //  DEPLOYER: deploy + wire everything
        //  use `deployer` not address(this) in here. address(this) is the script itself,
        //  which isnt a real account on the chain
        // ════════════════════════════════════════════════════════════
        vm.startBroadcast(deployerKey);

        // 1. govtoken. constructor mints the whole supply to msg.sender, which is the deployer
        token = new GovToken();

        // 2. timelock. no proposers yet (governor doesnt exist yet), anyone can execute,
        //    deployer is admin for now just so it can wire roles in step 4
        address[] memory proposers = new address[](0);
        address[] memory executors = new address[](1);
        executors[0] = address(0); // address(0) = anyone can execute once the delay is up
        timelock = new TimelockController(MIN_DELAY, proposers, executors, deployer);

        // 3. governor. reads votes from the token and sends passed proposals to the timelock
        governor = new DAOGovernor(IVotes(address(token)), timelock);

        // 4. roles. governor is the only one who can schedule or cancel stuff in the timelock.
        //    then deployer gives up admin so nobody can skip the vote
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.grantRole(timelock.CANCELLER_ROLE(), address(governor));
        // v5 makes you pass your own address as a "yes im sure" check, has to equal msg.sender
        timelock.renounceRole(timelock.DEFAULT_ADMIN_ROLE(), deployer);

        // 5. protocolconfig. timelock gets DEFAULT_ADMIN_ROLE so only proposals can change roles
        config = new ProtocolConfig(address(timelock));

        // 6. treasury usdc. deploy the mock and mint straight to the timelock
        usdc = new MockUSDC();
        usdc.mint(address(timelock), TREASURY_USDC);

        // 10 eth to the treasury so proposals can actually use the values field
        _fundTreasuryEth();

        // 7. hand out gov
        token.transfer(voterA, VOTER_A_GOV);
        token.transfer(voterB, VOTER_B_GOV);
        token.transfer(voterC, VOTER_C_GOV);
        token.transfer(attacker, ATTACKER_GOV);
        // whatever the deployer has left (5%) goes to the treasury
        token.transfer(address(timelock), token.balanceOf(deployer));

        vm.stopBroadcast();

        //  VOTERS: each one self delegates from their own account
        //  (no delegate = no votes, same as in the tests
        _selfDelegate(voterAKey);
        _selfDelegate(voterBKey);
        _selfDelegate(voterCKey);
        _selfDelegate(attackerKey);

        //  outputs: addresses my teammates need
        console.log("GovToken:          ", address(token));
        console.log("MockUSDC:          ", address(usdc));
        console.log("TimelockController:", address(timelock));
        console.log("DAOGovernor:       ", address(governor));
        console.log("ProtocolConfig:    ", address(config));
    }

    // signs a delegate() call as the holder, pointing their votes at themselves.
    // has to be signed by them, you cant delegate someone elses tokens for them
    function _selfDelegate(uint256 key) internal {
        vm.startBroadcast(key);
        token.delegate(vm.addr(key));
        vm.stopBroadcast();
    }

    // deploys the ReviewManager and hands each pipeline stage its own anvil account.
    // runs AFTER deployDao() so every existing dao address stays the same.
    // the deployer stays admin of the ReviewManager so it can swap agent accounts later
    function deployReviewManager() public {
        uint256 deployerKey = vm.deriveKey(MNEMONIC, 0);
        address deployer = vm.addr(deployerKey);

        vm.startBroadcast(deployerKey);
        reviewManager = new ReviewManager(deployer, IGovernor(address(governor)));
        reviewManager.grantRole(reviewManager.COORDINATOR_ROLE(), deployer); // account 0
        reviewManager.grantRole(reviewManager.ANALYZER_ROLE(), _acct(6));
        reviewManager.grantRole(reviewManager.CHECKER_ROLE(), _acct(7));
        reviewManager.grantRole(reviewManager.EXPLAINER_ROLE(), _acct(8));
        reviewManager.grantRole(reviewManager.VERIFIER_ROLE(), _acct(9));
        reviewManager.grantRole(reviewManager.HUMAN_REVIEWER_ROLE(), _acct(2)); // voter B doubles as the human
        vm.stopBroadcast();

        console.log("ReviewManager:     ", address(reviewManager));
    }

    //  sends eth from whoever is broadcasting (the deployer) to the timelock.
    // the timelock has a receive() function so a plain transfer works
    function _fundTreasuryEth() internal {
        (bool ok,) = address(timelock).call{value: TREASURY_ETH}("");
        require(ok, "Deploy: eth to timelock failed");
    }

    // anvil account i's address (same mnemonic as everywhere else)
    function _acct(uint32 i) internal pure returns (address) {
        return vm.addr(vm.deriveKey(MNEMONIC, i));
    }

    // builds deployments.json out of smaller objects, then writes it
    function _writeDeployments() internal {
        string memory root = "deployments";
        vm.serializeUint(root, "chainId", block.chainid);
        vm.serializeUint(root, "deployStartBlock", deployStartBlock);
        vm.serializeString(root, "contracts", _contractsJson());
        vm.serializeString(root, "accounts", _accountsJson());
        vm.serializeString(root, "tokens", _tokensJson());
        vm.serializeString(root, "treasury", _treasuryJson());
        vm.serializeString(root, "governance", _governanceJson());
        vm.serializeString(root, "roles", _rolesJson());
        vm.serializeString(root, "reviewAgents", _reviewAgentsJson());
        vm.serializeString(root, "reviewStatuses", _reviewStatuses());
        string memory json = vm.serializeString(root, "reviewResolutions", _reviewResolutions());

        vm.writeJson(json, DEPLOYMENTS_PATH);
        console.log("wrote", DEPLOYMENTS_PATH);
    }

    //
    function _contractsJson() internal returns (string memory) {
        string memory o = "contracts";
        vm.serializeAddress(o, "GovToken", address(token));
        vm.serializeAddress(o, "TimelockController", address(timelock));
        vm.serializeAddress(o, "DAOGovernor", address(governor));
        vm.serializeAddress(o, "ProtocolConfig", address(config));
        vm.serializeAddress(o, "MockUSDC", address(usdc));
        return vm.serializeAddress(o, "ReviewManager", address(reviewManager));
    }

    // who is who. accounts 6-9 are reserved so theyre not in here
    function _accountsJson() internal returns (string memory) {
        string memory o = "accounts";
        vm.serializeAddress(o, "deployer", _acct(0));
        vm.serializeAddress(o, "voterA", _acct(1));
        vm.serializeAddress(o, "voterB", _acct(2));
        vm.serializeAddress(o, "voterC", _acct(3));
        vm.serializeAddress(o, "attacker", _acct(4));
        vm.serializeAddress(o, "grantee", _acct(5));
        return vm.serializeAddress(o, "treasury", address(timelock));
    }

    // decimals matter a lot for the decoder: 1_000_000 means 1 USDC but 0.000000000001 GOV
    function _tokensJson() internal returns (string memory) {
        string memory gov = "gov";
        vm.serializeAddress(gov, "address", address(token));
        vm.serializeString(gov, "symbol", token.symbol());
        vm.serializeUint(gov, "decimals", token.decimals());
        string memory govJson = vm.serializeString(gov, "totalSupply", vm.toString(token.totalSupply()));

        string memory u = "usdc";
        vm.serializeAddress(u, "address", address(usdc));
        vm.serializeString(u, "symbol", usdc.symbol());
        string memory usdcJson = vm.serializeUint(u, "decimals", usdc.decimals());

        vm.serializeString("tokens", "GOV", govJson);
        return vm.serializeString("tokens", "USDC", usdcJson);
    }

    // starting balances, all strings since theyre all huge in base units
    function _treasuryJson() internal returns (string memory) {
        string memory o = "treasury";
        vm.serializeAddress(o, "address", address(timelock));
        vm.serializeString(o, "usdc", vm.toString(usdc.balanceOf(address(timelock))));
        vm.serializeString(o, "gov", vm.toString(token.balanceOf(address(timelock)))); // not delegated
        return vm.serializeString(o, "eth", vm.toString(address(timelock).balance));
    }

    // the rules the simulator needs to fast forward through a proposal.
    // voting is in BLOCKS (token clock), the timelock delay is in SECONDS
    function _governanceJson() internal returns (string memory) {
        string memory o = "governance";
        vm.serializeString(o, "clockMode", governor.CLOCK_MODE());
        vm.serializeUint(o, "votingDelayBlocks", governor.votingDelay());
        vm.serializeUint(o, "votingPeriodBlocks", governor.votingPeriod());
        vm.serializeUint(o, "quorumNumerator", governor.quorumNumerator());
        vm.serializeUint(o, "quorumDenominator", governor.quorumDenominator());
        vm.serializeString(o, "proposalThreshold", vm.toString(governor.proposalThreshold()));
        return vm.serializeUint(o, "timelockMinDelaySeconds", timelock.getMinDelay());
    }

    // role name -> bytes32 id, so the decoder can show "grantRole(PAUSER_ROLE, ...)"
    // instead of a random looking hash
    function _rolesJson() internal returns (string memory) {
        string memory o = "roles";
        vm.serializeBytes32(o, "DEFAULT_ADMIN_ROLE", bytes32(0));
        vm.serializeBytes32(o, "PROPOSER_ROLE", timelock.PROPOSER_ROLE());
        vm.serializeBytes32(o, "EXECUTOR_ROLE", timelock.EXECUTOR_ROLE());
        vm.serializeBytes32(o, "CANCELLER_ROLE", timelock.CANCELLER_ROLE());
        vm.serializeBytes32(o, "PARAM_SETTER_ROLE", config.PARAM_SETTER_ROLE());
        vm.serializeBytes32(o, "PAUSER_ROLE", config.PAUSER_ROLE());
        // review manager roles
        vm.serializeBytes32(o, "COORDINATOR_ROLE", reviewManager.COORDINATOR_ROLE());
        vm.serializeBytes32(o, "ANALYZER_ROLE", reviewManager.ANALYZER_ROLE());
        vm.serializeBytes32(o, "CHECKER_ROLE", reviewManager.CHECKER_ROLE());
        vm.serializeBytes32(o, "EXPLAINER_ROLE", reviewManager.EXPLAINER_ROLE());
        vm.serializeBytes32(o, "VERIFIER_ROLE", reviewManager.VERIFIER_ROLE());
        return vm.serializeBytes32(o, "HUMAN_REVIEWER_ROLE", reviewManager.HUMAN_REVIEWER_ROLE());
    }

    // which anvil account plays each pipeline stage
    function _reviewAgentsJson() internal returns (string memory) {
        string memory o = "reviewAgents";
        vm.serializeAddress(o, "coordinator", _acct(0));
        vm.serializeAddress(o, "analyzer", _acct(6));
        vm.serializeAddress(o, "checker", _acct(7));
        vm.serializeAddress(o, "explainer", _acct(8));
        vm.serializeAddress(o, "verifier", _acct(9));
        return vm.serializeAddress(o, "humanReviewer", _acct(2));
    }

    // enum names in order, so index i in the json = value i on chain
    function _reviewStatuses() internal pure returns (string[] memory s) {
        s = new string[](10);
        (s[0], s[1], s[2], s[3], s[4]) = ("NONE", "CREATED", "ANALYZED", "CHECKED", "EXPLAINED");
        (s[5], s[6], s[7], s[8], s[9]) = ("VERIFIED", "PUBLISHED", "NEEDS_REVIEW", "FAILED", "CLOSED");
    }

    function _reviewResolutions() internal pure returns (string[] memory s) {
        s = new string[](5);
        (s[0], s[1], s[2]) = ("NONE", "ACCEPTED_CORRECTED", "UNRESOLVED");
        (s[3], s[4]) = ("OUT_OF_COVERAGE", "REANALYSIS_REQUESTED");
    }
}