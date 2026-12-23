// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {YewLaunchpad} from "../src/YewLaunchpad.sol";
import {YewDex} from "../src/YewDex.sol";
import {YewToken} from "../src/YewToken.sol";

/// Sends ETH it holds to any address by self-destructing, which no contract can refuse.
contract ForceFeed {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}

/// Refuses every ETH transfer.
contract Refuser {
    function launch(YewLaunchpad lp) external payable returns (address t) {
        (t,) = lp.launch{value: msg.value}("Refuser", "REF", "", 0, block.timestamp + 60);
    }

    function buy(YewLaunchpad lp, address t) external payable {
        lp.buy{value: msg.value}(t, 0, block.timestamp + 60);
    }

    receive() external payable {
        revert("no thanks");
    }
}

/// Tries to get back into the launchpad while it pays out.
contract Reentrant {
    YewLaunchpad public lp;
    address public token;
    bytes4 public seen;
    uint256 public tries;

    constructor(YewLaunchpad lp_) {
        lp = lp_;
    }

    function buy(address t) external payable {
        token = t;
        lp.buy{value: msg.value}(t, 0, block.timestamp + 60);
    }

    function sellAll() external {
        uint256 bal = YewToken(token).balanceOf(address(this));
        YewToken(token).approve(address(lp), bal);
        lp.sell(token, bal, 0, block.timestamp + 60);
    }

    receive() external payable {
        tries++;
        try lp.buy{value: 0}(token, 0, block.timestamp + 60) {} catch (bytes memory r) {
            seen = bytes4(r);
        }
        try lp.sell(token, 1, 0, block.timestamp + 60) {} catch (bytes memory r) {
            if (seen == bytes4(0)) seen = bytes4(r);
        }
    }
}

contract LaunchBase is Test {
    YewLaunchpad lp;
    YewDex dex;
    address constant TREASURY = address(0x7EA5);
    address constant ALICE = address(0xA11CE);
    address constant BOB = address(0xB0B);
    address constant CAROL = address(0xCA201);
    uint256 constant VE = 3 ether;

    function setUp() public virtual {
        lp = new YewLaunchpad(VE, TREASURY);
        dex = lp.dex();
        vm.deal(ALICE, 1000 ether);
        vm.deal(BOB, 1000 ether);
        vm.deal(CAROL, 1000 ether);
    }

    function launch(address who, uint256 value) internal returns (address t) {
        vm.prank(who);
        (t,) = lp.launch{value: value}("Yew Test", "YEWT", "a test token", 0, block.timestamp + 60);
    }

    function buy(address who, address t, uint256 value) internal returns (uint256 out, uint256 refund) {
        vm.prank(who);
        (out, refund) = lp.buy{value: value}(t, 0, block.timestamp + 60);
    }

    function sell(address who, address t, uint256 amount) internal returns (uint256 out) {
        vm.startPrank(who);
        YewToken(t).approve(address(lp), amount);
        out = lp.sell(t, amount, 0, block.timestamp + 60);
        vm.stopPrank();
    }

    function curve(address t) internal view returns (address creator, bool graduated, uint256 sold, uint256 eth) {
        (creator,, graduated, sold, eth) = lp.curves(t);
    }

    /// ETH the launchpad must hold for the curves and the fees it owes, counted from its own books.
    function owedTotal(address t) internal view returns (uint256) {
        (address creator,,,, uint256 eth) = lp.curves(t);
        return eth + lp.owed(creator) + lp.owed(TREASURY);
    }
}

contract YewLaunchpadTest is LaunchBase {
    function test_launchMakesAFixedSupplyTokenWithNoOwner() public {
        address t = launch(ALICE, 0);
        YewToken tok = YewToken(t);
        assertEq(tok.totalSupply(), 1_000_000_000 ether);
        assertEq(tok.balanceOf(address(lp)), 1_000_000_000 ether);
        assertEq(tok.name(), "Yew Test");
        assertEq(tok.symbol(), "YEWT");
        assertEq(tok.decimals(), 18);
        assertEq(lp.about(t), "a test token");
        (address creator, bool graduated, uint256 sold, uint256 eth) = curve(t);
        assertEq(creator, ALICE);
        assertFalse(graduated);
        assertEq(sold, 0);
        assertEq(eth, 0);
        assertTrue(lp.reserved(t));
        assertEq(lp.tokenCount(), 1);
        // the curve starts at virtualEth / VIRTUAL_TOKENS
        assertEq(lp.price(t), (VE * 1 ether) / lp.VIRTUAL_TOKENS());
        // nothing that looks like an owner, a mint or a pause
        bytes4[5] memory sels = [bytes4(keccak256("owner()")), bytes4(keccak256("mint(address,uint256)")), bytes4(keccak256("pause()")), bytes4(keccak256("transferOwnership(address)")), bytes4(keccak256("burn(uint256)"))];
        for (uint256 i; i < sels.length; i++) {
            (bool ok,) = t.call(abi.encodeWithSelector(sels[i], ALICE, 1));
            assertFalse(ok);
        }
    }

    function test_namesAreChecked() public {
        vm.startPrank(ALICE);
        uint256 d = block.timestamp + 60;
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("", "YEW", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("A name that is far too long for this", "YEW", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("Fine", "Y EW", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("Fine", "YEW$", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("Fine", "TOOLONGSYMB", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch(unicode"Fine\u202e", "YEW", "", 0, d);
        vm.expectRevert(YewLaunchpad.BadName.selector);
        lp.launch("Fine", "YEW", string(new bytes(281)), 0, d);
        vm.expectRevert(YewLaunchpad.Expired.selector);
        lp.launch("Fine", "YEW", "", 0, block.timestamp - 1);
        lp.launch("Fine name 1", "yew2", string(new bytes(280)), 0, d);
        vm.stopPrank();
    }

    function test_buyMatchesTheQuoteAndChargesTheFeeOnce() public {
        address t = launch(ALICE, 0);
        (uint256 qOut, uint256 qUsed, uint256 qFee, uint256 qRefund) = lp.quoteBuy(t, 1 ether);
        assertEq(qUsed, 1 ether);
        assertEq(qFee, 0.01 ether);
        assertEq(qRefund, 0);
        (uint256 out, uint256 refund) = buy(BOB, t, 1 ether);
        assertEq(out, qOut);
        assertEq(refund, 0);
        assertEq(YewToken(t).balanceOf(BOB), out);
        assertEq(lp.owed(ALICE), 0.005 ether);
        assertEq(lp.owed(TREASURY), 0.005 ether);
        (,, uint256 sold, uint256 eth) = curve(t);
        assertEq(sold, out);
        assertEq(eth, 0.99 ether);
        assertEq(address(lp).balance, owedTotal(t));
        assertEq(BOB.balance, 999 ether);
    }

    function test_sellMatchesTheQuoteAndChargesTheFeeOnce() public {
        address t = launch(ALICE, 0);
        (uint256 got,) = buy(BOB, t, 2 ether);
        (uint256 qOut, uint256 qFee) = lp.quoteSell(t, got / 2);
        (,,, uint256 ethBefore) = curve(t);
        uint256 out = sell(BOB, t, got / 2);
        assertEq(out, qOut);
        (,,, uint256 ethAfter) = curve(t);
        // the curve paid out exactly the seller's ETH plus the one fee
        assertEq(ethBefore - ethAfter, out + qFee);
        assertEq(qFee, ((out + qFee) * 100) / 10_000);
        assertEq(address(lp).balance, owedTotal(t));
    }

    function testFuzz_aRoundTripNeverReturnsMoreThanWentIn(uint256 ethIn, uint256 others) public {
        ethIn = bound(ethIn, 1000, 4 ether); // together with `others`, below the ~9.1 ETH that sells the curve out
        others = bound(others, 0, 4 ether);
        address t = launch(ALICE, 0);
        if (others != 0) buy(CAROL, t, others);
        uint256 start = BOB.balance;
        (uint256 got,) = buy(BOB, t, ethIn);
        if (got == 0) return;
        sell(BOB, t, got);
        uint256 back = BOB.balance - (start - ethIn);
        assertLe(back, ethIn);
        // and the loss is the two fees, give or take rounding
        assertGe(back + 3, (ethIn * 99 * 99) / 10_000 - (ethIn / 1e15));
        assertEq(address(lp).balance, owedTotal(t));
    }

    function test_nobodyCanSellMoreThanTheCurveSold() public {
        address t = launch(ALICE, 0);
        (uint256 a,) = buy(BOB, t, 1 ether);
        (uint256 b,) = buy(CAROL, t, 1 ether);
        vm.startPrank(BOB);
        YewToken(t).approve(address(lp), type(uint256).max);
        vm.expectRevert(YewLaunchpad.Amount.selector);
        lp.sell(t, a + b + 1, 0, block.timestamp + 60);
        vm.expectRevert(YewToken.Balance.selector);
        lp.sell(t, a + 1, 0, block.timestamp + 60);
        lp.sell(t, a, 0, block.timestamp + 60);
        vm.stopPrank();
        sell(CAROL, t, b);
        (,, uint256 sold, uint256 eth) = curve(t);
        assertEq(sold, 0);
        // every token came back; what is left in the curve is rounding, in the curve's favour, never a debt
        assertLt(eth, 10);
        assertEq(address(lp).balance, owedTotal(t));
    }

    function test_slippageDeadlineAndEmptyTrades() public {
        address t = launch(ALICE, 0);
        (uint256 q,,,) = lp.quoteBuy(t, 1 ether);
        vm.startPrank(BOB);
        vm.expectRevert(YewLaunchpad.Slippage.selector);
        lp.buy{value: 1 ether}(t, q + 1, block.timestamp + 60);
        vm.expectRevert(YewLaunchpad.Expired.selector);
        lp.buy{value: 1 ether}(t, 0, block.timestamp - 1);
        vm.expectRevert(YewLaunchpad.Amount.selector);
        lp.buy{value: 0}(t, 0, block.timestamp + 60);
        vm.expectRevert(YewLaunchpad.UnknownToken.selector);
        lp.buy{value: 1 ether}(address(0xDEAD), 0, block.timestamp + 60);
        lp.buy{value: 1 ether}(t, q, block.timestamp + 60);
        (uint256 s,) = lp.quoteSell(t, q);
        YewToken(t).approve(address(lp), q);
        vm.expectRevert(YewLaunchpad.Slippage.selector);
        lp.sell(t, q, s + 1, block.timestamp + 60);
        vm.expectRevert(YewLaunchpad.Amount.selector);
        lp.sell(t, 0, 0, block.timestamp + 60);
        vm.stopPrank();
    }

    function test_theLastBuyTakesWhatIsLeftRefundsTheRestAndGraduates() public {
        address t = launch(ALICE, 0);
        buy(CAROL, t, 1 ether);
        uint256 cost = lp.costToGraduate(t);
        (,, uint256 soldBefore,) = curve(t);
        uint256 start = BOB.balance;
        (uint256 out, uint256 refund) = buy(BOB, t, 100 ether);
        assertEq(out, lp.SALE() - soldBefore);
        assertEq(refund, 100 ether - cost);
        assertEq(BOB.balance, start - cost);
        (, bool graduated, uint256 sold, uint256 eth) = curve(t);
        assertTrue(graduated);
        assertEq(sold, lp.SALE());
        assertEq(eth, 0);
        assertFalse(lp.reserved(t));
        // the launchpad keeps nothing but the fees it owes
        assertEq(YewToken(t).balanceOf(address(lp)), 0);
        assertEq(address(lp).balance, lp.owed(ALICE) + lp.owed(TREASURY));
        // the pool holds the curve's ETH and the 200M tokens, and every share is locked
        (uint256 pe, uint256 pt, uint256 ps) = dex.pools(t);
        assertEq(pt, lp.LIQUIDITY());
        assertGt(pe, 3 * VE - 1);
        assertEq(dex.sharesOf(t, address(0)), ps);
        assertEq(address(dex).balance, pe);
        assertEq(YewToken(t).balanceOf(address(dex)), pt);
        console.log("ETH raised into the pool", pe);
        console.log("cost to graduate from 1 ETH in", cost);
    }

    function test_thePoolOpensAtThePriceTheCurveEndedOn() public {
        address t = launch(ALICE, 0);
        buy(CAROL, t, 2 ether);
        // the curve's price at the moment it sells out: virtual ETH over virtual tokens at the end
        uint256 yEnd = lp.VIRTUAL_TOKENS() - lp.SALE();
        uint256 xEnd = (lp.k() + yEnd - 1) / yEnd;
        uint256 curveEnd = (xEnd * 1 ether) / yEnd;
        buy(BOB, t, 100 ether);
        (uint256 pe, uint256 pt,) = dex.pools(t);
        uint256 poolPrice = (pe * 1 ether) / pt;
        assertApproxEqRel(poolPrice, curveEnd, 1e9); // one part in a billion
        assertEq(pe, xEnd - VE + (pe - (xEnd - VE))); // the pool got the curve's ETH, rounding surplus included
        assertGe(pe, xEnd - VE);
        assertLe(pe - (xEnd - VE), 10);
    }

    function test_sendingExactlyTheCostToGraduateGraduatesWithNoRefund() public {
        address t = launch(ALICE, 0);
        buy(CAROL, t, 0.3 ether);
        uint256 cost = lp.costToGraduate(t);
        (, uint256 refund) = buy(BOB, t, cost);
        assertEq(refund, 0);
        (, bool graduated,,) = curve(t);
        assertTrue(graduated);
    }

    function test_noCurveTradesAfterGraduation() public {
        address t = launch(ALICE, 0);
        (uint256 got,) = buy(BOB, t, 50 ether);
        vm.startPrank(BOB);
        vm.expectRevert(YewLaunchpad.AlreadyGraduated.selector);
        lp.buy{value: 1 ether}(t, 0, block.timestamp + 60);
        YewToken(t).approve(address(lp), got);
        vm.expectRevert(YewLaunchpad.AlreadyGraduated.selector);
        lp.sell(t, got, 0, block.timestamp + 60);
        vm.stopPrank();
        (uint256 o,,,) = lp.quoteBuy(t, 1 ether);
        assertEq(o, 0);
        assertEq(lp.price(t), 0);
    }

    /// Nobody can open the pool first, price it first, or knock graduation off course by sending things to it.
    function test_nobodyCanFrontRunThePoolBeforeGraduation() public {
        address t = launch(ALICE, 0);
        (uint256 got,) = buy(BOB, t, 2 ether);
        vm.startPrank(BOB);
        YewToken(t).approve(address(dex), type(uint256).max);
        vm.expectRevert(YewDex.Reserved.selector);
        dex.addLiquidity{value: 0.01 ether}(t, got / 10, 0, block.timestamp + 60);
        vm.expectRevert(YewDex.OnlyLaunchpad.selector);
        dex.seed{value: 0.01 ether}(t, got / 10);
        // try to set a price by sending tokens and ETH straight to the DEX
        YewToken(t).transfer(address(dex), got / 2);
        new ForceFeed{value: 5 ether}(payable(address(dex)));
        vm.stopPrank();
        (,,, uint256 eth) = curve(t);
        uint256 cost = lp.costToGraduate(t);
        buy(CAROL, t, cost);
        (uint256 pe, uint256 pt,) = dex.pools(t);
        assertEq(pt, lp.LIQUIDITY(), "a donation leaked into the pool");
        assertGt(pe, eth);
        (, bool graduated,, uint256 left) = curve(t);
        assertTrue(graduated);
        assertEq(left, 0);
        // once graduated, anyone can add at the pool's price
        vm.prank(BOB);
        (uint256 shares,,) = dex.addLiquidity{value: 0.1 ether}(t, got / 4, 1, block.timestamp + 60);
        assertGt(shares, 0);
    }

    function test_donationsToTheLaunchpadChangeNothing() public {
        address t = launch(ALICE, 0);
        (uint256 got,) = buy(BOB, t, 1 ether);
        (uint256 q1,,,) = lp.quoteBuy(t, 1 ether);
        new ForceFeed{value: 7 ether}(payable(address(lp)));
        vm.prank(BOB);
        YewToken(t).transfer(address(lp), got / 2);
        (uint256 q2,,,) = lp.quoteBuy(t, 1 ether);
        assertEq(q1, q2);
        (,, uint256 sold,) = curve(t);
        assertEq(sold, got);
        buy(CAROL, t, 100 ether);
        (, bool graduated,,) = curve(t);
        assertTrue(graduated);
        // the donated ETH and tokens simply stay where they were sent
        assertEq(address(lp).balance, lp.owed(ALICE) + lp.owed(TREASURY) + 7 ether);
        assertEq(YewToken(t).balanceOf(address(lp)), got / 2);
    }

    function test_feesArePulledAndCannotBlockTrades() public {
        Refuser r = new Refuser();
        vm.deal(address(r), 10 ether);
        address t = r.launch(lp);
        buy(BOB, t, 1 ether); // the creator refuses ETH, the trade does not care
        uint256 owedR = lp.owed(address(r));
        assertEq(owedR, 0.005 ether);
        vm.prank(address(r));
        vm.expectRevert(YewLaunchpad.SendFailed.selector);
        lp.withdraw(address(r));
        vm.prank(address(r));
        lp.withdraw(CAROL);
        assertEq(CAROL.balance, 1000 ether + owedR);
        assertEq(lp.owed(address(r)), 0);
        vm.prank(TREASURY);
        lp.withdraw(TREASURY);
        assertEq(TREASURY.balance, 0.005 ether);
        vm.prank(TREASURY);
        vm.expectRevert(YewLaunchpad.Amount.selector);
        lp.withdraw(TREASURY);
        // a buyer that refuses its own refund only fails its own buy
        vm.expectRevert(YewLaunchpad.SendFailed.selector);
        r.buy{value: 100 ether}(lp, t);
        (, bool graduated,,) = curve(t);
        assertFalse(graduated);
    }

    function test_nobodyCanReenterWhileThePadPays() public {
        address t = launch(ALICE, 0);
        Reentrant r = new Reentrant(lp);
        vm.deal(address(r), 100 ether);
        // the refund on a buy that sells the curve out calls receive(), which tries to trade again
        r.buy{value: 20 ether}(t);
        assertGt(r.tries(), 0);
        assertEq(r.seen(), YewLaunchpad.Reentrancy.selector);
    }

    function test_reentryDuringASellIsRefused() public {
        address t = launch(ALICE, 0);
        Reentrant r = new Reentrant(lp);
        vm.deal(address(r), 10 ether);
        r.buy{value: 1 ether}(t);
        r.sellAll();
        assertEq(r.seen(), YewLaunchpad.Reentrancy.selector);
        assertEq(address(lp).balance, owedTotal(t));
    }

    function test_aDevBuyHappensInTheLaunchTransaction() public {
        vm.prank(ALICE);
        (address t, uint256 got) = lp.launch{value: 0.5 ether}("Dev buy", "DEV", "", 1, block.timestamp + 60);
        assertGt(got, 0);
        assertEq(YewToken(t).balanceOf(ALICE), got);
        vm.prank(ALICE);
        vm.expectRevert(YewLaunchpad.Slippage.selector);
        lp.launch{value: 0.5 ether}("Dev buy", "DEV", "", type(uint256).max, block.timestamp + 60);
    }

    function test_dustBuysWork() public {
        address t = launch(ALICE, 0);
        (uint256 out,) = buy(BOB, t, 1);
        assertGt(out, 0);
        (out,) = buy(BOB, t, 99);
        assertGt(out, 0);
        assertEq(lp.owed(ALICE), 0); // under 100 wei the fee rounds to zero, never below
        assertEq(address(lp).balance, owedTotal(t));
    }

    function test_pageShowsEverything() public {
        launch(ALICE, 0);
        launch(BOB, 0.1 ether);
        YewLaunchpad.Info[] memory p = lp.page(0, 10);
        assertEq(p.length, 2);
        assertEq(p[1].creator, BOB);
        assertEq(p[1].symbol, "YEWT");
        assertGt(p[1].sold, 0);
        assertEq(lp.page(5, 10).length, 0);
        // any count works, however large (review: start + count used to overflow)
        assertEq(lp.page(0, type(uint256).max).length, 2);
        assertEq(lp.page(1, type(uint256).max).length, 1);
        assertEq(lp.page(type(uint256).max, type(uint256).max).length, 0);
    }

    function test_gasOfEachStep() public {
        vm.prank(ALICE);
        uint256 g = gasleft();
        (address t,) = lp.launch("Gas", "GAS", "measuring", 0, block.timestamp + 60);
        console.log("launch gas", g - gasleft());
        vm.prank(BOB);
        g = gasleft();
        lp.buy{value: 0.1 ether}(t, 0, block.timestamp + 60);
        console.log("buy gas", g - gasleft());
        vm.prank(BOB);
        YewToken(t).approve(address(lp), type(uint256).max);
        uint256 bal = YewToken(t).balanceOf(BOB);
        vm.prank(BOB);
        g = gasleft();
        lp.sell(t, bal / 2, 0, block.timestamp + 60);
        console.log("sell gas", g - gasleft());
        vm.prank(CAROL);
        g = gasleft();
        lp.buy{value: 100 ether}(t, 0, block.timestamp + 60);
        console.log("graduating buy gas", g - gasleft());
    }
}
