// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISaucerSwapV1Router, ISaucerSwapV2Router} from "../../src/interfaces/ISaucerSwap.sol";
import {MockHtsToken} from "./MockHtsToken.sol";

/// @notice Common behaviour of the router mocks: pulls the input from the caller with `transferFrom` (the
/// allowance the vault gave), records that allowance, and mints `amountIn * rate / 1e6` of the output token to
/// the recipient. `takeLess` makes it pull one unit less than asked (a broken router).
abstract contract MockRouterBase {
    uint256 public rate = 2_400_000; // 2.4 output units per input unit, like the test pool on 1/12
    bool public takeLess;
    uint256 public lastAllowanceSeen;
    address public lastRecipient;
    uint256 public calls;

    function setTakeLess(bool value) external {
        takeLess = value;
    }

    function _execute(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to)
        internal
        returns (uint256 amountOut)
    {
        lastAllowanceSeen = IERC20(tokenIn).allowance(msg.sender, address(this));
        lastRecipient = to;
        calls++;
        uint256 pulled = takeLess ? amountIn - 1 : amountIn;
        require(IERC20(tokenIn).transferFrom(msg.sender, address(this), pulled), "pull failed");
        amountOut = (amountIn * rate) / 1e6;
        require(amountOut >= minOut, "Too little received");
        MockHtsToken(tokenOut).mint(to, amountOut);
    }
}

/// @notice SaucerSwap V2 SwapRouter mock (`exactInput`, Uniswap V3 packed path).
contract MockSaucerSwapV2Router is MockRouterBase, ISaucerSwapV2Router {
    function exactInput(ExactInputParams calldata params) external payable returns (uint256) {
        require(params.deadline >= block.timestamp, "Transaction too old");
        bytes calldata p = params.path;
        address tokenIn = address(bytes20(p[0:20]));
        address tokenOut = address(bytes20(p[p.length - 20:p.length]));
        return _execute(tokenIn, tokenOut, params.amountIn, params.amountOutMinimum, params.recipient);
    }
}

/// @notice SaucerSwap V1 router mock (`swapExactTokensForTokens`, Uniswap V2 style).
contract MockSaucerSwapV1Router is MockRouterBase, ISaucerSwapV1Router {
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts) {
        require(deadline >= block.timestamp, "EXPIRED");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        amounts[path.length - 1] = _execute(path[0], path[path.length - 1], amountIn, amountOutMin, to);
    }
}
