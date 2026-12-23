// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TalonAccount, IFalconVerifier} from "./TalonAccount.sol";

/// @title Talon factory and registry
/// @notice Deploys accounts as minimal proxies at an address fixed by their two keys, and lets an
/// existing address name the Talon account that succeeds it.
contract TalonFactory {
    address public immutable implementation;
    IFalconVerifier public immutable falcon;

    mapping(address => bool) public isAccount;
    /// @notice The Talon account an address has bound itself to (zero if none).
    mapping(address => address) public successor;
    /// @notice The account created with a given first vault commitment, so a wallet can be found again from its vault phrase alone.
    mapping(bytes32 => address) public byVaultCommit;
    address[] public accounts;

    event AccountCreated(address indexed account, bytes32 indexed spendKeyHash, bytes32 vaultCommit, uint256 dailyLimit);
    event Bound(address indexed from, address indexed account);

    error NotAnAccount();

    constructor(IFalconVerifier falcon_) {
        falcon = falcon_;
        implementation = address(new TalonAccount(falcon_));
    }

    function _salt(bytes32 spendKeyHash, bytes32 vaultCommit, uint256 dailyLimit, bytes32 userSalt) private pure returns (bytes32) {
        return keccak256(abi.encode(spendKeyHash, vaultCommit, dailyLimit, userSalt));
    }

    function _initCode() private view returns (bytes memory) {
        // EIP-1167 minimal proxy
        return abi.encodePacked(hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", implementation, hex"5af43d82803e903d91602b57fd5bf3");
    }

    /// @notice The address an account with these keys will have, before or after it is deployed.
    function predict(bytes32 spendKeyHash, bytes32 vaultCommit, uint256 dailyLimit, bytes32 userSalt) public view returns (address) {
        bytes32 h = keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(spendKeyHash, vaultCommit, dailyLimit, userSalt), keccak256(_initCode())));
        return address(uint160(uint256(h)));
    }

    /// @notice Deploy the account. Callable by anyone: the keys in the arguments are the only owners.
    function createAccount(bytes32 spendKeyHash, bytes32 vaultCommit, uint256 dailyLimit, bytes32 userSalt) external returns (address account) {
        account = predict(spendKeyHash, vaultCommit, dailyLimit, userSalt);
        if (account.code.length != 0) return account;
        bytes memory code = _initCode();
        bytes32 salt = _salt(spendKeyHash, vaultCommit, dailyLimit, userSalt);
        address deployed;
        assembly ("memory-safe") {
            deployed := create2(0, add(code, 32), mload(code), salt)
        }
        require(deployed == account, "create2");
        TalonAccount(payable(account)).initialize(spendKeyHash, vaultCommit, dailyLimit);
        isAccount[account] = true;
        if (byVaultCommit[vaultCommit] == address(0)) byVaultCommit[vaultCommit] = account;
        accounts.push(account);
        emit AccountCreated(account, spendKeyHash, vaultCommit, dailyLimit);
    }

    /// @notice Name the Talon account that succeeds the calling address. Can be changed by calling again.
    function bind(address account) external {
        if (!isAccount[account]) revert NotAnAccount();
        successor[msg.sender] = account;
        emit Bound(msg.sender, account);
    }

    function accountCount() external view returns (uint256) {
        return accounts.length;
    }
}
