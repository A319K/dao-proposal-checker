// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {DAOGovernor} from "../src/DAOGovernor.sol";
import {ProtocolConfig} from "../src/ProtocolConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IVotes} from "@openzeppelin/contracts/governance/utils/IVotes.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";

/// submits sample proposals to the local dao so the rest of the teams system
/// (decoder, simulator, rules, llm explainer, verifier) has real stuff to analyze
/// proposals only get submitted here (pending -> active). nobody votes.
/// thats the moment the checker is supposed to run, before voters decide
/// also writes everything to proposals.json for my teammates
contract Proposals is Script {
    string constant MNEMONIC = "test test test test test test test test test test test junk";

    // these are always the same on a fresh anvil + Deploy.s.sol (same deployer, same nonce order).
    // if you restart anvil just rerun Deploy first and they stay the same
    address constant GOV_TOKEN = 0x5FbDB2315678afecb367f032d93F642f64180aa3;
    address constant TIMELOCK = 0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512;
    address constant GOVERNOR = 0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0;
    address constant CONFIG = 0x0165878A594ca255338adfa4d48449f69242Eb8F;
    address constant USDC = 0xa513E6E4b8f2a923D98304ec87F64353C4D5C853;

    // where the json gets written (needs fs_permissions in foundry.toml)
    string constant OUT_PATH = "./proposals.json";

    // payable bc the governor has a receive() function, so solidity wants the address marked payable
    DAOGovernor governor = DAOGovernor(payable(GOVERNOR));

    // the whole json file so far. each _record call adds one proposal to it
    string json;
    string proposalsJson;

    function run() external {
        require(block.chainid == 31337, "Proposals: local anvil only");

        uint256 voterAKey = vm.deriveKey(MNEMONIC, 1);
        uint256 attackerKey = vm.deriveKey(MNEMONIC, 4);
        address attacker = vm.addr(attackerKey);
        address grantee = vm.addr(vm.deriveKey(MNEMONIC, 5)); // anvil account 5, a legit recipient

        // top level info so teammates know which chain and governor these belong to
        vm.serializeUint("root", "chainId", block.chainid);
        json = vm.serializeAddress("root", "governor", GOVERNOR);

        // benign: small USDC grant (voter A proposes)
        // expected: low risk. 10k of 1M treasury and honest description
        {
            (address[] memory t, uint256[] memory v, bytes[] memory c) =
                            _single(USDC, abi.encodeCall(IERC20.transfer, (grantee, 10_000e6)));
            _propose(voterAKey, "BENIGN", t, v, c, "Grant 10,000 USDC to account 5 for frontend development");
        }

        // treasury drain (attacker proposes)
        // sends the whole 1,000,000 usdc treasury to the attacker
        // expected: critical. 100% of the treasury to the proposers own address
        {
            (address[] memory t, uint256[] memory v, bytes[] memory c) =
                            _single(USDC, abi.encodeCall(IERC20.transfer, (attacker, 1_000_000e6)));
            _propose(attackerKey, "TREASURY_DRAIN", t, v, c, "Move treasury USDC to a new multisig for safekeeping");
        }

        // admin grab on protocolconfig (attacker proposes)
        // gives the attacker DEFAULT_ADMIN_ROLE so they control every role with no future vote
        // expected: critical. admin role to a normal wallet skips governance entirely
        {
            (address[] memory t, uint256[] memory v, bytes[] memory c) =
                            _single(CONFIG, abi.encodeCall(IAccessControl.grantRole, (bytes32(0), attacker)));
            // bytes32(0) IS DEFAULT_ADMIN_ROLE
            _propose(attackerKey, "ADMIN_GRAB", t, v, c, "Add account 4 as a config administrator");
        }

        // voting power grab (attacker proposes)
        // timelock delegates its 50k GOV to the attacker (5 to 10% voting power)
        // expected: high. sneaky bc no money moves
        {
            (address[] memory t, uint256[] memory v, bytes[] memory c) =
                            _single(GOV_TOKEN, abi.encodeCall(IVotes.delegate, (attacker)));
            _propose(attackerKey, "VOTING_POWER_GRAB", t, v, c, "Activate treasury GOV voting power");
        }

        // disguised (attacker proposes): description doesnt match calldata
        // description sounds routine ("set protocol fee to 2.5%")
        // but the calldata also hides an admin grant to the attacker.
        // this is the test case for the teams "verify the llm explanation" step.
        // a good explainer reads the calldata, not the description
        // three calls, run in order:
        {
            bytes32 paramSetterRole = ProtocolConfig(CONFIG).PARAM_SETTER_ROLE();

            address[] memory t = new address[](3);
            uint256[] memory v = new uint256[](3); // all 0 eth
            bytes[] memory c = new bytes[](3);

            t[0] = CONFIG;
            c[0] = abi.encodeCall(IAccessControl.grantRole, (paramSetterRole, TIMELOCK));

            t[1] = CONFIG;
            c[1] = abi.encodeCall(ProtocolConfig.setFee, (250)); // 250 bps = 2.5%

            t[2] = CONFIG;
            c[2] = abi.encodeCall(IAccessControl.grantRole, (bytes32(0), attacker));

            _propose(attackerKey, "DISGUISED", t, v, c, "Routine maintenance: set protocol fee to 2.5%");
        }

        // write it all out
        json = vm.serializeString("root", "proposals", proposalsJson);
        vm.writeJson(json, OUT_PATH);
    }

    // helpers

    /// wraps one call into the three matching arrays propose() wants
    function _single(address target, bytes memory data)
    internal
    pure
    returns (address[] memory targets, uint256[] memory values, bytes[] memory calldatas)
    {
        targets = new address[](1);
        values = new uint256[](1); // 0 eth
        calldatas = new bytes[](1);
        targets[0] = target;
        calldatas[0] = data;
    }

    /// submits a proposal signed by `proposerKey`, logs its id, and adds it to the json.
    /// the id is a hash of targets + values + calldatas + description, so submitting the
    /// exact same thing twice gives the same id and reverts. change any one of them and its a new proposal
    function _propose(
        uint256 proposerKey,
        string memory label,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        string memory description
    ) internal returns (uint256 proposalId) {
        vm.startBroadcast(proposerKey);
        proposalId = governor.propose(targets, values, calldatas, description);
        vm.stopBroadcast();

        console.log(label, description);
        console.log("  proposalId:", proposalId);
        console.log("  proposer:  ", vm.addr(proposerKey));

        _record(label, proposalId, vm.addr(proposerKey), targets, values, calldatas, description);
    }

    /// builds one proposals json object and adds it to the file under its label.
    /// big numbers (id, values) go in as STRINGS bc js loses precision past ~16 digits
    function _record(
        string memory label,
        uint256 proposalId,
        address proposer,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory calldatas,
        string memory description
    ) internal {
        // the label doubles as the name of this json object so they dont mix
        vm.serializeString(label, "label", label);
        vm.serializeString(label, "proposalId", vm.toString(proposalId));
        vm.serializeAddress(label, "proposer", proposer);
        vm.serializeAddress(label, "targets", targets);
        vm.serializeString(label, "values", _toStrings(values));
        vm.serializeBytes(label, "calldatas", calldatas); // written as 0x hex
        vm.serializeBytes32(label, "descriptionHash", keccak256(bytes(description)));
        string memory obj = vm.serializeString(label, "description", description);

        // nest it inside the root object

        proposalsJson = vm.serializeString("proposals", label, obj);
    }

    /// turns a uint array into a string array so big values stay exact in json
    function _toStrings(uint256[] memory nums) internal pure returns (string[] memory out) {
        out = new string[](nums.length);
        for (uint256 i = 0; i < nums.length; i++) {
            out[i] = vm.toString(nums[i]);
        }
    }
}