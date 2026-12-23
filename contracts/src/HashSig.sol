// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @title HashSig: Winternitz one-time signatures under a Merkle root, keccak-256
/// @notice The signature scheme of a YEW account. It rests on one assumption only: that keccak-256 is hard to invert.
/// No elliptic curve and no lattice is involved, so a quantum computer gains nothing beyond Grover's square-root speed-up
/// on finding preimages, which leaves about 128 bits of security from 256-bit hashes.
///
/// One key set holds 2^10 = 1024 one-time keys. Each key is 67 hash chains of 15 steps (Winternitz, w = 16): 64 chains
/// carry the 256-bit message four bits at a time and 3 carry a checksum, so moving any chain forward to forge another
/// message forces some other chain backwards, which means inverting keccak-256. The 1024 public keys are the leaves of
/// a Merkle tree and the account stores only the root.
///
/// Every hash is tweaked with the account's public seed and the position of the value (key set, key, chain, step, or tree
/// level and index), as in WOTS+ and SPHINCS+: a hash value can only be reused at the one place it was made for.
///
///   chain step  keccak256(seed . (epoch<<96 | key<<64 | chain<<32 | step<<8 | 1) . x)
///   one key     keccak256(seed . (epoch<<96 | key<<64 | 2) . end_0 . ... . end_66)
///   tree node   keccak256(seed . (epoch<<96 | level<<64 | index<<32 | 3) . left . right)    level 1..10
///
/// The same functions, in JavaScript, are in client/hashsig.js. A key that signs two different messages can be forged,
/// so the account burns every key the first time a signature from it lands (see YewAccount).
library HashSig {
    uint256 internal constant CHAINS = 67;
    uint256 internal constant STEPS = 15;
    uint256 internal constant HEIGHT = 10;
    uint256 internal constant KEYS = 1024;

    /// @notice The Merkle root that `sig` implies for `digest`, signed by key `key` of key set `epoch`.
    /// @dev A wrong signature does not revert: it gives some other root, which the caller compares with the real one.
    function rootOf(bytes32 seed, uint256 epoch, uint256 key, bytes32 digest, bytes32[67] calldata sig, bytes32[10] calldata path)
        internal
        pure
        returns (bytes32 node)
    {
        require(key < KEYS && epoch < 2 ** 32, "hashsig: range");
        assembly ("memory-safe") {
            // buf    : [seed][tweak][x][y]                 chain steps (96 bytes) and tree nodes (128 bytes)
            // ends   : [seed][tweak][end_0 .. end_66]       the one-time public key (2208 bytes)
            let buf := mload(0x40)
            let ends := add(buf, 128)
            mstore(0x40, add(ends, 2208))
            mstore(buf, seed)
            mstore(ends, seed)
            let base := or(shl(96, epoch), shl(64, key))
            let sum := 0
            for { let c := 0 } lt(c, 67) { c := add(c, 1) } {
                let n
                switch lt(c, 64)
                case 1 {
                    // the message, most significant four bits first
                    n := and(shr(sub(252, shl(2, c)), digest), 0xf)
                    sum := add(sum, sub(15, n))
                }
                default {
                    // the checksum (at most 64 * 15 = 960), three digits, most significant first
                    n := and(shr(shl(2, sub(66, c)), sum), 0xf)
                }
                let x := calldataload(add(sig, shl(5, c)))
                let t := or(base, or(shl(32, c), 1))
                for { let s := n } lt(s, 15) { s := add(s, 1) } {
                    mstore(add(buf, 32), or(t, shl(8, s)))
                    mstore(add(buf, 64), x)
                    x := keccak256(buf, 96)
                }
                mstore(add(ends, add(64, shl(5, c))), x)
            }
            mstore(add(ends, 32), or(base, 2))
            node := keccak256(ends, 2208)

            let idx := key
            let top := shl(96, epoch)
            for { let level := 0 } lt(level, 10) { level := add(level, 1) } {
                let sibling := calldataload(add(path, shl(5, level)))
                let right := and(idx, 1)
                idx := shr(1, idx)
                mstore(add(buf, 32), or(top, or(shl(64, add(level, 1)), or(shl(32, idx), 3))))
                switch right
                case 0 {
                    mstore(add(buf, 64), node)
                    mstore(add(buf, 96), sibling)
                }
                default {
                    mstore(add(buf, 64), sibling)
                    mstore(add(buf, 96), node)
                }
                node := keccak256(buf, 128)
            }
        }
    }
}
