// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../src/YewAccount.sol";

/// @notice Batches signed by the browser's own code (client/account.js and client/hashsig.js, via
/// scripts/batch-vector.cjs) run in the real contracts: whatever the page signs is what the account checks.
/// test/account.test.cjs checks that the fixture is still what the browser code gives.
contract JsVectorTest is Test {
    address constant DEAD = 0x000000000000000000000000000000000000dEaD;
    string j;

    function setUp() public {
        j = vm.readFile("test/fixtures/js-batch.json");
    }

    function _batch(string memory b)
        internal
        view
        returns (YewAccount.Call[] memory calls, YewAccount.Auth memory a, bytes32[67] memory sig, bytes32[10] memory path)
    {
        address[] memory to = vm.parseJsonAddressArray(j, string.concat(b, ".to"));
        uint256[] memory value = vm.parseJsonUintArray(j, string.concat(b, ".value"));
        bytes[] memory data = vm.parseJsonBytesArray(j, string.concat(b, ".data"));
        calls = new YewAccount.Call[](to.length);
        for (uint256 i; i < to.length; i++) calls[i] = YewAccount.Call(to[i], value[i], data[i]);
        uint256[] memory au = vm.parseJsonUintArray(j, string.concat(b, ".auth"));
        a = YewAccount.Auth(au[0], au[1], au[2], au[3]);
        bytes32[] memory s = vm.parseJsonBytes32Array(j, string.concat(b, ".sig"));
        bytes32[] memory p = vm.parseJsonBytes32Array(j, string.concat(b, ".path"));
        assertEq(s.length, 67);
        assertEq(p.length, 10);
        for (uint256 i; i < 67; i++) sig[i] = s[i];
        for (uint256 i; i < 10; i++) path[i] = p[i];
    }

    function test_batchesSignedByTheBrowserCodeRunInTheContract() public {
        assertEq(vm.parseJsonUint(j, ".chainId"), block.chainid);
        address at = vm.parseJsonAddress(j, ".factory");
        deployCodeTo("YewAccount.sol:YewAccountFactory", at);
        YewAccountFactory f = YewAccountFactory(at);
        assertEq(f.initCodeHash(), vm.parseJsonBytes32(j, ".initCodeHash"), "the build changed: run node scripts/account-code.cjs and node scripts/batch-vector.cjs");

        bytes32 root0 = vm.parseJsonBytes32(j, ".root0");
        bytes32 seed = vm.parseJsonBytes32(j, ".seed");
        address acct = f.addressOf(root0, seed);
        assertEq(acct, vm.parseJsonAddress(j, ".account"), "the browser works out the same address");
        vm.deal(acct, 1 ether);

        // the first batch opens the account and pays 0.25 ETH
        (YewAccount.Call[] memory calls, YewAccount.Auth memory a, bytes32[67] memory sig, bytes32[10] memory path) = _batch(".b0");
        vm.expectEmit(true, true, false, true, acct);
        emit YewAccount.Executed(0, 0, 0);
        assertTrue(f.createAndExecute(root0, seed, calls, a, sig, path));
        assertEq(YewAccount(payable(acct)).digest(calls, a), vm.parseJsonBytes32(j, ".b0.digest"), "same digest both sides");
        assertEq(DEAD.balance, 0.25 ether);

        // the second goes straight to the open account
        (calls, a, sig, path) = _batch(".b1");
        assertEq(YewAccount(payable(acct)).digest(calls, a), vm.parseJsonBytes32(j, ".b1.digest"));
        assertTrue(YewAccount(payable(acct)).execute(calls, a, sig, path));
        assertEq(DEAD.balance, 0.25 ether + 1000);
        (, uint32 epoch, uint32 next, uint64 nonce,) = YewAccount(payable(acct)).state();
        assertEq(epoch, 0);
        assertEq(next, 2);
        assertEq(nonce, 2);

        // and neither signature works twice
        vm.expectRevert();
        YewAccount(payable(acct)).execute(calls, a, sig, path);
    }

    function test_aChangedByteInABrowserSignatureIsRefused() public {
        address at = vm.parseJsonAddress(j, ".factory");
        deployCodeTo("YewAccount.sol:YewAccountFactory", at);
        YewAccountFactory f = YewAccountFactory(at);
        bytes32 root0 = vm.parseJsonBytes32(j, ".root0");
        bytes32 seed = vm.parseJsonBytes32(j, ".seed");
        vm.deal(f.addressOf(root0, seed), 1 ether);
        (YewAccount.Call[] memory calls, YewAccount.Auth memory a, bytes32[67] memory sig, bytes32[10] memory path) = _batch(".b0");
        calls[0].value += 1; // one wei more than was signed
        vm.expectRevert();
        f.createAndExecute(root0, seed, calls, a, sig, path);
        calls[0].value -= 1;
        sig[66] = bytes32(uint256(sig[66]) ^ 1);
        vm.expectRevert();
        f.createAndExecute(root0, seed, calls, a, sig, path);
        sig[66] = bytes32(uint256(sig[66]) ^ 1);
        assertTrue(f.createAndExecute(root0, seed, calls, a, sig, path), "the untouched batch still lands");
    }
}
