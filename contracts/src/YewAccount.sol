// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {HashSig} from "./HashSig.sol";

interface IYewAccountParams {
    function params() external view returns (bytes32 root, bytes32 seed);
}

/// @title YewAccount
/// @notice A smart account on Ink that moves only on a post-quantum signature checked on-chain: Winternitz one-time keys
/// under a Merkle root (see HashSig). It has no owner and no elliptic-curve key of any kind. Whoever sends the transaction
/// is a courier: a browser wallet or a relay that pays the gas and can do nothing else. The signature covers the chain,
/// this account, the key set, the key, the nonce, a deadline, the gas the batch gets, and every call in full.
///
/// Rules for the one-time keys:
///  - Keys go forward only. A batch signed with key k needs k >= next, and once a signature from key k lands every key
///    up to k is spent for good. So no key can ever authorise two batches, and the account is never at the mercy of a
///    signer that kept a count wrongly.
///  - A signature lands, and spends its key, only when its batch runs to the end or is skipped as stale or late. If any
///    call in the batch fails, or the courier sends too little gas for the batch to get all the gas its signer chose,
///    the whole transaction fails: key and nonce stay unspent and the same signature can go again. So a courier can delay
///    or drop a batch, but whatever it does around it (its gas, a contract it has locked, a callback it runs the batch
///    from) it can never make the batch fail and still burn the key.
///  - The last key of a set (1023) can only install the next set, and does it directly, with no batch call: it is not
///    bound to a nonce, a deadline or the batch gas, so any valid signature from it lands given gas for the transaction,
///    and an account can never be left without a key.
///  - What a failing call leaves behind is cut to a few hundred bytes before anyone copies it, so a target that fails
///    with a huge reason cannot make the courier pay for it.
contract YewAccount {
    struct Call {
        address to;
        uint256 value;
        bytes data;
    }

    /// @param key      the one-time key that signs, at least `next`
    /// @param nonce    must equal `nonce`; a smaller one marks a batch that was replaced, a larger one has to wait
    /// @param deadline unix time after which the batch is skipped
    /// @param gas      the gas the batch itself gets
    struct Auth {
        uint256 key;
        uint256 nonce;
        uint256 deadline;
        uint256 gas;
    }

    bytes32 public constant BATCH = keccak256("YEW account batch v1");
    uint256 public constant KEYS = 1024;
    uint256 public constant LAST_KEY = 1023;
    /// @dev Gas spent between the gas check and the moment the batch call starts, with a wide margin.
    uint256 internal constant CALL_RESERVE = 5000;
    /// @dev The most of a failed call's revert data that is kept (in run) and passed on (in execute).
    uint256 internal constant MAX_REASON = 256;
    uint256 internal constant MAX_BUBBLE = 512;

    /// @notice Public seed that tweaks every hash of this account's keys. Never changes.
    bytes32 public immutable seed;
    /// @notice Merkle root of the current key set.
    bytes32 public root;
    /// @notice How many key sets came before the current one.
    uint32 public epoch;
    /// @notice The lowest key of the current set that can still sign.
    uint32 public next;
    /// @notice The nonce the next batch must carry.
    uint64 public nonce;

    /// @notice A batch ran to the end. (A batch that fails leaves no event: its transaction fails.)
    event Executed(uint256 indexed epoch, uint256 indexed key, uint256 nonce);
    /// @notice A stale or late batch landed: its key is spent and nothing ran.
    event Skipped(uint256 indexed epoch, uint256 indexed key, uint256 nonce);
    event Rotated(uint256 indexed epoch, bytes32 root);

    error BadKeys();
    error NoSuchKey();
    error KeySpent();
    error NotYet();
    error BadSignature();
    error NotEnoughGas();
    error BatchOutOfGas();
    error LastKeyRotates();
    error OnlySelf();
    error Busy();
    error CallFailed(uint256 index, bytes reason);

    constructor() {
        (bytes32 root_, bytes32 seed_) = IYewAccountParams(msg.sender).params();
        if (root_ == bytes32(0) || seed_ == bytes32(0)) revert BadKeys();
        root = root_;
        seed = seed_;
        emit Rotated(0, root_);
    }

    receive() external payable {}

    /// @notice Everything about the account a wallet needs, in one call.
    function state() external view returns (bytes32 root_, uint32 epoch_, uint32 next_, uint64 nonce_, bytes32 seed_) {
        return (root, epoch, next, nonce, seed);
    }

    /// @notice Keys of the current set that can still sign, the reserved last one included.
    function keysLeft() external view returns (uint256) {
        return KEYS - next;
    }

    /// @notice keccak256 over (to, value, keccak256(data)) of every call, each as three 32-byte words.
    function callsHash(Call[] calldata calls) public pure returns (bytes32) {
        bytes memory packed = new bytes(calls.length * 96);
        for (uint256 i; i < calls.length; i++) {
            address to = calls[i].to;
            uint256 value = calls[i].value;
            bytes32 dataHash = keccak256(calls[i].data);
            assembly ("memory-safe") {
                let p := add(add(packed, 32), mul(i, 96))
                mstore(p, to)
                mstore(add(p, 32), value)
                mstore(add(p, 64), dataHash)
            }
        }
        return keccak256(packed);
    }

    /// @notice The 32 bytes a key signs for this batch.
    function digest(Call[] calldata calls, Auth calldata a) public view returns (bytes32) {
        return keccak256(abi.encode(BATCH, block.chainid, address(this), epoch, a.key, a.nonce, a.deadline, a.gas, callsHash(calls)));
    }

    /// @notice Run a signed batch. Anyone may send it and pay its gas; nothing about the sender matters.
    /// @param sig  the 67 chain values of the one-time signature
    /// @param path the key's Merkle path, leaf level first
    /// @return ran true if the batch ran to the end, false if it was stale or late and so skipped (its key is spent
    /// either way). A batch that fails does not return: the whole transaction fails with the failing call's reason.
    function execute(Call[] calldata calls, Auth calldata a, bytes32[67] calldata sig, bytes32[10] calldata path) external returns (bool ran) {
        _enter();
        uint256 k = a.key;
        uint256 e = epoch;
        if (k >= KEYS) revert NoSuchKey();
        if (k < next) revert KeySpent();
        bool last = k == LAST_KEY;
        bytes32 newRoot;
        if (last) newRoot = _onlyRotation(calls);
        else if (a.nonce > nonce) revert NotYet();
        if (HashSig.rootOf(seed, e, k, digest(calls, a), sig, path) != root) revert BadSignature();

        if (last) {
            // No batch call: nothing here can run out of a signed gas budget, so the last key always lands.
            _rotate(newRoot);
            emit Executed(e, k, nonce);
            ran = true;
        } else if (a.nonce < nonce || block.timestamp > a.deadline) {
            // forge-lint: disable-next-line(unsafe-typecast)
            next = uint32(k + 1); // k < 1023
            emit Skipped(e, k, a.nonce);
        } else {
            // forge-lint: disable-next-line(unsafe-typecast)
            next = uint32(k + 1); // spent if the batch runs to the end; a failure below undoes this too
            nonce = uint64(a.nonce + 1);
            bytes memory batch = abi.encodeCall(this.run, (calls));
            // The courier picks the transaction's gas limit; the signer picked a.gas for the batch. A call can pass on
            // at most 63/64 of the gas left (EIP-150), so check before the call that this covers a.gas with room for the
            // call itself. Then the batch always runs with exactly the gas its signer chose, and a courier who sends
            // too little only makes the whole transaction fail, so the same signature can go again.
            // (Checking afterwards is not enough: a batch can catch its own out-of-gas failure deep inside.)
            uint256 left = gasleft();
            if (left - left / 64 < a.gas + CALL_RESERVE) revert NotEnoughGas();
            uint256 g = a.gas;
            bool done;
            assembly ("memory-safe") {
                done := call(g, address(), 0, add(batch, 32), mload(batch), 0, 0)
            }
            if (!done) _fail();
            emit Executed(e, k, a.nonce);
            ran = true;
        }
        _exit();
    }

    /// @dev The batch. Only reachable through execute. If a call fails, the batch stops there and reverts with the
    /// call's index and at most MAX_REASON bytes of its reason.
    function run(Call[] calldata calls) external {
        if (msg.sender != address(this)) revert OnlySelf();
        for (uint256 i; i < calls.length; i++) {
            address to = calls[i].to; // reverts if the word has anything above the 20 address bytes
            uint256 value = calls[i].value;
            bytes calldata data = calls[i].data;
            bool ok;
            assembly ("memory-safe") {
                let p := mload(0x40)
                calldatacopy(p, data.offset, data.length)
                ok := call(gas(), to, value, p, data.length, 0, 0)
            }
            if (!ok) revert CallFailed(i, _reason());
        }
    }

    /// @notice Install the next key set. Only the account can call this, from a signed batch.
    function rotate(bytes32 newRoot) external {
        if (msg.sender != address(this)) revert OnlySelf();
        _rotate(newRoot);
    }

    /// @dev A new set needs a root of its own: the zero root has no keys, and the current root rotated onto itself would
    /// verify nothing (every hash of a set is tweaked with its epoch), leaving the account without a key.
    function _rotate(bytes32 newRoot) private {
        if (newRoot == bytes32(0) || newRoot == root) revert BadKeys();
        uint32 e = epoch + 1;
        root = newRoot;
        epoch = e;
        next = 0;
        emit Rotated(e, newRoot);
    }

    /// @dev The last key may only install the next set, and that is checked before the key is spent.
    function _onlyRotation(Call[] calldata calls) private view returns (bytes32 newRoot) {
        if (
            calls.length != 1 || calls[0].to != address(this) || calls[0].value != 0 || calls[0].data.length != 36
                || bytes4(calls[0].data[:4]) != this.rotate.selector
        ) revert LastKeyRotates();
        newRoot = bytes32(calls[0].data[4:36]);
        if (newRoot == bytes32(0) || newRoot == root) revert LastKeyRotates();
    }

    /// @dev The revert data of the call that just failed, cut to MAX_REASON bytes.
    function _reason() private pure returns (bytes memory r) {
        uint256 cap = MAX_REASON;
        assembly ("memory-safe") {
            let n := returndatasize()
            if gt(n, cap) { n := cap }
            r := mload(0x40)
            mstore(r, n)
            returndatacopy(add(r, 32), 0, n)
            mstore(0x40, add(add(r, 32), and(add(n, 31), not(31))))
        }
    }

    /// @dev Fail the whole transaction with the batch's own reason (at most MAX_BUBBLE bytes of it), so nothing is
    /// spent. A batch that fails with no reason at all ran out of the gas it was signed with.
    function _fail() private pure {
        uint256 n;
        assembly {
            n := returndatasize()
        }
        if (n == 0) revert BatchOutOfGas();
        uint256 cap = MAX_BUBBLE;
        assembly ("memory-safe") {
            if gt(n, cap) { n := cap }
            let p := mload(0x40)
            returndatacopy(p, 0, n)
            revert(p, n)
        }
    }

    function _enter() private {
        bool busy;
        assembly {
            busy := tload(0)
        }
        if (busy) revert Busy();
        assembly {
            tstore(0, 1)
        }
    }

    function _exit() private {
        assembly {
            tstore(0, 0)
        }
    }
}

/// @title YewAccountFactory
/// @notice Deploys accounts at an address fixed by their first key set and seed, so an account can receive ETH and
/// tokens before it exists. No owner and no fee. Opening an account that is already open changes nothing.
contract YewAccountFactory is IYewAccountParams {
    /// @notice keccak256 of the account's creation code, for working out addresses off-chain.
    bytes32 public immutable initCodeHash;

    event Created(address indexed account, bytes32 indexed root, bytes32 seed);

    constructor() {
        initCodeHash = keccak256(type(YewAccount).creationCode);
    }

    /// @dev Read by the account's constructor. Set only for the length of a create() call.
    function params() external view returns (bytes32 root, bytes32 seed) {
        assembly {
            root := tload(0)
            seed := tload(1)
        }
    }

    function addressOf(bytes32 root, bytes32 seed) public view returns (address) {
        bytes32 salt = keccak256(abi.encode(root, seed));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initCodeHash)))));
    }

    function create(bytes32 root, bytes32 seed) public returns (address account) {
        account = addressOf(root, seed);
        if (account.code.length != 0) return account;
        assembly {
            tstore(0, root)
            tstore(1, seed)
        }
        address made = address(new YewAccount{salt: keccak256(abi.encode(root, seed))}());
        assembly {
            tstore(0, 0)
            tstore(1, 0)
        }
        require(made == account, "factory: address");
        emit Created(account, root, seed);
    }

    /// @notice Open the account if it is not open yet, then run a signed batch: a first transaction in one go.
    function createAndExecute(
        bytes32 root,
        bytes32 seed,
        YewAccount.Call[] calldata calls,
        YewAccount.Auth calldata a,
        bytes32[67] calldata sig,
        bytes32[10] calldata path
    ) external returns (bool) {
        return YewAccount(payable(create(root, seed))).execute(calls, a, sig, path);
    }
}
