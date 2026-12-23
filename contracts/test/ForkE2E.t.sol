// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../src/YewAccount.sol";
import {YewLaunchpad} from "../src/YewLaunchpad.sol";
import {YewDex} from "../src/YewDex.sol";
import {YewToken} from "../src/YewToken.sol";
import {Signer} from "./utils/Signer.sol";

interface IGasPriceOracle {
    function getL1Fee(bytes memory data) external view returns (uint256);
}

/// The whole life of a token on a fork of Ink mainnet, every step signed by a post-quantum account and carried by a
/// courier that only pays gas: open an account, launch with a dev buy, buy, sell, sell the curve out and graduate into a
/// locked DEX pool, swap both ways on the DEX, add and remove liquidity, collect creator fees, and leave with the ETH.
/// Each step logs its gas, calldata and Ink's L1 data fee, with every account and storage slot cold as in a real
/// transaction.
///
///   YEW_FORK=true forge test --match-path test/ForkE2E.t.sol -vv
contract ForkE2ETest is Test {
    IGasPriceOracle constant ORACLE = IGasPriceOracle(0x420000000000000000000000000000000000000F);
    address constant COURIER = address(0xC0C0);
    address constant TREASURY = address(0x7EA5);
    address constant EXIT = address(0xE417);

    YewAccountFactory factory;
    YewLaunchpad lp;
    YewDex dex;
    Signer creatorKeys;
    Signer traderKeys;
    YewAccount creator;
    YewAccount trader;
    uint256 totalWei;
    /// The next key each account may sign with, kept as the browser wallet keeps it: past every key it ever signed
    /// with, whether or not that signature landed.
    mapping(address => uint256) internal used;

    function _fork() internal returns (bool) {
        if (!vm.envOr("YEW_FORK", false)) {
            vm.skip(true, "set YEW_FORK=true to run against a fork of Ink");
            return false;
        }
        vm.createSelectFork("ink");
        assertEq(block.chainid, 57073, "not Ink");
        console.log("Ink block", block.number);
        console.log("base fee (wei)", block.basefee);
        factory = new YewAccountFactory();
        lp = new YewLaunchpad(3 ether, TREASURY);
        dex = lp.dex();

        uint256[] memory real = new uint256[](12);
        for (uint256 i; i < 12; i++) real[i] = i;
        creatorKeys = new Signer(keccak256("fork e2e creator"));
        traderKeys = new Signer(keccak256("fork e2e trader"));
        bytes32 rc = creatorKeys.build(0, real);
        bytes32 rt = traderKeys.build(0, real);
        creator = YewAccount(payable(factory.addressOf(rc, creatorKeys.seed())));
        trader = YewAccount(payable(factory.addressOf(rt, traderKeys.seed())));
        // ETH arrives at the accounts' addresses before they exist, as from an exchange withdrawal
        vm.deal(address(creator), 2 ether);
        vm.deal(address(trader), 40 ether);
        vm.deal(COURIER, 1 ether);
        return true;
    }

    function _coolAll() internal {
        address[7] memory all = [address(factory), address(lp), address(dex), address(creator), address(trader), COURIER, TREASURY];
        for (uint256 i; i < all.length; i++) vm.cool(all[i]);
        if (lp.tokenCount() != 0) vm.cool(lp.tokens(0));
    }

    /// Sign `calls` with the account's next key and have the courier carry them. Returns the batch's result.
    function _send(string memory what, Signer keys, YewAccount acct, YewAccount.Call[] memory calls, bool first)
        internal
        returns (bool ok)
    {
        bytes memory data = _signed(keys, acct, calls, first, _key(acct, first));
        ok = _carry(what, first ? address(factory) : address(acct), data);
    }

    function _key(YewAccount acct, bool first) internal returns (uint256 k) {
        k = first ? 0 : acct.next();
        if (used[address(acct)] > k) k = used[address(acct)];
        used[address(acct)] = k + 1;
    }

    function _signed(Signer keys, YewAccount acct, YewAccount.Call[] memory calls, bool first, uint256 key)
        internal
        view
        returns (bytes memory)
    {
        YewAccount.Auth memory a = YewAccount.Auth(key, first ? 0 : acct.nonce(), block.timestamp + 600, 1_000_000);
        bytes32 d = first ? _firstDigest(acct, calls, a) : acct.digest(calls, a);
        (bytes32[67] memory sig, bytes32[10] memory path) = keys.sign(0, a.key, d);
        if (first) return abi.encodeCall(YewAccountFactory.createAndExecute, (keys.rootOf(0), keys.seed(), calls, a, sig, path));
        return abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
    }

    function _carry(string memory what, address to, bytes memory data) internal returns (bool) {
        _coolAll();
        vm.prank(COURIER, COURIER);
        uint256 g = gasleft();
        (bool sent, bytes memory ret) = to.call(data);
        uint256 used = g - gasleft();
        assertTrue(sent, "courier transaction failed");
        _report(what, used, data);
        return abi.decode(ret, (bool));
    }

    /// Before the account exists there is no contract to ask for the digest, so work it out as the wallet does.
    function _firstDigest(YewAccount acct, YewAccount.Call[] memory calls, YewAccount.Auth memory a)
        internal
        view
        returns (bytes32)
    {
        bytes memory packed;
        for (uint256 i; i < calls.length; i++) {
            packed = bytes.concat(packed, abi.encode(calls[i].to, calls[i].value, keccak256(calls[i].data)));
        }
        return keccak256(abi.encode(keccak256("YEW account batch v1"), block.chainid, address(acct), uint32(0), a.key, a.nonce, a.deadline, a.gas, keccak256(packed)));
    }

    function _report(string memory what, uint256 execGas, bytes memory data) internal {
        uint256 zeros;
        for (uint256 i; i < data.length; i++) if (data[i] == 0) zeros++;
        uint256 calldataGas = zeros * 4 + (data.length - zeros) * 16;
        uint256 txGas = 21000 + calldataGas + execGas;
        uint256 l1 = ORACLE.getL1Fee(data);
        uint256 cost = txGas * block.basefee + l1;
        totalWei += cost;
        console.log(what);
        console.log("   gas", txGas, "calldata bytes", data.length);
        console.log("   wei at the fork's base fee, L1 fee included", cost);
    }

    function _one(address to, uint256 value, bytes memory data) internal pure returns (YewAccount.Call[] memory c) {
        c = new YewAccount.Call[](1);
        c[0] = YewAccount.Call(to, value, data);
    }

    function _two(address to1, bytes memory d1, address to2, uint256 v2, bytes memory d2)
        internal
        pure
        returns (YewAccount.Call[] memory c)
    {
        c = new YewAccount.Call[](2);
        c[0] = YewAccount.Call(to1, 0, d1);
        c[1] = YewAccount.Call(to2, v2, d2);
    }

    address t;
    uint256 dl;

    function test_launchAndTradeEndToEndFromPostQuantumAccounts() public {
        if (!_fork()) return;
        dl = block.timestamp + 3600;
        _launchAndCurve();
        _graduate();
        _dex();
        _creatorLeaves();
        // the courier paid gas and got nothing else
        assertEq(COURIER.balance, 1 ether);
        assertEq(YewToken(t).balanceOf(COURIER), 0);
        console.log("all eleven steps, wei", totalWei);
    }

    function _launchAndCurve() internal {
        // the creator's first transaction opens the account and launches with a 0.1 ETH dev buy
        bool ok = _send(
            "1. open account + launch + 0.1 ETH dev buy",
            creatorKeys,
            creator,
            _one(address(lp), 0.1 ether, abi.encodeCall(YewLaunchpad.launch, ("Yew Fork", "YFORK", "launched from a post-quantum account", 1, dl))),
            true
        );
        assertTrue(ok);
        assertGt(address(creator).code.length, 0);
        t = lp.tokens(0);
        (address who,,,,) = lp.curves(t);
        assertEq(who, address(creator));
        assertGt(YewToken(t).balanceOf(address(creator)), 0);

        // the trader opens their account with a 1 ETH buy, slippage set from the quote
        (uint256 q,,,) = lp.quoteBuy(t, 1 ether);
        ok = _send("2. open account + buy 1 ETH on the curve", traderKeys, trader, _one(address(lp), 1 ether, abi.encodeCall(YewLaunchpad.buy, (t, q, dl))), true);
        assertTrue(ok);
        assertEq(YewToken(t).balanceOf(address(trader)), q);

        // approve and sell half in one batch
        uint256 half = q / 2;
        (uint256 qs,) = lp.quoteSell(t, half);
        uint256 before = address(trader).balance;
        YewAccount.Call[] memory c = _two(t, abi.encodeCall(YewToken.approve, (address(lp), half)), address(lp), 0, abi.encodeCall(YewLaunchpad.sell, (t, half, qs, dl)));
        ok = _send("3. approve + sell half on the curve (one batch)", traderKeys, trader, c, false);
        assertTrue(ok);
        assertEq(address(trader).balance, before + qs);

        // a buy with a too-tight slippage limit fails, so its whole transaction fails: nothing moves and the key and the
        // nonce stay unspent (the wallet still moves on to the next key; the courier paid for a failed transaction)
        (uint256 n0, uint256 k0) = (trader.nonce(), trader.next());
        c = _one(address(lp), 1 ether, abi.encodeCall(YewLaunchpad.buy, (t, type(uint256).max, dl)));
        bytes memory data = _signed(traderKeys, trader, c, false, _key(trader, false));
        _coolAll();
        vm.prank(COURIER, COURIER);
        uint256 g = gasleft();
        (bool sent, bytes memory ret) = address(trader).call(data);
        uint256 used_ = g - gasleft();
        assertFalse(sent, "a failing batch must fail its transaction");
        assertEq(bytes4(ret), YewAccount.CallFailed.selector);
        _report("4. a buy that fails its slippage limit (transaction fails, nothing spent)", used_, data);
        assertEq(trader.nonce(), n0);
        assertEq(trader.next(), k0);
    }

    function _graduate() internal {
        // buy the rest of the curve: the last buy is filled in part, refunded, and graduates the token into the DEX
        uint256 cost = lp.costToGraduate(t);
        uint256 before = address(trader).balance;
        YewAccount.Call[] memory c = _one(address(lp), 20 ether, abi.encodeCall(YewLaunchpad.buy, (t, 1, dl)));
        bool ok = _send("5. sell the curve out: partial fill + refund + graduation", traderKeys, trader, c, false);
        assertTrue(ok);
        assertEq(address(trader).balance, before - cost);
        (,, bool graduated,,) = lp.curves(t);
        assertTrue(graduated);
        (uint256 pe, uint256 pt, uint256 ps) = dex.pools(t);
        assertEq(pt, lp.LIQUIDITY());
        assertEq(dex.sharesOf(t, address(0)), ps);
        console.log("   pool opened with ETH", pe);
    }

    function _dex() internal {
        uint256 q = dex.quote(t, true, 0.5 ether);
        bool ok = _send("6. DEX buy 0.5 ETH", traderKeys, trader, _one(address(dex), 0.5 ether, abi.encodeCall(YewDex.buy, (t, q, dl))), false);
        assertTrue(ok);
        uint256 amt = YewToken(t).balanceOf(address(trader)) / 4;
        uint256 qs = dex.quote(t, false, amt);
        YewAccount.Call[] memory c = _two(t, abi.encodeCall(YewToken.approve, (address(dex), amt)), address(dex), 0, abi.encodeCall(YewDex.sell, (t, amt, qs, dl)));
        ok = _send("7. approve + DEX sell", traderKeys, trader, c, false);
        assertTrue(ok);

        // add liquidity next to the locked shares, then take it out again
        amt = YewToken(t).balanceOf(address(trader));
        c = _two(t, abi.encodeCall(YewToken.approve, (address(dex), amt)), address(dex), 1 ether, abi.encodeCall(YewDex.addLiquidity, (t, amt, 1, dl)));
        ok = _send("8. approve + add liquidity", traderKeys, trader, c, false);
        assertTrue(ok);
        uint256 shares = dex.sharesOf(t, address(trader));
        assertGt(shares, 0);
        c = _one(address(dex), 0, abi.encodeCall(YewDex.removeLiquidity, (t, shares, 1, 1, dl)));
        ok = _send("9. remove liquidity", traderKeys, trader, c, false);
        assertTrue(ok);
        assertEq(dex.sharesOf(t, address(trader)), 0);
    }

    function _creatorLeaves() internal {
        // the creator collects their half of the fees into the account, then sends everything out
        assertGt(lp.owed(address(creator)), 0);
        YewAccount.Call[] memory c = _one(address(lp), 0, abi.encodeCall(YewLaunchpad.withdraw, (address(creator))));
        bool ok = _send("10. collect creator fees", creatorKeys, creator, c, false);
        assertTrue(ok);
        assertEq(lp.owed(address(creator)), 0);
        uint256 all = address(creator).balance;
        ok = _send("11. send all ETH to an outside address", creatorKeys, creator, _one(EXIT, all, ""), false);
        assertTrue(ok);
        assertEq(EXIT.balance, all);
    }
}
