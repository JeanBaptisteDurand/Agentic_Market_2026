// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title TokenCalls
/// @notice Strict ERC-20 calls for Hedera tokens used through their ERC-20 facade (HIP-218).
/// @dev A call succeeds only if it does not revert AND returns `true` (32 bytes). An address without code
/// returns nothing, so it fails instead of silently doing nothing. When the token reverts, its revert data is
/// passed on (on Hedera, the precise status, such as AMOUNT_EXCEEDS_ALLOWANCE, is in the child record).
/// We never use `permit` or EIP-3009: Hedera USDC has neither, and their calls return empty data without
/// an error (spec S1).
library TokenCalls {
    function transferFromStrict(address token, address from, address to, uint256 amount) internal {
        _call(token, abi.encodeCall(IERC20.transferFrom, (from, to, amount)));
    }

    function approveStrict(address token, address spender, uint256 amount) internal {
        _call(token, abi.encodeCall(IERC20.approve, (spender, amount)));
    }

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok) {
            if (ret.length != 0) {
                assembly ("memory-safe") {
                    revert(add(ret, 32), mload(ret))
                }
            }
            revert("TokenCalls: token call reverted");
        }
        require(ret.length >= 32 && abi.decode(ret, (bool)), "TokenCalls: token call did not return true");
    }
}
