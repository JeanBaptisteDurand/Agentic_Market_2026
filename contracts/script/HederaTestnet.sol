// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";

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

    /// @notice The local network of the rehearsal (`@hashgraph/hedera-local`, docs/rehearsal.md).
    uint256 internal constant LOCAL_CHAIN_ID = 298;

    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice Every deploy script calls it first: it never broadcasts anywhere but Hedera testnet (not mainnet 295),
    /// except the guarded local rehearsal: chain 298 AND `HEDERA_LOCAL_REHEARSAL=1` AND `HEDERA_JSON_RPC_URL` and
    /// `MIRROR_NODE_URL` on this machine (deploy.sh checks the same, and passes `--rpc-url "$HEDERA_JSON_RPC_URL"`).
    function requireTestnet() internal view {
        if (isLocalRehearsal()) return;
        require(block.chainid == CHAIN_ID, "not Hedera testnet (chain 296)");
    }

    /// @notice True only on chain 298 with `HEDERA_LOCAL_REHEARSAL=1` and both URLs of the environment on this machine;
    /// the setting alone never changes anything on 296. A script cannot see its own `--rpc-url`: run it with
    /// `--rpc-url "$HEDERA_JSON_RPC_URL"` (as deploy.sh and the rehearsal do), so the URL checked here is the one used.
    function isLocalRehearsal() internal view returns (bool) {
        if (block.chainid != LOCAL_CHAIN_ID || VM.envOr("HEDERA_LOCAL_REHEARSAL", uint256(0)) != 1) return false;
        require(
            isLocalUrl(VM.envOr("HEDERA_JSON_RPC_URL", string(""))) && isLocalUrl(VM.envOr("MIRROR_NODE_URL", string(""))),
            "local rehearsal: HEDERA_JSON_RPC_URL and MIRROR_NODE_URL must be on 127.0.0.1"
        );
        return true;
    }

    // `http://127.0.0.1`, `http://localhost` or `http://[::1]`, followed by `:` or `/`, with no at-sign anywhere
    // (userinfo: "http://127.0.0.1:1" then an at-sign then a remote host is remote); deploy.sh's `is_local_url` rule.
    function isLocalUrl(string memory url) internal pure returns (bool) {
        bytes memory b = bytes(url);
        for (uint256 i = 0; i < b.length; ++i) {
            if (b[i] == "@") return false;
        }
        return _startsWith(b, "http://127.0.0.1:") || _startsWith(b, "http://127.0.0.1/") || _startsWith(b, "http://localhost:")
            || _startsWith(b, "http://localhost/") || _startsWith(b, "http://[::1]:");
    }

    function _startsWith(bytes memory b, bytes memory prefix) private pure returns (bool) {
        if (b.length < prefix.length) return false;
        for (uint256 i = 0; i < prefix.length; ++i) {
            if (b[i] != prefix[i]) return false;
        }
        return true;
    }

    /// @notice The ERC-8004 identity and validation registries: testnet's, or on the local rehearsal the stand-ins
    /// named by `REHEARSAL_ERC8004_IDENTITY` and `REHEARSAL_ERC8004_VALIDATION` (required there).
    function erc8004Registries() internal view returns (address identity, address validation) {
        if (!isLocalRehearsal()) return (ERC8004_IDENTITY, ERC8004_VALIDATION);
        identity = VM.envAddress("REHEARSAL_ERC8004_IDENTITY");
        validation = VM.envAddress("REHEARSAL_ERC8004_VALIDATION");
    }
}
