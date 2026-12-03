// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title IHederaTokenService (only `associateToken`)
/// @notice Hedera's HTS system contract at `0x167`. It exists only on Hedera: never call it in local tests.
/// @dev Response codes: 22 = SUCCESS, 194 = TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT.
interface IHederaTokenService {
    function associateToken(address account, address token) external returns (int64 responseCode);
}
