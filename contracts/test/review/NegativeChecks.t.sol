// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../../src/YewAccount.sol";
import {YewLaunchpad} from "../../src/YewLaunchpad.sol";
import {YewDex} from "../../src/YewDex.sol";
import {YewToken} from "../../src/YewToken.sol";
import {Signer} from "../utils/Signer.sol";

/// Attack ideas that did NOT work, kept as passing tests so the coverage claims in the review are checked, not asserted.
contract NegativeChecksTest is Test {
    YewLaunchpad lp;
    YewDex dex;
    address constant ALICE = address(0xA11CE);
    address constant EVE = address(0xE7E);

    function setUp() public {
        lp = new YewLaunchpad(3 ether, address(0x7EA5));
        dex = lp.dex();
        vm.deal(ALICE, 1000 ether);
        vm.deal(EVE, 1000 ether);
    }

    /// Buy the rest of the curve (graduating it) and dump everything into the freshly seeded pool in the same block:
    /// never profitable, because the pool (3 vE / 200M) is shallower than the curve's end reserves (4 vE / 266.7M).
    function testFuzz_graduationArbitrageNeverPays(uint256 pre) public {
        pre = bound(pre, 0, 9 ether);
        vm.prank(ALICE);
        (address t,) = lp.launch("Arb", "ARB", "", 0, block.timestamp + 60);
        if (pre != 0) {
            vm.prank(ALICE);
            try lp.buy{value: pre}(t, 0, block.timestamp + 60) {} catch {}
        }
        (,, bool graduated,,) = lp.curves(t);
        if (graduated) return;
        uint256 start = EVE.balance;
        vm.startPrank(EVE);
        (uint256 got,) = lp.buy{value: 100 ether}(t, 0, block.timestamp + 60);
        YewToken(t).approve(address(dex), got);
        dex.sell(t, got, 0, block.timestamp + 60);
        vm.stopPrank();
        assertLt(EVE.balance, start, "graduation arbitrage paid");
    }

    /// The "free last tokens" state (curve ETH already at the graduation target while tokens remain) is unreachable:
    /// after any trade on an open curve, costToGraduate is at least 1 wei.
    function testFuzz_costToGraduateNeverZeroOnAnOpenCurve(uint256 a, uint256 b, uint256 s) public {
        vm.prank(ALICE);
        (address t,) = lp.launch("Cost", "CST", "", 0, block.timestamp + 60);
        a = bound(a, 1, 9.2 ether);
        vm.prank(ALICE);
        lp.buy{value: a}(t, 0, block.timestamp + 60);
        (,, bool g,,) = lp.curves(t);
        if (g) return;
        uint256 bal = YewToken(t).balanceOf(ALICE);
        s = bound(s, 0, bal);
        if (s != 0) {
            vm.startPrank(ALICE);
            YewToken(t).approve(address(lp), s);
            try lp.sell(t, s, 0, block.timestamp + 60) {} catch {}
            vm.stopPrank();
        }
        b = bound(b, 1, lp.costToGraduate(t));
        if (b < lp.costToGraduate(t)) {
            vm.prank(ALICE);
            try lp.buy{value: b}(t, 0, block.timestamp + 60) {} catch {}
        }
        (,, g,,) = lp.curves(t);
        if (!g) assertGt(lp.costToGraduate(t), 0);
    }
}

/// Calldata tricks against the account: a `to` whose upper 96 bits are dirty but whose low 160 bits match the signed
/// target must not execute (it is rejected by the decoder, never run under a different digest).
contract CalldataTrickTest is Test {
    YewAccountFactory factory;
    Signer signer;
    YewAccount acct;
    address constant BOB = address(0xB0B);

    function setUp() public {
        factory = new YewAccountFactory();
        signer = new Signer(keccak256("calldata tricks"));
        uint256[] memory real = new uint256[](1);
        acct = YewAccount(payable(factory.create(signer.build(0, real), signer.seed())));
        vm.deal(address(acct), 10 ether);
    }

    function test_dirtyUpperBitsInCallTargetAreRejected() public {
        YewAccount.Call[] memory calls = new YewAccount.Call[](1);
        calls[0] = YewAccount.Call(BOB, 1 ether, "");
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 200_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        bytes memory data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
        // locate BOB's word inside the encoded calls and dirty its top byte
        uint256 at;
        for (uint256 i = 4; i + 32 <= data.length; i += 32) {
            bytes32 w;
            assembly {
                w := mload(add(add(data, 32), i))
            }
            if (w == bytes32(uint256(uint160(BOB)))) {
                at = i;
                break;
            }
        }
        assertGt(at, 0);
        data[at] = 0x01;
        (bool sent,) = address(acct).call(data);
        assertFalse(sent);
        assertEq(acct.next(), 0);
        assertEq(BOB.balance, 0);
    }
}
