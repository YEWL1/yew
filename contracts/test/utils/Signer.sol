// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {YewAccount} from "../../src/YewAccount.sol";

/// A HashSig signer written the slow, plain way, to test the contract's assembly against. Building all 1024 keys of a
/// set takes about a million hashes, so a test names the keys it will use and the other leaves are filler: the
/// verifier cannot tell the difference, because it only ever sees one leaf and its path.
contract Signer {
    bytes32 public immutable master;
    bytes32 public immutable seed;
    mapping(uint256 => mapping(uint256 => mapping(uint256 => bytes32))) public node; // epoch => level => index
    mapping(uint256 => bytes32) public rootOf;

    constructor(bytes32 master_) {
        master = master_;
        seed = keccak256(abi.encodePacked(master_, "seed"));
    }

    function sk(uint256 epoch, uint256 key, uint256 c) internal view returns (bytes32) {
        return keccak256(abi.encodePacked(master, uint32(epoch), uint32(key), uint8(c), "sk"));
    }

    function step(bytes32 x, uint256 epoch, uint256 key, uint256 c, uint256 s) internal view returns (bytes32) {
        return keccak256(abi.encode(seed, (epoch << 96) | (key << 64) | (c << 32) | (s << 8) | 1, x));
    }

    function chain(bytes32 x, uint256 from, uint256 to, uint256 epoch, uint256 key, uint256 c) internal view returns (bytes32) {
        for (uint256 s = from; s < to; s++) x = step(x, epoch, key, c, s);
        return x;
    }

    function digits(bytes32 d) public pure returns (uint256[67] memory n) {
        uint256 sum;
        for (uint256 c; c < 64; c++) {
            n[c] = (uint256(d) >> (252 - 4 * c)) & 15;
            sum += 15 - n[c];
        }
        n[64] = (sum >> 8) & 15;
        n[65] = (sum >> 4) & 15;
        n[66] = sum & 15;
    }

    function leaf(uint256 epoch, uint256 key) public view returns (bytes32) {
        bytes32[67] memory ends;
        for (uint256 c; c < 67; c++) ends[c] = chain(sk(epoch, key, c), 0, 15, epoch, key, c);
        return keccak256(abi.encodePacked(seed, (epoch << 96) | (key << 64) | 2, ends));
    }

    function hashNode(uint256 epoch, uint256 level, uint256 index, bytes32 l, bytes32 r) public view returns (bytes32) {
        return keccak256(abi.encode(seed, (epoch << 96) | (level << 64) | (index << 32) | 3, l, r));
    }

    /// Build key set `epoch` with real keys at `real`, filler everywhere else.
    function build(uint256 epoch, uint256[] memory real) public returns (bytes32) {
        for (uint256 i; i < 1024; i++) node[epoch][0][i] = keccak256(abi.encode("filler", seed, epoch, i));
        for (uint256 j; j < real.length; j++) node[epoch][0][real[j]] = leaf(epoch, real[j]);
        for (uint256 level = 1; level <= 10; level++) {
            uint256 width = 1024 >> level;
            for (uint256 i; i < width; i++) {
                node[epoch][level][i] = hashNode(epoch, level, i, node[epoch][level - 1][2 * i], node[epoch][level - 1][2 * i + 1]);
            }
        }
        rootOf[epoch] = node[epoch][10][0];
        return rootOf[epoch];
    }

    function sign(uint256 epoch, uint256 key, bytes32 d) public view returns (bytes32[67] memory sig, bytes32[10] memory path) {
        uint256[67] memory n = digits(d);
        for (uint256 c; c < 67; c++) sig[c] = chain(sk(epoch, key, c), 0, n[c], epoch, key, c);
        uint256 idx = key;
        for (uint256 level; level < 10; level++) {
            path[level] = node[epoch][level][idx ^ 1];
            idx >>= 1;
        }
    }

    /// Sign whatever `acct` asks key `a.key` to sign for these calls.
    function signBatch(YewAccount acct, YewAccount.Call[] memory calls, YewAccount.Auth memory a)
        external
        view
        returns (bytes32[67] memory sig, bytes32[10] memory path)
    {
        return sign(acct.epoch(), a.key, acct.digest(calls, a));
    }
}
