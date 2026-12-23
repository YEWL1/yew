// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../../src/YewAccount.sol";
import {Signer} from "../utils/Signer.sol";

/// REVIEW FINDING 2 (low), now a regression test.
///
/// The last key promised it "can always land", but its rotation used to go through the gas-capped batch call, so a
/// rotation signed with too small a batch gas could never land with any courier gas. With keys 0..1022 used, the only
/// way out was a second signature from one-time key 1023 over another digest: the key reuse the design exists to
/// prevent, and with the last key's free nonce and deadline fields an attacker holding both signatures could grind a
/// digest and rotate the account to a root of their own. Now the last key installs the next set directly, with no batch
/// call: the one signature lands, whatever batch gas it carries.
contract LastKeyRotationGasTest is Test {
    YewAccountFactory factory;
    Signer signer;
    YewAccount acct;
    address constant BOB = address(0xB0B);
    address constant COURIER = address(0xC0C0);

    function setUp() public {
        factory = new YewAccountFactory();
        signer = new Signer(keccak256("last key gas"));
        uint256[] memory real = new uint256[](2);
        real[0] = 1022;
        real[1] = 1023;
        acct = YewAccount(payable(factory.create(signer.build(0, real), signer.seed())));
        vm.deal(address(acct), 10 ether);
    }

    function _send(YewAccount.Call[] memory calls, YewAccount.Auth memory a) internal returns (bool) {
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.prank(COURIER);
        return acct.execute(calls, a, sig, path);
    }

    function test_lastKeyRotationLandsWhateverBatchGasItSigned() public {
        // the account has used every ordinary key; only the reserved last key is left
        YewAccount.Call[] memory pay = new YewAccount.Call[](1);
        pay[0] = YewAccount.Call(BOB, 1 ether, "");
        assertTrue(_send(pay, YewAccount.Auth(1022, 0, block.timestamp + 600, 100_000)));
        assertEq(acct.keysLeft(), 1);

        uint256[] memory real1 = new uint256[](1);
        bytes32 root1 = signer.build(1, real1);
        YewAccount.Call[] memory rot = new YewAccount.Call[](1);
        rot[0] = YewAccount.Call(address(acct), 0, abi.encodeCall(YewAccount.rotate, (root1)));

        // the wallet signs the rotation with a batch gas far below what any batch call would need
        YewAccount.Auth memory tight = YewAccount.Auth(1023, 0, 0, 4_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, rot, tight);
        bytes memory data = abi.encodeCall(YewAccount.execute, (rot, tight, sig, path));

        // too little gas for the transaction only fails it, with nothing spent
        vm.prank(COURIER);
        (bool sent,) = address(acct).call{gas: 30_000}(data);
        assertFalse(sent);
        assertEq(acct.next(), 1023);
        assertEq(acct.epoch(), 0);

        // with gas for the transaction, the very same signature lands: one signature from key 1023, never two
        uint256[3] memory gasLimits = [uint256(400_000), 5_000_000, 25_000_000];
        for (uint256 i; i < gasLimits.length; i++) {
            uint256 snap = vm.snapshotState();
            vm.prank(COURIER);
            (sent,) = address(acct).call{gas: gasLimits[i]}(data);
            assertTrue(sent);
            assertEq(acct.epoch(), 1);
            assertEq(acct.root(), root1);
            assertEq(acct.next(), 0);
            vm.revertToState(snap);
        }
    }
}
