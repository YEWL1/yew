// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Winternitz} from "./Winternitz.sol";

interface IFalconVerifier {
    function verify(bytes calldata pkNtt, bytes32 digest, bytes calldata nonce, bytes calldata s2) external view returns (bool);
}

/// @title Talon account
/// @notice A smart wallet with two post-quantum keys and no elliptic-curve owner.
///  - The spending key is a Falcon-512 key. It signs everyday transactions, inside limits.
///  - The vault key is a chain of Winternitz one-time keys. It signs everything else: transfers
///    above the limits, changes to the limits, and replacing the spending key.
/// Anyone may submit a signed action and pay its gas; the submitter has no authority over the account.
contract TalonAccount {
    struct TokenLimit {
        uint256 daily;
        uint256 spent;
        uint64 day;
    }

    bytes32 private constant SPEND_TAG = keccak256("Talon.spend.v1");
    bytes32 private constant VAULT_TAG = keccak256("Talon.vault.v1");
    bytes4 private constant ERC20_TRANSFER = 0xa9059cbb;

    IFalconVerifier public immutable falcon;

    bool private _initialized;
    /// @notice keccak256 of the spending public key in NTT form.
    bytes32 public spendKeyHash;
    /// @notice Commitment to the vault's current one-time public key.
    bytes32 public vaultCommit;
    /// @notice How many vault keys have been burned.
    uint64 public vaultIndex;
    /// @notice Next spending nonce.
    uint64 public nonce;
    /// @notice Native coin the spending key may move per UTC day, in wei.
    uint256 public dailyLimit;
    uint256 public spentToday;
    uint64 public spentDay;
    mapping(address => TokenLimit) public tokenLimits;
    /// @notice Contracts the spending key may call with any calldata. Set by the vault only.
    mapping(address => bool) public allowedTarget;

    event Initialized(bytes32 spendKeyHash, bytes32 vaultCommit, uint256 dailyLimit);
    event Spent(uint64 indexed nonce, address indexed to, uint256 value, bytes data);
    event VaultUsed(uint64 indexed index, address indexed to, uint256 value, bytes data, bool success, bytes32 nextCommit);
    event SpendKeyChanged(bytes32 spendKeyHash);
    event DailyLimitChanged(uint256 dailyLimit);
    event TokenLimitChanged(address indexed token, uint256 daily);
    event AllowedTargetChanged(address indexed target, bool allowed);
    event Received(address indexed from, uint256 value);

    error AlreadyInitialized();
    error BadSpendKey();
    error BadSignature();
    error NeedsVault();
    error OverLimit();
    error OnlySelf();
    error CallFailed(bytes reason);

    constructor(IFalconVerifier falcon_) {
        falcon = falcon_;
        _initialized = true; // the implementation itself is never an account
    }

    function initialize(bytes32 spendKeyHash_, bytes32 vaultCommit_, uint256 dailyLimit_) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        spendKeyHash = spendKeyHash_;
        vaultCommit = vaultCommit_;
        dailyLimit = dailyLimit_;
        emit Initialized(spendKeyHash_, vaultCommit_, dailyLimit_);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    // ------------------------------------------------------------------ spending key (Falcon-512)

    /// @notice The message the spending key signs for the next action.
    function spendDigest(address to, uint256 value, bytes calldata data) public view returns (bytes32) {
        return keccak256(abi.encode(SPEND_TAG, block.chainid, address(this), nonce, to, value, keccak256(data)));
    }

    /// @notice Execute one action signed by the spending key. Reverts unless the action is inside the limits.
    function spend(address to, uint256 value, bytes calldata data, bytes calldata pkNtt, bytes calldata salt, bytes calldata s2) external {
        if (keccak256(pkNtt) != spendKeyHash) revert BadSpendKey();
        bytes32 digest = spendDigest(to, value, data);
        if (!falcon.verify(pkNtt, digest, salt, s2)) revert BadSignature();

        if (to == address(this)) revert NeedsVault();
        if (data.length == 0 || allowedTarget[to]) {
            _countNative(value);
        } else if (value == 0 && data.length == 68 && bytes4(data[:4]) == ERC20_TRANSFER && tokenLimits[to].daily != 0) {
            _countToken(to, uint256(bytes32(data[36:68])));
        } else {
            revert NeedsVault();
        }

        emit Spent(nonce, to, value, data);
        unchecked {
            nonce++;
        }
        (bool ok, bytes memory ret) = to.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
    }

    function _countNative(uint256 value) private {
        if (value == 0) return;
        uint64 today = uint64(block.timestamp / 1 days);
        if (spentDay != today) {
            spentDay = today;
            spentToday = 0;
        }
        if (spentToday + value > dailyLimit) revert OverLimit();
        spentToday += value;
    }

    function _countToken(address token, uint256 amount) private {
        TokenLimit storage l = tokenLimits[token];
        uint64 today = uint64(block.timestamp / 1 days);
        if (l.day != today) {
            l.day = today;
            l.spent = 0;
        }
        if (l.spent + amount > l.daily) revert OverLimit();
        l.spent += amount;
    }

    /// @notice Native coin the spending key can still move today.
    function remainingToday() external view returns (uint256) {
        uint256 spent = spentDay == uint64(block.timestamp / 1 days) ? spentToday : 0;
        return dailyLimit > spent ? dailyLimit - spent : 0;
    }

    /// @notice Tokens of `token` the spending key can still move today.
    function tokenRemainingToday(address token) external view returns (uint256) {
        TokenLimit storage l = tokenLimits[token];
        uint256 spent = l.day == uint64(block.timestamp / 1 days) ? l.spent : 0;
        return l.daily > spent ? l.daily - spent : 0;
    }

    // ------------------------------------------------------------------ vault key (Winternitz one-time)

    /// @notice The message the current vault key signs. It names the key that replaces it.
    function vaultDigest(address to, uint256 value, bytes calldata data, bytes32 nextCommit) public view returns (bytes32) {
        return keccak256(abi.encode(VAULT_TAG, block.chainid, address(this), vaultIndex, to, value, keccak256(data), nextCommit));
    }

    /// @notice Execute one action signed by the vault's current one-time key, with no limit.
    /// The key is burned whether or not the inner call succeeds, so a key never signs twice.
    function vault(address to, uint256 value, bytes calldata data, bytes32 nextCommit, bytes32 seed, bytes calldata sig) external {
        bytes32 digest = vaultDigest(to, value, data, nextCommit);
        if (Winternitz.recover(digest, seed, sig) != vaultCommit) revert BadSignature();
        uint64 index = vaultIndex;
        vaultCommit = nextCommit;
        unchecked {
            vaultIndex = index + 1;
        }
        (bool ok,) = to.call{value: value}(data);
        emit VaultUsed(index, to, value, data, ok, nextCommit);
    }

    // ------------------------------------------------------------------ settings, reachable only through vault()

    modifier onlySelf() {
        if (msg.sender != address(this)) revert OnlySelf();
        _;
    }

    function setSpendKey(bytes32 spendKeyHash_) external onlySelf {
        spendKeyHash = spendKeyHash_;
        emit SpendKeyChanged(spendKeyHash_);
    }

    function setDailyLimit(uint256 dailyLimit_) external onlySelf {
        dailyLimit = dailyLimit_;
        emit DailyLimitChanged(dailyLimit_);
    }

    function setTokenLimit(address token, uint256 daily) external onlySelf {
        tokenLimits[token].daily = daily;
        emit TokenLimitChanged(token, daily);
    }

    function setAllowedTarget(address target, bool allowed) external onlySelf {
        allowedTarget[target] = allowed;
        emit AllowedTargetChanged(target, allowed);
    }

    // ------------------------------------------------------------------ token receivers

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return 0x150b7a02;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return 0xf23a6e61;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata) external pure returns (bytes4) {
        return 0xbc197c81;
    }
}
