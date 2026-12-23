// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Winternitz one-time signatures over keccak256 (w = 16)
/// @notice A hash-based signature: its security rests only on the hash function, no lattice or
/// elliptic-curve assumption. 64 message digits + 3 checksum digits = 67 hash chains of length 15.
/// Every chain step is domain-separated by (seed, chain index, step), as in WOTS+ with tweakable hashing.
/// A key signs exactly one message: the account burns it on first use and commits to the next one.
library Winternitz {
    uint256 internal constant CHAINS = 67;
    uint256 internal constant SIG_BYTES = 67 * 32;

    /// @notice Recomputes the public-key commitment that `sig` implies for `digest`.
    /// @param digest  the 32-byte message
    /// @param seed    the public seed of this one-time key
    /// @param sig     67 chain values, 32 bytes each
    /// @return commitment keccak256(seed || pk_0 || ... || pk_66); compare with the stored one
    function recover(bytes32 digest, bytes32 seed, bytes calldata sig) internal pure returns (bytes32 commitment) {
        require(sig.length == SIG_BYTES, "wots: length");
        assembly ("memory-safe") {
            let buf := mload(0x40) // [seed][pk_0 .. pk_66]
            let scratch := add(buf, 2176) // 68 words, then 4 words: seed, chain, step, value
            mstore(0x40, add(scratch, 128))
            mstore(buf, seed)
            mstore(scratch, seed)

            let sum := 0
            for { let i := 0 } lt(i, 67) { i := add(i, 1) } {
                let d
                switch lt(i, 64)
                case 1 {
                    d := and(shr(sub(252, shl(2, i)), digest), 0xf)
                    sum := add(sum, sub(15, d))
                }
                default {
                    // checksum, 3 base-16 digits, most significant first (max 64 * 15 = 960)
                    d := and(shr(shl(2, sub(66, i)), sum), 0xf)
                }
                let x := calldataload(add(sig.offset, shl(5, i)))
                mstore(add(scratch, 32), i)
                for { let j := d } lt(j, 15) { j := add(j, 1) } {
                    mstore(add(scratch, 64), j)
                    mstore(add(scratch, 96), x)
                    x := keccak256(scratch, 128)
                }
                mstore(add(add(buf, 32), shl(5, i)), x)
            }
            commitment := keccak256(buf, 2176)
        }
    }
}
