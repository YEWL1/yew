// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {YewAccount, YewAccountFactory} from "../../src/YewAccount.sol";
import {Signer} from "../utils/Signer.sol";

/// A target whose revert payload size its owner can switch at will.
contract Loud {
    uint256 public size;

    function setSize(uint256 s) external {
        size = s;
    }

    function ping() external view {
        uint256 s = size;
        if (s != 0) {
            assembly {
                revert(0, s)
            }
        }
    }
}

/// REVIEW FINDING 3 (low), now a regression test.
///
/// execute() used to copy a failed batch's whole revert data and log all of it, paid from what the courier sent on top of
/// a.gas, with the size set by state the signer controls. A signer could let a relay simulate a cheap batch, then flip
/// the target to fail with ~100 KB of revert data, so the relay's transaction ran out of gas after the batch, again and
/// again. Now a failing call's reason is cut to 256 bytes before anyone copies it, a failed batch fails its transaction
/// with that short reason, and nothing is logged: a signer who flips a target makes the relay pay about what an ordinary
/// batch costs, and the relay's rate limits bound how often.
contract CourierGasGriefTest is Test {
    YewAccountFactory factory;
    Signer signer;
    YewAccount acct;
    Loud loud;
    address constant RELAY = address(0xC0C0);

    function setUp() public {
        factory = new YewAccountFactory();
        signer = new Signer(keccak256("courier gas grief"));
        uint256[] memory real = new uint256[](1);
        acct = YewAccount(payable(factory.create(signer.build(0, real), signer.seed())));
        loud = new Loud();
    }

    function test_aHugeRevertCostsTheRelayNoMoreThanAnOrdinaryBatch() public {
        YewAccount.Call[] memory calls = new YewAccount.Call[](1);
        calls[0] = YewAccount.Call(address(loud), 0, abi.encodeCall(Loud.ping, ()));
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 500_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = signer.signBatch(acct, calls, a);
        bytes memory data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));

        // the relay simulates: the batch is cheap and lands
        uint256 relayGas = 800_000;
        uint256 snap = vm.snapshotState();
        vm.prank(RELAY);
        uint256 g0 = gasleft();
        (bool simOk,) = address(acct).call{gas: relayGas}(data);
        uint256 ordinary = g0 - gasleft();
        assertTrue(simOk, "simulation lands");
        vm.revertToState(snap);

        // the signer flips the target to fail with 100 KB just before the relay's transaction lands
        loud.setSize(100_000);
        uint256 before = gasleft();
        vm.prank(RELAY);
        (bool sent, bytes memory ret) = address(acct).call{gas: relayGas}(data);
        uint256 burnt = before - gasleft();
        assertFalse(sent, "the batch failed, so the transaction failed");
        assertEq(acct.next(), 0, "and spent nothing");
        assertEq(ret.length, 4 + 32 * 3 + 256, "with the reason cut to 256 bytes");
        assertEq(bytes4(ret), YewAccount.CallFailed.selector);
        emit log_named_uint("gas of the ordinary batch", ordinary);
        emit log_named_uint("gas of the flipped batch", burnt);
        assertLt(burnt, ordinary + 60_000, "about what an ordinary batch costs, nowhere near the 800k limit");
    }
}
