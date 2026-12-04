// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHederaTokenService} from "../../src/interfaces/IHederaTokenService.sol";
import {ISaucerSwapV1Router, ISaucerSwapV2Router} from "../../src/interfaces/ISaucerSwap.sol";

/// @title Stand-ins for the LOCAL rehearsal only (docs/rehearsal.md), deployed on `@hashgraph/hedera-local` (chain
/// 298), never on testnet: SaucerSwap's routers and quoter, Chainlink's and Supra's HBAR/USD feeds, and the ERC-8004
/// identity registry, with the ABIs our code calls. Unlike `test/mocks`, they move REAL HTS tokens through their
/// ERC-20 facade (HIP-218): the router pulls the input with `transferFrom` (the HIP-336 allowance the vault gave it)
/// and pays the output from its own balance, so the vault's allowance and association paths run as on Hedera.

/// @notice The fixed rate of every local venue: `amountOut = amountIn * RATE_NUM / RATE_DEN`, i.e. 1 SaucerSwap USDC
/// (1e6 units, 6 decimals) buys 4 WHBAR (4e8 units, 8 decimals): HBAR at 0.25 USD.
library RehearsalRate {
    uint256 internal constant RATE_NUM = 400;
    uint256 internal constant RATE_DEN = 1;

    function out(uint256 amountIn) internal pure returns (uint256) {
        return (amountIn * RATE_NUM) / RATE_DEN;
    }
}

/// @notice Shared by the routers: association with HTS (the router must hold the output token), the pull and the pay.
abstract contract HtsVenue {
    address internal constant HTS = address(0x167);
    /// @notice The token paid out (the local WHBAR stand-in).
    address public immutable payToken;
    /// @notice The address the paths name as the output: testnet's WHBAR long-zero address (`0.0.15058`, the constant
    /// `WHBAR_TOKEN_ID` of the sdk, so the fleet tools' Smart DCA+ routes run unchanged) or `payToken` itself.
    address public immutable pathTokenOut;
    uint256 public swaps;

    constructor(address payToken_, address pathTokenOut_) {
        payToken = payToken_;
        pathTokenOut = pathTokenOut_;
    }

    /// @notice Associates this router with a token through the HTS system contract (22 = SUCCESS, 194 = already).
    function associate(address token) external returns (int64 code) {
        (bool ok, bytes memory ret) = HTS.call(abi.encodeCall(IHederaTokenService.associateToken, (address(this), token)));
        require(ok && ret.length >= 32, "HtsVenue: association call failed");
        code = abi.decode(ret, (int64));
        require(code == 22 || code == 194, "HtsVenue: association refused");
    }

    function _checkOut(address tokenOut) internal view {
        require(tokenOut == pathTokenOut || tokenOut == payToken, "HtsVenue: unknown output token");
    }

    function _swap(address tokenIn, uint256 amountIn, uint256 minOut, address to) internal returns (uint256 amountOut) {
        amountOut = RehearsalRate.out(amountIn);
        require(amountOut >= minOut, "Too little received");
        require(IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn), "HtsVenue: pull failed");
        require(IERC20(payToken).transfer(to, amountOut), "HtsVenue: pay failed");
        swaps++;
    }
}

/// @notice SaucerSwap V2 SwapRouter stand-in: `exactInput` with the Uniswap V3 packed path (one hop), honoring
/// `amountOutMinimum` and the deadline.
contract RehearsalRouterV2 is HtsVenue, ISaucerSwapV2Router {
    constructor(address payToken_, address pathTokenOut_) HtsVenue(payToken_, pathTokenOut_) {}

    function exactInput(ExactInputParams calldata params) external payable returns (uint256) {
        require(params.deadline >= block.timestamp, "Transaction too old");
        bytes calldata p = params.path;
        require(p.length == 43, "RehearsalRouterV2: one hop only (token, fee, token)");
        address tokenIn = address(bytes20(p[0:20]));
        address tokenOut = address(bytes20(p[23:43]));
        _checkOut(tokenOut);
        return _swap(tokenIn, params.amountIn, params.amountOutMinimum, params.recipient);
    }
}

/// @notice SaucerSwap V1 router stand-in: `swapExactTokensForTokens` and `getAmountsOut` (two-token paths).
contract RehearsalRouterV1 is HtsVenue, ISaucerSwapV1Router {
    constructor(address payToken_, address pathTokenOut_) HtsVenue(payToken_, pathTokenOut_) {}

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts) {
        require(deadline >= block.timestamp, "EXPIRED");
        require(path.length == 2, "RehearsalRouterV1: two tokens only");
        _checkOut(path[1]);
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = _swap(path[0], amountIn, amountOutMin, to);
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts) {
        require(path.length == 2, "RehearsalRouterV1: two tokens only");
        _checkOut(path[1]);
        amounts = new uint256[](2);
        amounts[0] = amountIn;
        amounts[1] = RehearsalRate.out(amountIn);
    }
}

/// @notice SaucerSwap V2 QuoterV2 stand-in: the same fixed rate as the routers.
contract RehearsalQuoterV2 {
    function quoteExactInput(bytes calldata path, uint256 amountIn)
        external
        pure
        returns (uint256 amountOut, uint160[] memory sqrtPriceX96AfterList, uint32[] memory initializedTicksCrossedList, uint256 gasEstimate)
    {
        require(path.length == 43, "RehearsalQuoterV2: one hop only");
        amountOut = RehearsalRate.out(amountIn);
        sqrtPriceX96AfterList = new uint160[](1);
        initializedTicksCrossedList = new uint32[](1);
        gasEstimate = 100_000;
    }
}

/// @notice Chainlink AggregatorV3 stand-in for HBAR/USD (8 decimals). Round ids are Chainlink's
/// `phaseId << 64 | aggregatorRound` (phase 1). `pushRound` may write a past `updatedAt` (never a future one), so a
/// rehearsal can lay down days of history at once, as a real feed has: Smart DCA+ reads its 7-day average from it.
contract RehearsalChainlinkFeed {
    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    uint80 internal constant PHASE = uint80(1) << 64;
    uint80 public latestRound;
    mapping(uint80 roundId => Round) private _rounds;

    /// @param answer the first round, now; 0 for none (the rehearsal lays down past rounds first)
    constructor(int256 answer) {
        if (answer != 0) pushRound(answer, block.timestamp);
    }

    function setPrice(int256 answer) external {
        pushRound(answer, block.timestamp);
    }

    function pushRound(int256 answer, uint256 updatedAt) public {
        require(updatedAt <= block.timestamp, "RehearsalChainlinkFeed: future round");
        require(latestRound == 0 || updatedAt >= _rounds[latestRound].updatedAt, "RehearsalChainlinkFeed: rounds go forward");
        latestRound = latestRound == 0 ? PHASE | 1 : latestRound + 1;
        _rounds[latestRound] = Round(answer, updatedAt);
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = _rounds[latestRound];
        return (latestRound, r.answer, r.updatedAt, r.updatedAt, latestRound);
    }

    function getRoundData(uint80 roundId) external view returns (uint80, int256, uint256, uint256, uint80) {
        Round memory r = _rounds[roundId];
        require(r.updatedAt != 0, "No data present");
        return (roundId, r.answer, r.updatedAt, r.updatedAt, roundId);
    }
}

/// @notice Supra push oracle stand-in: `getSvalue(pair)` (round, decimals, time in ms, price).
contract RehearsalSupraFeed {
    uint256 public price;
    uint256 public updatedAtMs;

    constructor(uint256 price_) {
        setPrice(price_);
    }

    function setPrice(uint256 price_) public {
        price = price_;
        updatedAtMs = block.timestamp * 1000;
    }

    function getSvalue(uint256) external view returns (uint256 round, uint256 decimals, uint256 time, uint256 value) {
        return (1, 18, updatedAtMs, price);
    }
}

/// @notice ERC-8004 identity registry stand-in with the testnet deployment's surface: `register(agentURI)` (emits
/// `Registered` and the ERC-721 `Transfer`), `ownerOf`, `getMetadata(id, "agentWallet")` as 20 raw bytes, and NO
/// `getAgentWallet` (the deployed one has none, so the callers' fallback runs).
contract RehearsalErc8004Identity {
    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);

    uint256 public nextId = 1;
    mapping(uint256 agentId => address) private _owners;
    mapping(uint256 agentId => string) public tokenURI;

    function register(string calldata agentURI) external returns (uint256 agentId) {
        agentId = nextId++;
        _owners[agentId] = msg.sender;
        tokenURI[agentId] = agentURI;
        emit Transfer(address(0), msg.sender, agentId);
        emit Registered(agentId, agentURI, msg.sender);
    }

    function ownerOf(uint256 agentId) external view returns (address owner) {
        owner = _owners[agentId];
        require(owner != address(0), "ERC721NonexistentToken");
    }

    function getMetadata(uint256 agentId, string calldata metadataKey) external view returns (bytes memory) {
        if (keccak256(bytes(metadataKey)) == keccak256("agentWallet")) return abi.encodePacked(_owners[agentId]);
        return "";
    }
}
