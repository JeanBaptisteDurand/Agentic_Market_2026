// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title SaucerSwap routers on Hedera testnet (only the swap functions the vault calls)
/// @notice V2: SwapRouter `0.0.1414040` = `0x0000000000000000000000000000000000159398`, `exactInput`
/// (selector `0xc04b8d59`, Uniswap V3 style, with a deadline). V1: RouterV3 `0.0.19264` =
/// `0x0000000000000000000000000000000000004b40`, `swapExactTokensForTokens` (Uniswap V2 style).
/// Both addresses and selectors were checked on 2026-12-03 on the mirror node (bytecode).
interface ISaucerSwapV2Router {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
}

interface ISaucerSwapV1Router {
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}
