// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {YewLaunchpad} from "../src/YewLaunchpad.sol";
import {YewDex} from "../src/YewDex.sol";
import {ForceFeed} from "./YewLaunchpad.t.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public feeBps; // a cut kept on every transfer, for the fee-on-transfer case

    function setFee(uint256 bps) external {
        feeBps = bps;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        _move(msg.sender, to, a);
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external virtual returns (bool) {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        return true;
    }

    function _move(address f, address to, uint256 a) internal {
        balanceOf[f] -= a;
        uint256 cut = (a * feeBps) / 10_000;
        balanceOf[to] += a - cut;
    }
}

/// A token that calls back into the DEX while it is moved.
contract HookToken is MockToken {
    YewDex public dex;
    bytes4 public seen;

    function arm(YewDex d) external {
        dex = d;
    }

    function transferFrom(address f, address to, uint256 a) external override returns (bool) {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        if (address(dex) != address(0)) {
            try dex.buy{value: 0}(address(this), 0, block.timestamp + 60) {} catch (bytes memory r) {
                seen = bytes4(r);
            }
        }
        return true;
    }
}

contract YewDexTest is Test {
    YewLaunchpad lp;
    YewDex dex;
    MockToken tok;
    address constant ALICE = address(0xA11CE);
    address constant BOB = address(0xB0B);
    address constant EVE = address(0xE7E);

    function setUp() public {
        lp = new YewLaunchpad(3 ether, address(0x7EA5));
        dex = lp.dex();
        tok = new MockToken();
        for (uint256 i; i < 3; i++) {
            address a = [ALICE, BOB, EVE][i];
            vm.deal(a, 1000 ether);
            tok.mint(a, 1_000_000 ether);
            vm.prank(a);
            tok.approve(address(dex), type(uint256).max);
        }
    }

    function open(address who, uint256 eth, uint256 amount) internal returns (uint256 shares) {
        vm.prank(who);
        (shares,,) = dex.addLiquidity{value: eth}(address(tok), amount, 0, block.timestamp + 60);
    }

    function test_openingAPoolLocksSharesAndSetsThePrice() public {
        uint256 shares = open(ALICE, 10 ether, 20_000 ether);
        (uint256 e, uint256 t, uint256 s) = dex.pools(address(tok));
        assertEq(e, 10 ether);
        assertEq(t, 20_000 ether);
        assertEq(s, shares + 1000);
        assertEq(dex.sharesOf(address(tok), address(0)), 1000);
        assertEq(dex.poolCount(), 1);
        YewDex.PoolInfo[] memory p = dex.page(0, 5);
        assertEq(p.length, 1);
        assertEq(p[0].locked, 1000);
        assertEq(dex.page(0, type(uint256).max).length, 1);
        assertEq(dex.page(type(uint256).max, 2).length, 0);
    }

    function test_addingTakesThePoolPriceAndRefundsSpareEth() public {
        open(ALICE, 10 ether, 20_000 ether);
        uint256 before = BOB.balance;
        vm.prank(BOB);
        (uint256 shares, uint256 ethUsed, uint256 tokUsed) = dex.addLiquidity{value: 5 ether}(address(tok), 4_000 ether, 1, block.timestamp + 60);
        assertEq(tokUsed, 4_000 ether);
        assertEq(ethUsed, 2 ether);
        assertEq(BOB.balance, before - 2 ether);
        (,, uint256 s) = dex.pools(address(tok));
        assertEq(shares, dex.sharesOf(address(tok), BOB));
        assertApproxEqRel(shares * 6, s, 1e15);
        vm.prank(BOB);
        (shares, ethUsed, tokUsed) = dex.addLiquidity{value: 1 ether}(address(tok), 1_000_000 ether, 1, block.timestamp + 60);
        assertEq(ethUsed, 1 ether);
        assertEq(tokUsed, 2_000 ether);
    }

    function test_minSharesGuardsAgainstAMovedPrice() public {
        open(ALICE, 10 ether, 20_000 ether);
        vm.prank(BOB);
        (uint256 expect,,) = dex.addLiquidity{value: 1 ether}(address(tok), 2_000 ether, 1, block.timestamp + 60);
        // someone pushes the price before the next deposit lands
        vm.prank(EVE);
        dex.buy{value: 20 ether}(address(tok), 0, block.timestamp + 60);
        vm.prank(BOB);
        vm.expectRevert(YewDex.Slippage.selector);
        dex.addLiquidity{value: 1 ether}(address(tok), 2_000 ether, expect, block.timestamp + 60);
    }

    function test_removingGivesBackYourShareAndNeverMore() public {
        uint256 shares = open(ALICE, 10 ether, 20_000 ether);
        uint256 eBefore = ALICE.balance;
        uint256 tBefore = tok.balanceOf(ALICE);
        vm.prank(ALICE);
        (uint256 eo, uint256 to) = dex.removeLiquidity(address(tok), shares, 0, 0, block.timestamp + 60);
        assertEq(ALICE.balance, eBefore + eo);
        assertEq(tok.balanceOf(ALICE), tBefore + to);
        (uint256 e, uint256 t, uint256 s) = dex.pools(address(tok));
        // the locked 1000 shares keep a little of both sides in the pool forever
        assertEq(s, 1000);
        assertGt(e, 0);
        assertGt(t, 0);
        vm.prank(ALICE);
        vm.expectRevert(YewDex.Amount.selector);
        dex.removeLiquidity(address(tok), 1, 0, 0, block.timestamp + 60);
        vm.prank(BOB);
        vm.expectRevert(YewDex.Amount.selector);
        dex.removeLiquidity(address(tok), 1, 0, 0, block.timestamp + 60);
    }

    function test_swapsMatchTheQuoteAndKOnlyGrows() public {
        open(ALICE, 10 ether, 20_000 ether);
        (uint256 e0, uint256 t0,) = dex.pools(address(tok));
        uint256 q = dex.quote(address(tok), true, 1 ether);
        vm.prank(BOB);
        uint256 out = dex.buy{value: 1 ether}(address(tok), q, block.timestamp + 60);
        assertEq(out, q);
        (uint256 e1, uint256 t1,) = dex.pools(address(tok));
        assertGt(e1 * t1, e0 * t0);
        q = dex.quote(address(tok), false, out);
        vm.prank(BOB);
        uint256 back = dex.sell(address(tok), out, q, block.timestamp + 60);
        assertEq(back, q);
        assertLt(back, 1 ether);
        (uint256 e2, uint256 t2,) = dex.pools(address(tok));
        assertGt(e2 * t2, e1 * t1);
        assertEq(address(dex).balance, e2);
        assertEq(tok.balanceOf(address(dex)), t2);
    }

    function test_slippageDeadlineAndNoPool() public {
        open(ALICE, 10 ether, 20_000 ether);
        uint256 q = dex.quote(address(tok), true, 1 ether);
        vm.startPrank(BOB);
        vm.expectRevert(YewDex.Slippage.selector);
        dex.buy{value: 1 ether}(address(tok), q + 1, block.timestamp + 60);
        vm.expectRevert(YewDex.Expired.selector);
        dex.buy{value: 1 ether}(address(tok), 0, block.timestamp - 1);
        vm.expectRevert(YewDex.Slippage.selector);
        dex.buy{value: 0}(address(tok), 0, block.timestamp + 60);
        vm.expectRevert(YewDex.NoPool.selector);
        dex.buy{value: 1 ether}(address(0x1234), 0, block.timestamp + 60);
        vm.expectRevert(YewDex.NotAToken.selector);
        dex.addLiquidity{value: 1 ether}(address(0x1234), 1 ether, 0, block.timestamp + 60);
        vm.stopPrank();
    }

    /// The classic first-deposit attack: open a pool with dust, send a pile of tokens or ETH straight to the contract to
    /// make one share worth a fortune, and watch the next depositor's shares round down to nothing. Reserves here are
    /// counted, not read from balances, so the pile changes nothing.
    function test_theFirstDepositAttackDoesNothing() public {
        vm.prank(EVE);
        (uint256 eveShares,,) = dex.addLiquidity{value: 2000}(address(tok), 2000, 0, block.timestamp + 60);
        assertEq(eveShares, 1000);
        vm.prank(EVE);
        tok.transfer(address(dex), 500_000 ether);
        vm.prank(EVE);
        new ForceFeed{value: 400 ether}(payable(address(dex)));
        (uint256 e, uint256 t,) = dex.pools(address(tok));
        assertEq(e, 2000);
        assertEq(t, 2000);
        vm.prank(BOB);
        (uint256 bobShares,,) = dex.addLiquidity{value: 10 ether}(address(tok), 10 ether, 1, block.timestamp + 60);
        assertEq(bobShares, 10 ether);
        // Bob takes out what he put in, give or take a wei; Eve's pile stays where she threw it
        vm.prank(BOB);
        (uint256 eo, uint256 to) = dex.removeLiquidity(address(tok), bobShares, 0, 0, block.timestamp + 60);
        assertGe(eo + 1, 10 ether);
        assertGe(to + 1, 10 ether);
    }

    function test_aFeeOnTransferTokenIsCountedByWhatArrives() public {
        tok.setFee(100); // 1%
        vm.prank(ALICE);
        (, uint256 ethUsed, uint256 used) = dex.addLiquidity{value: 10 ether}(address(tok), 20_000 ether, 0, block.timestamp + 60);
        assertEq(ethUsed, 10 ether);
        assertEq(used, 19_800 ether);
        (, uint256 t,) = dex.pools(address(tok));
        assertEq(t, 19_800 ether);
        assertEq(tok.balanceOf(address(dex)), t);
        vm.prank(BOB);
        dex.sell(address(tok), 1_000 ether, 0, block.timestamp + 60);
        (, t,) = dex.pools(address(tok));
        assertLe(t, tok.balanceOf(address(dex)));
    }

    function test_aTokenCannotReenterTheDex() public {
        HookToken h = new HookToken();
        h.mint(ALICE, 1_000_000 ether);
        vm.prank(ALICE);
        h.approve(address(dex), type(uint256).max);
        vm.prank(ALICE);
        dex.addLiquidity{value: 1 ether}(address(h), 1_000 ether, 0, block.timestamp + 60);
        h.arm(dex);
        vm.prank(ALICE);
        dex.sell(address(h), 10 ether, 0, block.timestamp + 60);
        assertEq(h.seen(), YewDex.Reentrancy.selector);
    }

    function test_lockedSharesBelongToNobody() public {
        open(ALICE, 1 ether, 1_000 ether);
        // address(0) cannot send a transaction, so its shares can never be burned
        assertEq(dex.LOCKED(), address(0));
        vm.prank(ALICE);
        vm.expectRevert(YewDex.Amount.selector);
        dex.removeLiquidity(address(tok), 1e30, 0, 0, block.timestamp + 60);
    }

    function testFuzz_swapsNeverLoseThePoolValue(uint256 ethIn, uint256 sellFrac) public {
        ethIn = bound(ethIn, 1, 500 ether);
        sellFrac = bound(sellFrac, 1, 100);
        open(ALICE, 10 ether, 20_000 ether);
        (uint256 e0, uint256 t0,) = dex.pools(address(tok));
        vm.prank(BOB);
        try dex.buy{value: ethIn}(address(tok), 1, block.timestamp + 60) returns (uint256 out) {
            uint256 amt = (out * sellFrac) / 100;
            if (amt != 0) {
                vm.prank(BOB);
                try dex.sell(address(tok), amt, 1, block.timestamp + 60) {} catch {}
            }
        } catch {}
        (uint256 e1, uint256 t1,) = dex.pools(address(tok));
        assertGe(e1 * t1, e0 * t0);
        assertEq(address(dex).balance, e1);
        assertEq(tok.balanceOf(address(dex)), t1);
    }

    function testFuzz_depositAndWithdrawNeverProfits(uint256 eth) public {
        eth = bound(eth, 1e6, 100 ether);
        open(ALICE, 10 ether, 20_000 ether);
        uint256 e0 = BOB.balance;
        uint256 t0 = tok.balanceOf(BOB);
        vm.prank(BOB);
        (uint256 shares,,) = dex.addLiquidity{value: eth}(address(tok), type(uint128).max, 0, block.timestamp + 60);
        vm.prank(BOB);
        dex.removeLiquidity(address(tok), shares, 0, 0, block.timestamp + 60);
        // valued at the pool's price, Bob never ends up with more than he started with
        (uint256 pe, uint256 pt,) = dex.pools(address(tok));
        uint256 valueBefore = e0 + (t0 * pe) / pt;
        uint256 valueAfter = BOB.balance + (tok.balanceOf(BOB) * pe) / pt;
        assertLe(valueAfter, valueBefore + 1);
    }
}
