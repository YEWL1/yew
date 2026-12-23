// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Keccak1600} from "./Keccak1600.sol";
import {NttTables} from "./NttTables.sol";

/// @title Falcon-512 signature verification
/// @notice Verifies round-3 Falcon-512 signatures (the scheme NIST selected, to be standardised as FN-DSA)
/// over a 32-byte message: c = HashToPoint(nonce || digest) with SHAKE-256, s1 = c - s2*h in
/// Z_q[x]/(x^512 + 1), accept if ||(s1, s2)||^2 <= 34034726.
///
/// Two encodings are prepared off-chain to save gas, neither changes what is being verified:
///  - the public key h is passed in the NTT domain (512 big-endian uint16), and
///  - s2 is passed decompressed (512 big-endian int16) instead of Falcon's Golomb-Rice form.
contract FalconVerifier {
    uint256 internal constant Q = 12289;
    uint256 internal constant N_INV = 12265; // 512^-1 mod q
    uint256 internal constant BETA2 = 34034726;

    /// @param pkNtt  NTT(h), 1024 bytes
    /// @param digest the 32-byte message
    /// @param nonce  Falcon's 40-byte salt r
    /// @param s2     the signature polynomial, 1024 bytes
    function verify(bytes calldata pkNtt, bytes32 digest, bytes calldata nonce, bytes calldata s2) external pure returns (bool) {
        if (pkNtt.length != 1024 || nonce.length != 40 || s2.length != 1024) return false;
        uint256 c = _hashToPoint(digest, nonce);
        return _check(pkNtt, s2, c);
    }

    /// @dev SHAKE-256(nonce || digest) squeezed into 512 coefficients mod q. Returns a pointer to 512 words.
    function _hashToPoint(bytes32 digest, bytes calldata nonce) private pure returns (uint256 c) {
        uint256 st;
        assembly ("memory-safe") {
            st := mload(0x40)
            c := add(st, 1760) // 55 words: 25 state + 30 scratch
            mstore(0x40, add(c, 16384)) // 512 words
            calldatacopy(st, calldatasize(), 800) // zero the state

            function bswap64(x) -> r {
                r := or(shl(8, and(x, 0x00ff00ff00ff00ff)), shr(8, and(x, 0xff00ff00ff00ff00)))
                r := or(shl(16, and(r, 0x0000ffff0000ffff)), shr(16, and(r, 0xffff0000ffff0000)))
                r := or(shl(32, and(r, 0x00000000ffffffff)), shr(32, r))
            }
            let M := 0xffffffffffffffff
            // bytes 0..39: nonce, bytes 40..71: digest, byte 72: 0x1f, byte 135: 0x80 (rate 136)
            let w := calldataload(nonce.offset)
            mstore(st, bswap64(shr(192, w)))
            mstore(add(st, 32), bswap64(and(shr(128, w), M)))
            mstore(add(st, 64), bswap64(and(shr(64, w), M)))
            mstore(add(st, 96), bswap64(and(w, M)))
            mstore(add(st, 128), bswap64(shr(192, calldataload(add(nonce.offset, 32)))))
            mstore(add(st, 160), bswap64(shr(192, digest)))
            mstore(add(st, 192), bswap64(and(shr(128, digest), M)))
            mstore(add(st, 224), bswap64(and(shr(64, digest), M)))
            mstore(add(st, 256), bswap64(and(digest, M)))
            mstore(add(st, 288), 0x1f)
            mstore(add(st, 512), shl(63, 1))
        }
        uint256 i = 0;
        while (i < 512) {
            Keccak1600.permute(st);
            assembly ("memory-safe") {
                // 17 lanes of rate, four 16-bit big-endian draws per lane, keep draws below 5q
                for { let l := 0 } lt(l, 17) { l := add(l, 1) } {
                    let lane := mload(add(st, shl(5, l)))
                    for { let j := 0 } lt(j, 4) { j := add(j, 1) } {
                        let lo := and(shr(shl(4, j), lane), 0xffff)
                        let v := or(shl(8, and(lo, 0xff)), shr(8, lo))
                        if and(lt(v, 61445), lt(i, 512)) {
                            mstore(add(c, shl(5, i)), mod(v, 12289))
                            i := add(i, 1)
                        }
                    }
                }
            }
        }
    }

    function _check(bytes calldata pkNtt, bytes calldata s2, uint256 c) private pure returns (bool ok) {
        bytes memory fwd = NttTables.PSI_REV;
        bytes memory inv = NttTables.PSI_INV_REV;
        assembly ("memory-safe") {
            let a := mload(0x40)
            mstore(0x40, add(a, 16384))
            let norm := 0

            // load s2: signed 16-bit coefficients, reduce into [0, q), accumulate the norm
            for { let i := 0 } lt(i, 512) { i := add(i, 1) } {
                let v := shr(240, calldataload(add(s2.offset, shl(1, i))))
                switch lt(v, 0x8000)
                case 1 {
                    norm := add(norm, mul(v, v))
                    mstore(add(a, shl(5, i)), mod(v, 12289))
                }
                default {
                    let n := sub(0x10000, v)
                    norm := add(norm, mul(n, n))
                    mstore(add(a, shl(5, i)), mod(sub(36867, n), 12289)) // 3q - n, n <= 32768
                }
            }

            // forward NTT (Cooley-Tukey, lazy additions)
            {
                let t := 512
                for { let m := 1 } lt(m, 512) { m := shl(1, m) } {
                    t := shr(1, t)
                    let tb := shl(5, t)
                    for { let i := 0 } lt(i, m) { i := add(i, 1) } {
                        let s := shr(240, mload(add(add(fwd, 32), shl(1, add(m, i)))))
                        let p := add(a, shl(5, mul(shl(1, i), t)))
                        let end := add(p, tb)
                        for {} lt(p, end) { p := add(p, 32) } {
                            let u := mload(p)
                            let v := mulmod(mload(add(p, tb)), s, 12289)
                            mstore(p, add(u, v))
                            mstore(add(p, tb), add(u, sub(12289, v)))
                        }
                    }
                }
            }

            // pointwise product with NTT(h)
            for { let i := 0 } lt(i, 512) { i := add(i, 1) } {
                let p := add(a, shl(5, i))
                mstore(p, mulmod(mload(p), shr(240, calldataload(add(pkNtt.offset, shl(1, i)))), 12289))
            }

            // inverse NTT (Gentleman-Sande, lazy additions)
            {
                let t := 1
                for { let m := 512 } gt(m, 1) { m := shr(1, m) } {
                    let h := shr(1, m)
                    let tb := shl(5, t)
                    let p := a
                    for { let i := 0 } lt(i, h) { i := add(i, 1) } {
                        let s := shr(240, mload(add(add(inv, 32), shl(1, add(h, i)))))
                        let end := add(p, tb)
                        for {} lt(p, end) { p := add(p, 32) } {
                            let u := mload(p)
                            let v := mload(add(p, tb))
                            mstore(p, add(u, v))
                            // v < 2^10 * q at every layer, so 2^11 * q - v stays positive
                            mstore(add(p, tb), mulmod(add(u, sub(25167872, v)), s, 12289))
                        }
                        p := add(p, tb)
                    }
                    t := shl(1, t)
                }
            }

            // s1 = c - s2*h mod q, centred, added to the norm
            for { let i := 0 } lt(i, 512) { i := add(i, 1) } {
                let off := shl(5, i)
                let r := mulmod(mload(add(a, off)), 12265, 12289)
                let s1 := mod(add(mload(add(c, off)), sub(12289, r)), 12289)
                if gt(s1, 6144) { s1 := sub(12289, s1) }
                norm := add(norm, mul(s1, s1))
            }
            ok := iszero(gt(norm, 34034726))
        }
    }
}
