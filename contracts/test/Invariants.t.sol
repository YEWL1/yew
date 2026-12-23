// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {YewLaunchpad} from "../src/YewLaunchpad.sol";
import {YewDex} from "../src/YewDex.sol";
import {YewToken} from "../src/YewToken.sol";
import {ForceFeed} from "./YewLaunchpad.t.sol";

/// Random people doing random things to the launchpad and the DEX: buying, selling, graduating, swapping, adding and
/// removing liquidity, collecting fees, and throwing ETH and tokens at both contracts. It keeps its own books of what
/// was sent where, so the invariants can check the contracts' books against them.
contract Handler is Test {
    YewLaunchpad public immutable lp;
    YewDex public immutable dex;
    address public immutable treasury;
    address[4] public actors = [address(0xA1), address(0xA2), address(0xA3), address(0xA4)];
    address[] public tokens;

    uint256 public dealt; // all the ETH that ever entered the system
    uint256 public forcedLp;
    uint256 public forcedDex;
    mapping(address => uint256) public donatedLp;
    mapping(address => uint256) public donatedDex;
    mapping(address => uint256) public lastPerShare;
    bool public feeMismatch;
    bool public perShareDropped;
    uint256 public graduations;

    constructor(YewLaunchpad lp_, address treasury_) {
        lp = lp_;
        dex = lp_.dex();
        treasury = treasury_;
        for (uint256 i; i < 3; i++) {
            vm.prank(actors[i]);
            (address t,) = lp.launch("Invariant", "INV", "", 0, block.timestamp + 1 days);
            tokens.push(t);
        }
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    function _fund(address who, uint256 eth) internal {
        vm.deal(who, who.balance + eth);
        dealt += eth;
    }

    function _owedSum() internal view returns (uint256 s) {
        for (uint256 i; i < 4; i++) s += lp.owed(actors[i]);
        s += lp.owed(treasury);
    }

    function _graduated(address t) internal view returns (bool g) {
        (,, g,,) = lp.curves(t);
    }

    /// value per share of a pool, sqrt(eth * tokens) / shares, must never fall
    function _trackPool(address t) internal {
        (uint256 e, uint256 k, uint256 s) = dex.pools(t);
        if (s == 0) return;
        uint256 v = (_sqrt(e * k) * 1e18) / s;
        if (lastPerShare[t] != 0 && v + 1 < lastPerShare[t]) perShareDropped = true;
        lastPerShare[t] = v;
    }

    // ------------------------------------------------------------------ the launchpad

    function buy(uint256 a, uint256 ti, uint256 eth) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        eth = bound(eth, 1, 12 ether);
        _fund(who, eth);
        (, uint256 used, uint256 fee,) = lp.quoteBuy(t, eth);
        uint256 before = _owedSum();
        vm.prank(who);
        try lp.buy{value: eth}(t, 0, block.timestamp + 60) returns (uint256, uint256 refund) {
            if (_owedSum() - before != fee || eth - refund != used) feeMismatch = true;
            if (_graduated(t)) graduations++;
        } catch {}
        _trackPool(t);
    }

    function sell(uint256 a, uint256 ti, uint256 frac) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        uint256 amount = (YewToken(t).balanceOf(who) * bound(frac, 1, 100)) / 100;
        if (amount == 0 || _graduated(t)) return;
        (uint256 out, uint256 fee) = lp.quoteSell(t, amount);
        uint256 before = _owedSum();
        uint256 ethBefore = who.balance;
        vm.startPrank(who);
        YewToken(t).approve(address(lp), amount);
        try lp.sell(t, amount, 0, block.timestamp + 60) returns (uint256 got) {
            if (_owedSum() - before != fee || got != out || who.balance - ethBefore != out) feeMismatch = true;
        } catch {}
        vm.stopPrank();
    }

    function withdraw(uint256 a) external {
        address who = a % 5 == 4 ? treasury : actors[a % 4];
        vm.prank(who);
        try lp.withdraw(who) {} catch {}
    }

    function launch(uint256 a, uint256 eth) external {
        if (tokens.length >= 6) return;
        address who = actors[a % 4];
        eth = bound(eth, 0, 3 ether);
        _fund(who, eth);
        vm.prank(who);
        try lp.launch{value: eth}("More", "MORE", "", 0, block.timestamp + 60) returns (address t, uint256) {
            tokens.push(t);
        } catch {}
    }

    // ------------------------------------------------------------------ the DEX

    function dexBuy(uint256 a, uint256 ti, uint256 eth) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        eth = bound(eth, 1, 20 ether);
        _fund(who, eth);
        vm.prank(who);
        try dex.buy{value: eth}(t, 0, block.timestamp + 60) {} catch {}
        _trackPool(t);
    }

    function dexSell(uint256 a, uint256 ti, uint256 frac) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        uint256 amount = (YewToken(t).balanceOf(who) * bound(frac, 1, 100)) / 100;
        if (amount == 0) return;
        vm.startPrank(who);
        YewToken(t).approve(address(dex), amount);
        try dex.sell(t, amount, 0, block.timestamp + 60) {} catch {}
        vm.stopPrank();
        _trackPool(t);
    }

    function addLiquidity(uint256 a, uint256 ti, uint256 eth) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        eth = bound(eth, 1, 5 ether);
        _fund(who, eth);
        uint256 bal = YewToken(t).balanceOf(who);
        if (bal == 0) return;
        vm.startPrank(who);
        YewToken(t).approve(address(dex), bal);
        try dex.addLiquidity{value: eth}(t, bal, 0, block.timestamp + 60) {} catch {}
        vm.stopPrank();
        _trackPool(t);
    }

    function removeLiquidity(uint256 a, uint256 ti, uint256 frac) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        uint256 shares = (dex.sharesOf(t, who) * bound(frac, 1, 100)) / 100;
        if (shares == 0) return;
        vm.prank(who);
        try dex.removeLiquidity(t, shares, 0, 0, block.timestamp + 60) {} catch {}
        _trackPool(t);
    }

    // ------------------------------------------------------------------ throwing things at the contracts

    function forceEth(uint256 eth, bool toDex) external {
        eth = bound(eth, 1, 5 ether);
        _fund(address(this), eth);
        new ForceFeed{value: eth}(payable(toDex ? address(dex) : address(lp)));
        if (toDex) forcedDex += eth;
        else forcedLp += eth;
    }

    function donateTokens(uint256 a, uint256 ti, uint256 frac, bool toDex) external {
        address who = actors[a % 4];
        address t = tokens[ti % tokens.length];
        uint256 amount = (YewToken(t).balanceOf(who) * bound(frac, 1, 50)) / 100;
        if (amount == 0) return;
        vm.prank(who);
        YewToken(t).transfer(toDex ? address(dex) : address(lp), amount);
        if (toDex) donatedDex[t] += amount;
        else donatedLp[t] += amount;
    }

    function wait(uint256 s) external {
        vm.warp(block.timestamp + bound(s, 1, 3600));
    }

    function _sqrt(uint256 y) internal pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}

contract InvariantsTest is StdInvariant, Test {
    YewLaunchpad lp;
    YewDex dex;
    Handler h;
    address constant TREASURY = address(0x7EA5);

    function setUp() public {
        lp = new YewLaunchpad(3 ether, TREASURY);
        dex = lp.dex();
        h = new Handler(lp, TREASURY);
        targetContract(address(h));
    }

    function _actor(uint256 i) internal view returns (address) {
        return h.actors(i);
    }

    /// The launchpad holds, to the wei, the ETH of every open curve plus every fee it owes, plus whatever was forced on it.
    function invariant_launchpadEthIsFullyBacked() public view {
        uint256 need;
        for (uint256 i; i < h.tokenCount(); i++) {
            (,,,, uint256 eth) = lp.curves(h.tokens(i));
            need += eth;
        }
        for (uint256 i; i < 4; i++) need += lp.owed(_actor(i));
        need += lp.owed(TREASURY);
        assertEq(address(lp).balance, need + h.forcedLp());
    }

    /// Every token the curve has not sold, and the 200M for the pool, are still there; nobody sold more than was sold.
    function invariant_curveTokensAreAllThere() public view {
        for (uint256 i; i < h.tokenCount(); i++) {
            address t = h.tokens(i);
            (,, bool graduated, uint256 sold, uint256 eth) = lp.curves(t);
            assertLe(sold, lp.SALE());
            assertEq(graduated, sold == lp.SALE());
            uint256 held = graduated ? 0 : lp.SALE() - sold + lp.LIQUIDITY();
            assertEq(YewToken(t).balanceOf(address(lp)), held + h.donatedLp(t));
            if (!graduated) assertGe((lp.virtualEth() + eth) * (lp.VIRTUAL_TOKENS() - sold), lp.k());
            else assertEq(eth, 0);
        }
    }

    /// The DEX holds exactly its pools' reserves, plus whatever was forced or donated, and shares add up.
    function invariant_dexIsFullyBacked() public view {
        uint256 eth;
        for (uint256 i; i < h.tokenCount(); i++) {
            address t = h.tokens(i);
            (uint256 e, uint256 tk, uint256 s) = dex.pools(t);
            eth += e;
            assertEq(YewToken(t).balanceOf(address(dex)), tk + h.donatedDex(t));
            uint256 owned = dex.sharesOf(t, address(0));
            for (uint256 j; j < 4; j++) owned += dex.sharesOf(t, _actor(j));
            assertEq(owned, s);
            if (s != 0) {
                assertGt(e, 0);
                assertGt(tk, 0);
            }
        }
        assertEq(address(dex).balance, eth + h.forcedDex());
    }

    /// No ETH is made or lost: it only moves between the people, the treasury and the two contracts.
    function invariant_noEthIsCreatedOrDestroyed() public view {
        uint256 total = address(lp).balance + address(dex).balance + TREASURY.balance;
        for (uint256 i; i < 4; i++) total += _actor(i).balance;
        assertEq(total, h.dealt());
    }

    /// Every token's billion is accounted for.
    function invariant_supplyIsConserved() public view {
        for (uint256 i; i < h.tokenCount(); i++) {
            YewToken t = YewToken(h.tokens(i));
            uint256 sum = t.balanceOf(address(lp)) + t.balanceOf(address(dex)) + t.balanceOf(TREASURY);
            for (uint256 j; j < 4; j++) sum += t.balanceOf(_actor(j));
            assertEq(sum, t.totalSupply());
        }
    }

    /// Each trade charged its fee exactly once, and no pool's value per share ever went down.
    function invariant_feesOnceAndSharesNeverLoseValue() public view {
        assertFalse(h.feeMismatch());
        assertFalse(h.perShareDropped());
    }
}
