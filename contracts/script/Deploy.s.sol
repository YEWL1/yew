// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {YewAccountFactory} from "../src/YewAccount.sol";
import {YewLaunchpad} from "../src/YewLaunchpad.sol";

/// @notice Deploys the account factory and the launchpad, which deploys its own DEX: three contracts in two transactions.
/// None of them has an owner, so once this has run nobody can change, pause, upgrade or drain them, the deployer included.
///
/// Settings, from the environment (scripts/deploy.cjs fills them from the keys file and never prints a key):
///   DEPLOYER_KEY   a fresh key: its nonces 0 and 1 fix the factory's and the launchpad's addresses
///   TREASURY_ROOT  first key root and seed of the YEW account that receives the treasury half of the fee;
///   TREASURY_SEED  the factory itself works out its address. Or set TREASURY to a plain address instead.
///   VIRTUAL_ETH    the curve's virtual ETH, default 3 ether
///
/// Without --broadcast this is a dry run: it prints what it would deploy, forge prints the gas, nothing is sent and
/// nothing is written. With --broadcast it writes deployments/ink.json on Ink (deployments/chain-<id>.json on any other
/// chain), which the website reads.
contract Deploy is Script {
    uint256 internal constant INK = 57073;

    function run() external {
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address deployer = vm.addr(key);
        uint256 virtualEth = vm.envOr("VIRTUAL_ETH", uint256(3 ether));
        require(vm.getNonce(deployer) == 0, "use a fresh deployer key: its nonces 0 and 1 fix the addresses");
        uint256 startBlock = block.number;

        vm.startBroadcast(key);
        YewAccountFactory factory = new YewAccountFactory();
        address treasury = _treasury(factory);
        YewLaunchpad lp = new YewLaunchpad(virtualEth, treasury);
        vm.stopBroadcast();

        address dex = address(lp.dex());
        require(address(factory) == vm.computeCreateAddress(deployer, 0), "factory address");
        require(address(lp) == vm.computeCreateAddress(deployer, 1), "launchpad address");
        require(dex == vm.computeCreateAddress(address(lp), 1), "dex address");
        require(lp.treasury() == treasury && lp.virtualEth() == virtualEth, "launchpad settings");

        console.log("chain", block.chainid);
        console.log("deployer", deployer);
        console.log("factory", address(factory));
        console.log("launchpad", address(lp));
        console.log("dex", dex);
        console.log("treasury", treasury);
        console.log("virtual ETH (wei)", virtualEth);
        console.log("account init code hash");
        console.logBytes32(factory.initCodeHash());

        if (!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) && !vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            console.log("dry run: nothing was sent and nothing was written");
            return;
        }
        string memory j = "deployment";
        vm.serializeUint(j, "chainId", block.chainid);
        vm.serializeAddress(j, "factory", address(factory));
        vm.serializeAddress(j, "launchpad", address(lp));
        vm.serializeAddress(j, "dex", dex);
        vm.serializeAddress(j, "treasury", treasury);
        vm.serializeAddress(j, "deployer", deployer);
        vm.serializeBytes32(j, "initCodeHash", factory.initCodeHash());
        vm.serializeString(j, "virtualEth", vm.toString(virtualEth));
        string memory out = vm.serializeUint(j, "startBlock", startBlock);
        string memory path = block.chainid == INK
            ? "deployments/ink.json"
            : string.concat("deployments/chain-", vm.toString(block.chainid), ".json");
        vm.writeJson(out, path);
        console.log("wrote", path);
    }

    function _treasury(YewAccountFactory factory) internal view returns (address) {
        bytes32 root = vm.envOr("TREASURY_ROOT", bytes32(0));
        if (root != bytes32(0)) return factory.addressOf(root, vm.envBytes32("TREASURY_SEED"));
        address t = vm.envAddress("TREASURY");
        require(t != address(0), "set TREASURY_ROOT and TREASURY_SEED, or TREASURY");
        return t;
    }
}
