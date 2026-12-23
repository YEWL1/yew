// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../src/YewAccount.sol";
import {HashSig} from "../src/HashSig.sol";
import {Signer} from "./utils/Signer.sol";

contract Sink {
    uint256 public hits;

    function hit() external payable {
        hits++;
    }

    function boom() external pure {
        revert("boom");
    }

    function loud(uint256 size) external pure {
        assembly {
            mstore(0, 0x6c6f7564)
            revert(0, size)
        }
    }

    function burn(uint256 rounds) external {
        for (uint256 i; i < rounds; i++) hits = uint256(keccak256(abi.encode(hits, i)));
    }
}

/// Calls back into the account while a batch runs, with a batch of its own that was signed for real.
contract Reenter {
    YewAccount public acct;
    bytes public payload;
    bool public reverted;

    function arm(YewAccount a, bytes calldata p) external {
        acct = a;
        payload = p;
    }

    function poke() external {
        (bool ok,) = address(acct).call(payload);
        reverted = !ok;
        require(ok, "reentry refused");
    }
}

/// Calls the sink with all the gas it has and swallows an out-of-gas failure: the kind of batch an after-the-fact gas
/// check cannot judge.
contract Catcher {
    Sink public immutable sink;
    bool public starved;

    constructor(Sink s) {
        sink = s;
    }

    function tryBurn(uint256 rounds) external {
        try sink.burn(rounds) {} catch {
            starved = true;
        }
    }
}

/// A call that fails while the gate is shut.
contract Gate {
    bool public shut;

    function close() external {
        shut = true;
    }

    function open() external {
        shut = false;
    }

    function pass() external view {
        require(!shut, "closed");
    }
}

/// Exposes the library so a fuzz test can call it with calldata.
contract Verifier {
    function rootOf(bytes32 seed, uint256 epoch, uint256 key, bytes32 d, bytes32[67] calldata sig, bytes32[10] calldata path) external pure returns (bytes32) {
        return HashSig.rootOf(seed, epoch, key, d, sig, path);
    }
}

contract AccountBase is Test {
    YewAccountFactory factory;
    Signer signer;
    YewAccount acct;
    address constant BOB = address(0xB0B);
    address constant COURIER = address(0xC0C0);
    uint256 constant GAS = 500_000;

    function setUp() public virtual {
        factory = new YewAccountFactory();
        signer = new Signer(keccak256("yew test account"));
        uint256[] memory real = new uint256[](14);
        for (uint256 i; i < 10; i++) real[i] = i;
        real[10] = 500;
        real[11] = 501;
        real[12] = 1022;
        real[13] = 1023;
        bytes32 root = signer.build(0, real);
        acct = YewAccount(payable(factory.create(root, signer.seed())));
        vm.deal(address(acct), 10 ether);
    }

    function one(address to, uint256 value, bytes memory data) internal pure returns (YewAccount.Call[] memory calls) {
        calls = new YewAccount.Call[](1);
        calls[0] = YewAccount.Call(to, value, data);
    }

    function auth(uint256 key, uint256 nonce) internal view returns (YewAccount.Auth memory) {
        return YewAccount.Auth(key, nonce, block.timestamp + 600, GAS);
    }

    function send(YewAccount.Call[] memory calls, YewAccount.Auth memory a) internal returns (bool) {
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.prank(COURIER);
        return acct.execute(calls, a, sig, path);
    }
}

contract YewAccountTest is AccountBase {
    function test_sendsEthOnASignature() public {
        assertTrue(send(one(BOB, 1 ether, ""), auth(0, 0)));
        assertEq(BOB.balance, 1 ether);
        assertEq(acct.next(), 1);
        assertEq(acct.nonce(), 1);
        assertEq(acct.keysLeft(), 1023);
    }

    function test_courierGetsNothingAndNeedsNoRole() public {
        uint256 before = COURIER.balance;
        address stranger = address(0x5157);
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.prank(stranger);
        assertTrue(acct.execute(calls, a, sig, path));
        assertEq(COURIER.balance, before);
        assertEq(stranger.balance, 0);
    }

    function test_rejectsATamperedSignature() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        sig[13] = bytes32(uint256(sig[13]) ^ 1);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, a, sig, path);
        (sig, path) = signer.signBatch(acct, calls, a);
        path[4] = bytes32(uint256(path[4]) ^ 1);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, a, sig, path);
        assertEq(acct.next(), 0);
    }

    function test_signatureCoversEveryPartOfTheBatch() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, hex"1234");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);

        YewAccount.Call[] memory other = one(address(0xBAD), 1 ether, hex"1234");
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(other, a, sig, path);
        other = one(BOB, 2 ether, hex"1234");
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(other, a, sig, path);
        other = one(BOB, 1 ether, hex"1235");
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(other, a, sig, path);

        YewAccount.Auth memory b = YewAccount.Auth(a.key, a.nonce, a.deadline + 1, a.gas);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, b, sig, path);
        b = YewAccount.Auth(a.key, a.nonce, a.deadline, a.gas + 1);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, b, sig, path);
        b = YewAccount.Auth(1, a.nonce, a.deadline, a.gas);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, b, sig, path);

        uint256 id = block.chainid;
        vm.chainId(1);
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, a, sig, path);
        vm.chainId(id);
        assertTrue(acct.execute(calls, a, sig, path));
    }

    function test_signatureForOneAccountFailsOnAnother() public {
        Signer s2 = new Signer(keccak256("another account"));
        uint256[] memory real = new uint256[](1);
        bytes32 root2 = s2.build(0, real);
        YewAccount other = YewAccount(payable(factory.create(root2, s2.seed())));
        vm.deal(address(other), 10 ether);
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.expectRevert(YewAccount.BadSignature.selector);
        other.execute(calls, a, sig, path);
    }

    function test_aSignatureCannotBeReplayed() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        assertTrue(acct.execute(calls, a, sig, path));
        vm.expectRevert(YewAccount.KeySpent.selector);
        acct.execute(calls, a, sig, path);
        assertEq(BOB.balance, 1 ether);
    }

    /// ECHO bug 1: one one-time key signed two different batches. A signer may still make that mistake, but only one of
    /// the two can ever land, in either order, and a skipped one still burns the key.
    function test_oneKeyCanNeverAuthoriseTwoBatches() public {
        YewAccount.Call[] memory x = one(BOB, 1 ether, "");
        YewAccount.Call[] memory y = one(BOB, 2 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sx, bytes32[10] memory px) = signer.signBatch(acct, x, a);
        (bytes32[67] memory sy, bytes32[10] memory py) = signer.signBatch(acct, y, a);
        assertTrue(acct.execute(y, a, sy, py));
        vm.expectRevert(YewAccount.KeySpent.selector);
        acct.execute(x, a, sx, px);
        assertEq(BOB.balance, 2 ether);

        // the same key, signed for a batch that turns out stale: it is skipped, and the key is still gone
        YewAccount.Auth memory stale = auth(1, 0);
        (bytes32[67] memory s1, bytes32[10] memory p1) = signer.signBatch(acct, x, stale);
        assertFalse(acct.execute(x, stale, s1, p1));
        YewAccount.Auth memory fresh = auth(1, 1);
        (bytes32[67] memory s2, bytes32[10] memory p2) = signer.signBatch(acct, x, fresh);
        vm.expectRevert(YewAccount.KeySpent.selector);
        acct.execute(x, fresh, s2, p2);
        assertEq(BOB.balance, 2 ether);
    }

    /// ECHO bug 2: a key was spent when a batch arrived with too little gas. Here a courier that sends less than the
    /// batch needs only makes the transaction fail: the key is still good, and the same signature goes through later.
    function test_tooLittleGasCannotSpendAKey() public {
        Sink sink = new Sink();
        YewAccount.Call[] memory calls = one(address(sink), 0, abi.encodeCall(Sink.burn, (2000)));
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 1_200_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        bytes memory data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
        for (uint256 g = 250_000; g < 1_350_000; g += 100_000) {
            vm.prank(COURIER);
            (bool sent,) = address(acct).call{gas: g}(data);
            assertFalse(sent);
            assertEq(acct.next(), 0, "key spent by a starved batch");
            assertEq(acct.nonce(), 0);
            assertEq(sink.hits(), 0);
        }
        vm.prank(COURIER);
        (bool done, bytes memory ret) = address(acct).call{gas: 1_800_000}(data);
        assertTrue(done);
        assertTrue(abi.decode(ret, (bool)));
        assertEq(acct.next(), 1);
        assertGt(sink.hits(), 0);
    }

    /// The sharper form of the same attack: a batch that catches its own out-of-gas failure deep inside, so a check made
    /// after the batch cannot see it. Whatever gas the courier sends, the batch either does exactly what it does with
    /// plenty of gas, or the transaction fails and the key stays good.
    function test_courierGasNeverChangesWhatTheBatchDoes() public {
        Sink sink = new Sink();
        Catcher catcher = new Catcher(sink);
        YewAccount.Call[] memory calls = one(address(catcher), 0, abi.encodeCall(Catcher.tryBurn, (2000)));
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 1_200_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        bytes memory data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
        uint256 landed;
        for (uint256 g = 200_000; g < 3_000_000; g += 25_000) {
            uint256 snap = vm.snapshotState();
            vm.prank(COURIER);
            (bool sent,) = address(acct).call{gas: g}(data);
            if (sent) {
                landed++;
                assertEq(catcher.starved(), false, "the batch ran short of gas and the key was spent");
                assertGt(sink.hits(), 0);
                assertEq(acct.next(), 1);
            } else {
                assertEq(acct.next(), 0);
            }
            vm.revertToState(snap);
        }
        assertGt(landed, 0);
    }

    /// A batch that fails fails its whole transaction: nothing moves and neither the key nor the nonce is spent, so the
    /// same signature lands once its calls would succeed. Nobody can make a batch fail and burn its key.
    function test_aFailingBatchFailsItsTransactionAndSpendsNothing() public {
        Sink sink = new Sink();
        Gate gate = new Gate();
        YewAccount.Call[] memory calls = new YewAccount.Call[](3);
        calls[0] = YewAccount.Call(BOB, 1 ether, "");
        calls[1] = YewAccount.Call(address(sink), 0, abi.encodeCall(Sink.hit, ()));
        calls[2] = YewAccount.Call(address(gate), 0, abi.encodeCall(Gate.pass, ()));
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        gate.close();
        vm.expectRevert(abi.encodeWithSelector(YewAccount.CallFailed.selector, 2, abi.encodeWithSignature("Error(string)", "closed")));
        acct.execute(calls, a, sig, path);
        assertEq(BOB.balance, 0);
        assertEq(sink.hits(), 0);
        assertEq(acct.next(), 0);
        assertEq(acct.nonce(), 0);
        gate.open();
        vm.expectEmit(true, true, false, true, address(acct));
        emit YewAccount.Executed(0, 0, 0);
        assertTrue(acct.execute(calls, a, sig, path));
        assertEq(BOB.balance, 1 ether);
        assertEq(sink.hits(), 1);
        assertEq(acct.next(), 1);
        assertEq(acct.nonce(), 1);
    }

    /// A batch whose own frame runs out of the gas it was signed with fails with BatchOutOfGas, and spends nothing.
    function test_aBatchThatRunsOutOfItsSignedGasFailsCleanly() public {
        YewAccount.Call[] memory calls = new YewAccount.Call[](300);
        for (uint256 i; i < 300; i++) calls[i] = YewAccount.Call(BOB, 0, "");
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 30_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.expectRevert(YewAccount.BatchOutOfGas.selector);
        acct.execute(calls, a, sig, path);
        assertEq(acct.next(), 0);
    }

    /// A call that fails with an enormous reason only ever passes on its first 256 bytes.
    function test_aLongReasonIsCut() public {
        Sink sink = new Sink();
        YewAccount.Call[] memory calls = one(address(sink), 0, abi.encodeCall(Sink.loud, (5000)));
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        (bool sent, bytes memory ret) = address(acct).call(abi.encodeCall(YewAccount.execute, (calls, a, sig, path)));
        assertFalse(sent);
        assertEq(bytes4(ret), YewAccount.CallFailed.selector);
        assertEq(ret.length, 4 + 32 * 3 + 256);
        bytes memory body = new bytes(ret.length - 4);
        for (uint256 i; i < body.length; i++) body[i] = ret[i + 4];
        (uint256 index, bytes memory reason) = abi.decode(body, (uint256, bytes));
        assertEq(index, 0);
        assertEq(reason.length, 256);
    }

    function test_replacedBatchIsSkipped() public {
        YewAccount.Call[] memory first = one(BOB, 1 ether, "");
        YewAccount.Call[] memory second = one(BOB, 3 ether, "");
        YewAccount.Auth memory a0 = auth(0, 0);
        YewAccount.Auth memory a1 = auth(1, 0); // same nonce, next key: a replacement
        (bytes32[67] memory s0, bytes32[10] memory p0) = signer.signBatch(acct, first, a0);
        (bytes32[67] memory s1, bytes32[10] memory p1) = signer.signBatch(acct, second, a1);
        assertTrue(acct.execute(first, a0, s0, p0));
        vm.expectEmit(true, true, false, true, address(acct));
        emit YewAccount.Skipped(0, 1, 0);
        assertFalse(acct.execute(second, a1, s1, p1));
        assertEq(BOB.balance, 1 ether);
        assertEq(acct.next(), 2);
        assertEq(acct.nonce(), 1);
    }

    function test_aFutureNonceWaitsWithoutSpendingItsKey() public {
        YewAccount.Call[] memory later = one(BOB, 2 ether, "");
        YewAccount.Auth memory aLater = auth(1, 1);
        (bytes32[67] memory sl, bytes32[10] memory pl) = signer.signBatch(acct, later, aLater);
        vm.expectRevert(YewAccount.NotYet.selector);
        acct.execute(later, aLater, sl, pl);
        assertEq(acct.next(), 0);
        assertTrue(send(one(BOB, 1 ether, ""), auth(0, 0)));
        assertTrue(acct.execute(later, aLater, sl, pl));
        assertEq(BOB.balance, 3 ether);
    }

    function test_aLateBatchIsSkippedAndSpendsItsKey() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.warp(a.deadline + 1);
        assertFalse(acct.execute(calls, a, sig, path));
        assertEq(BOB.balance, 0);
        assertEq(acct.next(), 1);
        assertEq(acct.nonce(), 0);
    }

    function test_keysGoForwardOnly() public {
        assertTrue(send(one(BOB, 1 ether, ""), auth(5, 0)));
        assertEq(acct.next(), 6);
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(3, 1);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        vm.expectRevert(YewAccount.KeySpent.selector);
        acct.execute(calls, a, sig, path);
        YewAccount.Auth memory bad = auth(1024, 1);
        vm.expectRevert(YewAccount.NoSuchKey.selector);
        acct.execute(calls, bad, sig, path);
    }

    function test_theLastKeyOnlyRotatesAndAlwaysCan() public {
        YewAccount.Call[] memory pay = one(BOB, 1 ether, "");
        YewAccount.Auth memory last = auth(1023, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, pay, last);
        vm.expectRevert(YewAccount.LastKeyRotates.selector);
        acct.execute(pay, last, sig, path);

        uint256[] memory real = new uint256[](2);
        real[1] = 1;
        bytes32 root1 = signer.build(1, real);
        YewAccount.Call[] memory rot = one(address(acct), 0, abi.encodeCall(YewAccount.rotate, (root1)));
        // a stale nonce and a passed deadline do not stop the last key
        assertTrue(send(one(BOB, 1 ether, ""), auth(0, 0)));
        YewAccount.Auth memory r = YewAccount.Auth(1023, 0, block.timestamp - 1, 200_000);
        assertTrue(send(rot, r));
        assertEq(acct.epoch(), 1);
        assertEq(acct.next(), 0);
        assertEq(acct.root(), root1);

        // the new set signs, the old one cannot
        assertTrue(send(one(BOB, 1 ether, ""), auth(0, 1)));
        assertEq(BOB.balance, 2 ether);
    }

    /// The last key installs the next set directly, so even a rotation signed with no batch gas at all lands. No
    /// second signature from key 1023 is ever needed.
    function test_theLastKeyLandsWhateverBatchGasItSigned() public {
        uint256[] memory real = new uint256[](1);
        bytes32 root1 = signer.build(1, real);
        YewAccount.Call[] memory rot = one(address(acct), 0, abi.encodeCall(YewAccount.rotate, (root1)));
        vm.expectEmit(true, false, false, true, address(acct));
        emit YewAccount.Rotated(1, root1);
        assertTrue(send(rot, YewAccount.Auth(1023, 0, 0, 0)));
        assertEq(acct.epoch(), 1);
        assertEq(acct.root(), root1);
        assertEq(acct.next(), 0);
        assertEq(acct.nonce(), 0);
    }

    /// Rotating onto the current root would leave no key that verifies; both ways in refuse it.
    function test_aSetCannotRotateOntoItself() public {
        bytes32 r0 = acct.root();
        YewAccount.Call[] memory rot = one(address(acct), 0, abi.encodeCall(YewAccount.rotate, (r0)));
        YewAccount.Auth memory last = YewAccount.Auth(1023, 0, 0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, rot, last);
        vm.expectRevert(YewAccount.LastKeyRotates.selector);
        acct.execute(rot, last, sig, path);
        YewAccount.Auth memory a = auth(0, 0);
        (sig, path) = signer.signBatch(acct, rot, a);
        vm.expectRevert(abi.encodeWithSelector(YewAccount.CallFailed.selector, 0, abi.encodeWithSelector(YewAccount.BadKeys.selector)));
        acct.execute(rot, a, sig, path);
        YewAccount.Call[] memory zero = one(address(acct), 0, abi.encodeCall(YewAccount.rotate, (bytes32(0))));
        (sig, path) = signer.signBatch(acct, zero, last);
        vm.expectRevert(YewAccount.LastKeyRotates.selector);
        acct.execute(zero, last, sig, path);
        assertEq(acct.epoch(), 0);
        assertEq(acct.next(), 0);
    }

    function test_anyBatchCanRotate() public {
        uint256[] memory real = new uint256[](1);
        bytes32 root1 = signer.build(1, real);
        YewAccount.Call[] memory rot = one(address(acct), 0, abi.encodeCall(YewAccount.rotate, (root1)));
        assertTrue(send(rot, auth(4, 0)));
        assertEq(acct.epoch(), 1);
        // a signature from the old set no longer verifies
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(5, 1);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.sign(0, 5, acct.digest(calls, a));
        vm.expectRevert(YewAccount.BadSignature.selector);
        acct.execute(calls, a, sig, path);
        assertTrue(send(calls, auth(0, 1)));
    }

    function test_onlyTheAccountCanRunOrRotate() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        vm.expectRevert(YewAccount.OnlySelf.selector);
        acct.run(calls);
        vm.expectRevert(YewAccount.OnlySelf.selector);
        acct.rotate(bytes32(uint256(1)));
        assertEq(BOB.balance, 0);
    }

    function test_aBatchCannotReenterTheAccount() public {
        Reenter r = new Reenter();
        YewAccount.Call[] memory inner = one(BOB, 1 ether, "");
        YewAccount.Auth memory ai = auth(1, 1);
        (bytes32[67] memory si, bytes32[10] memory pi) = signer.signBatch(acct, inner, ai);
        r.arm(acct, abi.encodeCall(YewAccount.execute, (inner, ai, si, pi)));
        YewAccount.Call[] memory outer = one(address(r), 0, abi.encodeCall(Reenter.poke, ()));
        YewAccount.Auth memory ao = auth(0, 0);
        (bytes32[67] memory so, bytes32[10] memory po) = signer.signBatch(acct, outer, ao);
        vm.expectRevert(abi.encodeWithSelector(YewAccount.CallFailed.selector, 0, abi.encodeWithSignature("Error(string)", "reentry refused")));
        acct.execute(outer, ao, so, po);
        assertEq(BOB.balance, 0);
        assertEq(acct.next(), 0);
    }

    function test_receivesEthAndCallsContracts() public {
        (bool ok,) = address(acct).call{value: 1 ether}("");
        assertTrue(ok);
        Sink sink = new Sink();
        YewAccount.Call[] memory calls = new YewAccount.Call[](2);
        calls[0] = YewAccount.Call(address(sink), 0.5 ether, abi.encodeCall(Sink.hit, ()));
        calls[1] = YewAccount.Call(address(sink), 0, abi.encodeCall(Sink.hit, ()));
        assertTrue(send(calls, auth(0, 0)));
        assertEq(sink.hits(), 2);
        assertEq(address(sink).balance, 0.5 ether);
    }

    function test_factoryAddressIsFixedAndOpeningTwiceIsHarmless() public {
        Signer s2 = new Signer(keccak256("counterfactual"));
        uint256[] memory real = new uint256[](1);
        bytes32 root2 = s2.build(0, real);
        address predicted = factory.addressOf(root2, s2.seed());
        vm.deal(predicted, 2 ether); // funded before it exists
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, GAS);
        bytes32 d = keccak256(abi.encode(acct.BATCH(), block.chainid, predicted, uint32(0), a.key, a.nonce, a.deadline, a.gas, acct.callsHash(calls)));
        (bytes32[67] memory sig, bytes32[10] memory path) = s2.sign(0, 0, d);
        assertTrue(factory.createAndExecute(root2, s2.seed(), calls, a, sig, path));
        assertEq(predicted.code.length > 0, true);
        assertEq(BOB.balance, 1 ether);
        assertEq(factory.create(root2, s2.seed()), predicted);
        assertEq(YewAccount(payable(predicted)).next(), 1);
        bytes32 seed2 = s2.seed();
        vm.expectRevert(YewAccount.BadKeys.selector);
        factory.create(bytes32(0), seed2);
    }

    function test_paramsAreEmptyOutsideCreate() public view {
        (bytes32 r, bytes32 s) = factory.params();
        assertEq(r, bytes32(0));
        assertEq(s, bytes32(0));
    }

    function test_gasForOneTransfer() public {
        YewAccount.Call[] memory calls = one(BOB, 1 ether, "");
        YewAccount.Auth memory a = auth(0, 0);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        uint256 g = gasleft();
        acct.execute(calls, a, sig, path);
        console.log("YewAccount: one ETH transfer, execution gas", g - gasleft());
        console.log("calldata bytes", abi.encodeCall(YewAccount.execute, (calls, a, sig, path)).length);
    }
}

contract HashSigFuzzTest is Test {
    Signer signer;
    Verifier verifier;
    bytes32 root;

    function setUp() public {
        signer = new Signer(keccak256("fuzz"));
        verifier = new Verifier();
        uint256[] memory real = new uint256[](3);
        real[0] = 7;
        real[1] = 512;
        real[2] = 1023;
        root = signer.build(0, real);
    }

    function testFuzz_validSignaturesVerifyAndAnyChangeBreaksThem(bytes32 d, uint256 pick, uint256 flip) public view {
        uint256[3] memory keys = [uint256(7), 512, 1023];
        uint256 key = keys[pick % 3];
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.sign(0, key, d);
        bytes32 seed = signer.seed();
        assertEq(verifier.rootOf(seed, 0, key, d, sig, path), root);
        uint256 which = flip % 80;
        if (which < 67) sig[which] = bytes32(uint256(sig[which]) ^ (1 << (flip % 256)));
        else if (which < 77) path[which - 67] = bytes32(uint256(path[which - 67]) ^ 1);
        else d = bytes32(uint256(d) ^ (1 << (flip % 256)));
        assertTrue(verifier.rootOf(seed, 0, key, d, sig, path) != root);
    }

    function testFuzz_aSignatureNeverVerifiesForAnotherMessage(bytes32 d, bytes32 e) public view {
        vm.assume(d != e);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.sign(0, 7, d);
        assertTrue(verifier.rootOf(signer.seed(), 0, 7, e, sig, path) != root);
        assertTrue(verifier.rootOf(signer.seed(), 1, 7, d, sig, path) != root);
        assertTrue(verifier.rootOf(signer.seed(), 0, 6, d, sig, path) != root);
    }
}
