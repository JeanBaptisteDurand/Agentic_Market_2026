// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Hedera testnet addresses used by the deploy scripts (same values as the `external` block of
/// `deployments/hedera-testnet.json`). Long-zero EVM address of `0.0.n` = n in hex, left-padded to 40 digits.
library HederaTestnet {
    uint256 internal constant CHAIN_ID = 296;

    /// Circle USDC, HTS 0.0.429274, 6 decimals: all payments.
    address internal constant USDC = 0x0000000000000000000000000000000000068cDa;
    /// SaucerSwap test USDC, HTS 0.0.5449, 6 decimals: only the night agent's swaps.
    address internal constant SAUCER_USDC = 0x0000000000000000000000000000000000001549;
    /// Wrapped HBAR, HTS 0.0.15058, 8 decimals: what the night agent buys (output of its swap routes).
    address internal constant WHBAR = 0x0000000000000000000000000000000000003aD2;
    /// SaucerSwap V2 SwapRouter 0.0.1414040 and V1 RouterV3 0.0.19264.
    address internal constant SAUCERSWAP_ROUTER_V2 = 0x0000000000000000000000000000000000159398;
    address internal constant SAUCERSWAP_ROUTER_V1 = 0x0000000000000000000000000000000000004b40;
    /// ERC-8004 registries (upgradeable proxies, already deployed).
    address internal constant ERC8004_IDENTITY = 0x8004A818BFB912233c491871b3d84c89A494BD9e;
    address internal constant ERC8004_VALIDATION = 0x8004Cb1BF31DAf7788923b405b754f57acEB4272;

    /// @notice Every deploy script calls it first: it never broadcasts anywhere but Hedera testnet (not mainnet 295).
    function requireTestnet() internal view {
        require(block.chainid == CHAIN_ID, "not Hedera testnet (chain 296)");
    }
}
