// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {HashAccount, HashAccountFactory} from "./notch/HashAccount.sol";
import {FalconVerifier} from "./talon/FalconVerifier.sol";
import {TalonAccount, IFalconVerifier} from "./talon/TalonAccount.sol";
import {TalonFactory} from "./talon/TalonFactory.sol";
import {YewAccount, YewAccountFactory} from "../src/YewAccount.sol";
import {Signer} from "../test/utils/Signer.sol";

interface IGasPriceOracle {
    function getL1Fee(bytes memory data) external view returns (uint256);
}

contract BenchToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// The two account designs we already had, copied unchanged from TALON and NOTCH, and the YEW account written from
/// NOTCH's idea, measured on a fork of Ink mainnet: gas for one signed action, the calldata it needs, and what Ink's own
/// fee oracle charges for that calldata on L1.
contract Bench is Test {
    IGasPriceOracle constant ORACLE = IGasPriceOracle(0x420000000000000000000000000000000000000F);
    address constant BOB = address(0xB0B);
    address constant COURIER = address(0xC0C0);

    function setUp() public {
        vm.createSelectFork("ink");
        assertEq(block.chainid, 57073, "not Ink");
        console.log("Ink block", block.number, "base fee (wei)", block.basefee);
    }

    function _report(string memory what, uint256 execGas, bytes memory data) internal view {
        uint256 zeros;
        for (uint256 i; i < data.length; i++) if (data[i] == 0) zeros++;
        uint256 calldataGas = zeros * 4 + (data.length - zeros) * 16;
        console.log(what);
        console.log("  execution gas", execGas);
        console.log("  calldata bytes", data.length, "calldata gas", calldataGas);
        console.log("  whole transaction gas (21000 + calldata + execution)", 21000 + calldataGas + execGas);
        console.log("  L1 data fee from Ink's oracle (wei)", ORACLE.getL1Fee(data));
    }

    // ------------------------------------------------------------------ NOTCH: Winternitz keys under a Merkle root

    function _sk(uint32 leaf, uint256 c) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("bench", leaf, uint8(c)));
    }

    function _chain(bytes32 v, uint256 from, uint256 to, uint32 leaf, uint256 c) internal pure returns (bytes32) {
        for (uint256 s = from; s < to; s++) v = keccak256(abi.encodePacked(v, leaf, uint8(c), uint8(s)));
        return v;
    }

    function _digits(bytes32 d) internal pure returns (uint256[67] memory n) {
        uint256 sum;
        for (uint256 c; c < 64; c++) {
            n[c] = (uint256(d) >> (252 - 4 * c)) & 15;
            sum += 15 - n[c];
        }
        for (uint256 c; c < 3; c++) n[64 + c] = (sum >> (8 - 4 * c)) & 15;
    }

    function _leaf(uint32 leaf) internal pure returns (bytes32) {
        bytes32[67] memory ends;
        for (uint256 c; c < 67; c++) ends[c] = _chain(_sk(leaf, c), 0, 15, leaf, c);
        return keccak256(abi.encodePacked(ends));
    }

    function _sign(bytes32 d, uint32 leaf) internal pure returns (bytes32[67] memory sig) {
        uint256[67] memory n = _digits(d);
        for (uint256 c; c < 67; c++) sig[c] = _chain(_sk(leaf, c), 0, n[c], leaf, c);
    }

    /// leaves 0 and 1 are real keys; every other sibling is filler, which the verifier cannot tell apart
    function _tree(uint32 height) internal pure returns (bytes32 root, bytes32[] memory p0, bytes32[] memory p1) {
        p0 = new bytes32[](height);
        p1 = new bytes32[](height);
        bytes32 l0 = _leaf(0);
        bytes32 l1 = _leaf(1);
        p0[0] = l1;
        p1[0] = l0;
        bytes32 node = keccak256(abi.encodePacked(l0, l1));
        for (uint256 k = 1; k < height; k++) {
            bytes32 filler = keccak256(abi.encodePacked("filler", k));
            p0[k] = filler;
            p1[k] = filler;
            node = keccak256(abi.encodePacked(node, filler));
        }
        root = node;
    }

    function test_notchHashAccount() public {
        uint32 height = 10;
        (bytes32 root, bytes32[] memory p0, bytes32[] memory p1) = _tree(height);
        HashAccountFactory factory = new HashAccountFactory();
        HashAccount acct = HashAccount(factory.create(root, height));
        BenchToken token = new BenchToken();
        token.mint(address(acct), 100 ether);

        // 1. an empty batch: only the signature check and the bookkeeping
        HashAccount.Call[] memory none = new HashAccount.Call[](0);
        bytes32[67] memory sig = _sign(acct.digest(0, none), 0);
        bytes memory data = abi.encodeCall(HashAccount.execute, (none, 0, sig, p0));
        vm.prank(COURIER);
        uint256 g = gasleft();
        assertTrue(acct.execute(none, 0, sig, p0));
        _report("NOTCH HashAccount, empty batch (height 10 tree = 1024 keys)", g - gasleft(), data);

        // 2. one token transfer
        HashAccount.Call[] memory calls = new HashAccount.Call[](1);
        calls[0] = HashAccount.Call(address(token), abi.encodeCall(BenchToken.transfer, (BOB, 1 ether)));
        sig = _sign(acct.digest(1, calls), 1);
        data = abi.encodeCall(HashAccount.execute, (calls, 1, sig, p1));
        vm.prank(COURIER);
        g = gasleft();
        assertTrue(acct.execute(calls, 1, sig, p1));
        _report("NOTCH HashAccount, one token transfer", g - gasleft(), data);
        assertEq(token.balanceOf(BOB), 1 ether);
    }

    // ------------------------------------------------------------------ TALON: Falcon-512 spending key

    function test_talonFalcon() public {
        string memory json = vm.readFile("bench/falcon-vector.json");
        bytes memory pk = vm.parseJsonBytes(json, ".pkNtt");
        FalconVerifier verifier = new FalconVerifier();
        TalonFactory factory = new TalonFactory(IFalconVerifier(address(verifier)));
        TalonAccount acct = TalonAccount(payable(factory.createAccount(keccak256(pk), bytes32(uint256(1)), 1 ether, bytes32(0))));
        vm.deal(address(acct), 1 ether);

        bytes32 d = acct.spendDigest(BOB, 0.01 ether, "");
        if (d != vm.parseJsonBytes32(json, ".digest")) {
            console.log("sign this digest: node bench/falcon-vector.mjs", vm.toString(d));
            revert("falcon-vector.json is for another digest");
        }
        bytes memory salt = vm.parseJsonBytes(json, ".salt");
        bytes memory s2 = vm.parseJsonBytes(json, ".s2");

        uint256 g = gasleft();
        assertTrue(verifier.verify(pk, d, salt, s2));
        console.log("TALON FalconVerifier.verify alone, gas", g - gasleft());

        bytes memory data = abi.encodeCall(TalonAccount.spend, (BOB, 0.01 ether, "", pk, salt, s2));
        vm.prank(COURIER);
        g = gasleft();
        acct.spend(BOB, 0.01 ether, "", pk, salt, s2);
        _report("TALON account, Falcon-512 spend of 0.01 ETH", g - gasleft(), data);
        assertEq(BOB.balance, 0.01 ether);
    }

    // ------------------------------------------------------------------ YEW: the account this repo ships

    function test_yewAccount() public {
        Signer keys = new Signer(keccak256("yew account benchmark"));
        uint256[] memory real = new uint256[](2);
        real[0] = 0;
        real[1] = 1;
        bytes32 root = keys.build(0, real);
        YewAccountFactory factory = new YewAccountFactory();
        YewAccount acct = YewAccount(payable(factory.create(root, keys.seed())));
        vm.deal(address(acct), 1 ether);
        BenchToken token = new BenchToken();
        token.mint(address(acct), 100 ether);

        // 1. a 0.01 ETH payment, as measured for TALON
        YewAccount.Call[] memory calls = new YewAccount.Call[](1);
        calls[0] = YewAccount.Call(BOB, 0.01 ether, "");
        YewAccount.Auth memory a = YewAccount.Auth(0, 0, block.timestamp + 600, 200_000);
        (bytes32[67] memory sig, bytes32[10] memory path) = keys.signBatch(acct, calls, a);
        bytes memory data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
        vm.prank(COURIER);
        uint256 g = gasleft();
        assertTrue(acct.execute(calls, a, sig, path));
        _report("YEW account, 0.01 ETH payment", g - gasleft(), data);
        assertEq(BOB.balance, 0.01 ether);

        // 2. one token transfer, as measured for NOTCH
        calls[0] = YewAccount.Call(address(token), 0, abi.encodeCall(BenchToken.transfer, (BOB, 1 ether)));
        a = YewAccount.Auth(1, 1, block.timestamp + 600, 200_000);
        (sig, path) = keys.signBatch(acct, calls, a);
        data = abi.encodeCall(YewAccount.execute, (calls, a, sig, path));
        vm.prank(COURIER);
        g = gasleft();
        assertTrue(acct.execute(calls, a, sig, path));
        _report("YEW account, one token transfer", g - gasleft(), data);
        assertEq(token.balanceOf(BOB), 1 ether);
    }
}
