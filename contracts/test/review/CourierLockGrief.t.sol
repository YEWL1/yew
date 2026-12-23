// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../../src/YewAccount.sol";
import {YewLaunchpad} from "../../src/YewLaunchpad.sol";
import {YewDex} from "../../src/YewDex.sol";
import {YewToken} from "../../src/YewToken.sol";
import {Signer} from "../utils/Signer.sol";

/// REVIEW FINDING 1 (medium), now a regression test.
///
/// A courier decides the context `execute` runs in. YewLaunchpad and YewDex both hold a transient reentrancy lock
/// while they push ETH to an address the caller picks (withdraw(to), sell -> msg.sender, removeLiquidity, refunds) or
/// call an arbitrary token. A courier that carries a signed batch from inside such a callback makes every call the batch
/// makes to that contract revert with Reentrancy(). Before the fix the account then spent the key AND the nonce of a
/// batch that never ran. Now a failing batch fails its whole transaction: nothing is spent, and the same signature lands
/// through anyone else.
contract LockingCourier {
    YewLaunchpad public immutable lp;
    YewDex public immutable dex;
    address public acct;
    bytes public payload;
    bool public carried;
    bool public executeOk;
    bytes public executeRet;

    constructor(YewLaunchpad lp_) {
        lp = lp_;
        dex = lp_.dex();
    }

    function arm(address a, bytes calldata p) external {
        acct = a;
        payload = p;
    }

    /// Launch any token with a tiny dev buy so that owed[this] > 0 and withdraw() will call back.
    function becomeCreator() external payable {
        lp.launch{value: msg.value}("Grief", "GRF", "", 0, block.timestamp + 60);
    }

    /// The launchpad is locked while it sends us our fees.
    function carryInsideLaunchpad() external {
        lp.withdraw(address(this));
    }

    /// The DEX is locked while it sends us the ETH of a sell.
    function carryInsideDex(address token, uint256 amount) external {
        YewToken(token).approve(address(dex), amount);
        dex.sell(token, amount, 0, block.timestamp + 60);
    }

    receive() external payable {
        if (carried || payload.length == 0) return;
        carried = true;
        (executeOk, executeRet) = acct.call(payload); // plenty of gas: the account's gas check passes
    }
}

contract CourierLockGriefTest is Test {
    YewAccountFactory factory;
    YewLaunchpad lp;
    YewDex dex;
    Signer signer;
    YewAccount acct;
    address constant ALICE = address(0xA11CE);
    address constant BOB = address(0xB0B);
    address constant COURIER = address(0xC0C0);
    address constant TREASURY = address(0x7EA5);

    function setUp() public {
        factory = new YewAccountFactory();
        lp = new YewLaunchpad(3 ether, TREASURY);
        dex = lp.dex();
        signer = new Signer(keccak256("courier lock grief"));
        uint256[] memory real = new uint256[](2);
        real[0] = 0;
        real[1] = 1;
        acct = YewAccount(payable(factory.create(signer.build(0, real), signer.seed())));
        vm.deal(address(acct), 10 ether);
        vm.deal(ALICE, 1000 ether);
        vm.deal(BOB, 1000 ether);
        vm.deal(address(this), 100 ether);
    }

    function _signed(YewAccount.Call[] memory calls, YewAccount.Auth memory a) internal view returns (bytes memory) {
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        return abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
    }

    /// No event from the account at all: a batch that cannot run leaves no trace.
    function _accountSaidNothing() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) assertTrue(logs[i].emitter != address(acct), "the account logged something");
    }

    function _one(address to, uint256 value, bytes memory data) internal pure returns (YewAccount.Call[] memory c) {
        c = new YewAccount.Call[](1);
        c[0] = YewAccount.Call(to, value, data);
    }

    /// The victim signs "buy token T on the curve for 1 ETH". A courier carries it from inside launchpad.withdraw():
    /// the batch cannot run there, so nothing happens at all, and an honest courier then lands the same signature.
    function test_courierCannotBurnAKeyByCarryingTheBatchInsideALockedLaunchpad() public {
        vm.prank(ALICE);
        (address t,) = lp.launch("Target", "TGT", "", 0, block.timestamp + 600);
        YewAccount.Call[] memory calls = _one(address(lp), 1 ether, abi.encodeCall(YewLaunchpad.buy, (t, 1, block.timestamp + 600)));
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 500_000);
        bytes memory data = _signed(calls, a);

        LockingCourier evil = new LockingCourier(lp);
        evil.becomeCreator{value: 0.01 ether}(); // owed[evil] > 0, so withdraw() calls back
        evil.arm(address(acct), data);
        vm.recordLogs();
        evil.carryInsideLaunchpad();

        assertTrue(evil.carried());
        assertFalse(evil.executeOk(), "the batch could not run inside the lock");
        assertEq(evil.executeRet(), abi.encodeWithSelector(YewAccount.CallFailed.selector, 0, abi.encodeWithSelector(YewLaunchpad.Reentrancy.selector)));
        _accountSaidNothing();
        assertEq(acct.next(), 0, "key 0 still unspent");
        assertEq(acct.nonce(), 0, "nonce 0 still unspent");
        assertEq(address(acct).balance, 10 ether);

        vm.prank(COURIER);
        (bool sent, bytes memory ret) = address(acct).call(data);
        assertTrue(sent && abi.decode(ret, (bool)), "the same signature lands later");
        assertGt(YewToken(t).balanceOf(address(acct)), 0);
        assertEq(acct.next(), 1);
        assertEq(acct.nonce(), 1);
    }

    /// Same against the DEX: the victim signs "buy T on YewDex for 1 ETH"; the courier carries it from inside dex.sell().
    function test_courierCannotBurnAKeyByCarryingTheBatchInsideALockedDex() public {
        vm.prank(ALICE);
        (address t,) = lp.launch("Target", "TGT", "", 0, block.timestamp + 600);
        vm.prank(BOB);
        lp.buy{value: 100 ether}(t, 0, block.timestamp + 600); // graduates: the pool is live
        (uint256 pe,,) = dex.pools(t);
        assertGt(pe, 0);

        YewAccount.Call[] memory calls = _one(address(dex), 1 ether, abi.encodeCall(YewDex.buy, (t, 1, block.timestamp + 600)));
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 500_000);
        bytes memory data = _signed(calls, a);

        LockingCourier evil = new LockingCourier(lp);
        vm.prank(BOB);
        YewToken(t).transfer(address(evil), 1000 ether);
        evil.arm(address(acct), data);
        vm.recordLogs();
        evil.carryInsideDex(t, 1000 ether);

        assertTrue(evil.carried());
        assertFalse(evil.executeOk());
        assertEq(evil.executeRet(), abi.encodeWithSelector(YewAccount.CallFailed.selector, 0, abi.encodeWithSelector(YewDex.Reentrancy.selector)));
        _accountSaidNothing();
        assertEq(acct.next(), 0);
        assertEq(acct.nonce(), 0);

        vm.prank(COURIER);
        (bool sent, bytes memory ret) = address(acct).call(data);
        assertTrue(sent && abi.decode(ret, (bool)));
        assertGt(YewToken(t).balanceOf(address(acct)), 0);
    }
}
