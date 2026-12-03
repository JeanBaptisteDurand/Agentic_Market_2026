// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IEnclaveRegistry} from "./interfaces/IEnclaveRegistry.sol";
import {IHederaTokenService} from "./interfaces/IHederaTokenService.sol";
import {ISaucerSwapV1Router, ISaucerSwapV2Router} from "./interfaces/ISaucerSwap.sol";
import {Eip712} from "./libraries/Eip712.sol";
import {Roles} from "./libraries/Roles.sol";
import {TokenCalls} from "./libraries/TokenCalls.sol";

/// @title AgentVault
/// @notice The spending rules of one online agent, WITHOUT custody (spec S1 § 4, generic version of § 4.1).
///
/// The money stays on the owner's account. The vault only pulls, with `transferFrom`, inside the HIP-336
/// allowances the owner gave it (one per token): `pay` and `topUp` go straight from the owner to the
/// recipient; `swap` pulls the input into the vault, gives the router an allowance of exactly that amount,
/// and the router sends the output to the owner, in the same transaction. Nothing stays in the vault.
///
/// Rules, per token: a cap per rolling 24 h and a maximum per operation. Plus a `topUp` sub-cap per 24 h,
/// allowed pay recipients, the two SaucerSwap routers (never pay recipients), the exact swap routes the owner
/// allows (venue + path, so every pool and the output token are the owner's choice, each with an optional
/// minimum rate), an end date, pause and kill. A `guardian` can only pause (I17). The agent key is accepted
/// only with a birth certificate signed by an admitted `fleet-host` key that cites this vault (I6), and acts
/// only while that host is not revoked and its image and system image are still allowed. A refusal reverts:
/// its reason is in the reverted transaction (there is no `lastRefusal` storage, spec S1 § 4.1, way (a)).
///
/// (P2, I18) Above a token's soft limit, a spend runs only with the owner's approval: the agent calls
/// `requestLarge` (or `requestLargeSwap`, which also binds the route and the minimum output), the owner calls
/// `approve(id)` within an hour, and the same agent has 30 minutes to make exactly that spend. One pending
/// request per action: a new one replaces the previous one.
///
/// The owner can always pause, kill, and, outside the vault, set the allowances to 0: then every
/// `transferFrom` of the vault fails at the network level (I8). There is no deposit and no withdrawal.
/// This is not a yield vault and not ERC-4626.
contract AgentVault {
    using TokenCalls for address;

    enum Venue {
        V2,
        V1
    }

    /// @notice The three spends, for large-spend requests (I18).
    enum Action {
        Pay,
        TopUp,
        Swap
    }

    /// @notice Per-token limits, in the token's smallest unit (6 decimals for both USDC).
    /// @param softLimit (P2, I18) above it, a spend needs the owner's approval; 0 = no approval needed.
    /// To be useful it must be below `maxPerOp`.
    struct TokenLimit {
        address token;
        uint120 dailyCap;
        uint120 maxPerOp;
        uint120 softLimit;
    }

    /// @notice The rules given at creation (ARCHITECTURE § 5.4, generic version).
    /// @param tokens the tokens the agent may spend, each with its limits (max 8)
    /// @param topUpToken the token of `topUp` (Circle USDC); it must be in `tokens`
    /// @param topUpDailyCap sub-cap of `topUp` per 24 h (for example 400 000 = 0.40 USDC)
    /// @param recipients allowed `pay` recipients, for example the AI gateway (max 16); never a router
    /// @param routerV2 SaucerSwap SwapRouter V2 (`exactInput`); zero = no V2 swaps
    /// @param routerV1 SaucerSwap RouterV3 of V1 (`swapExactTokensForTokens`); zero = no V1 swaps
    /// @param endsAt end date (unix seconds): nothing runs at or after it
    /// @param guardian the only other key that can pause (zero = none)
    /// @param rulesHash hash of the rules JSON published in the first `set-rules` message of `orders-<agent>`
    /// @param swapRoutes the only swaps the agent may make: exact venue and path (max 8)
    struct Config {
        TokenLimit[] tokens;
        address topUpToken;
        uint120 topUpDailyCap;
        address[] recipients;
        address routerV2;
        address routerV1;
        uint64 endsAt;
        address guardian;
        bytes32 rulesHash;
        SwapRoute[] swapRoutes;
    }

    /// @notice A swap the owner allows. The path is exact: it fixes every pool (V2: token, fee, token, …; V1: the
    /// pair of each two tokens), hence the output token. The agent cannot route through a pool it created.
    /// @param minRate the least output per unit of input, as an 18-decimal fixed-point number, in the tokens'
    /// smallest units (amountOutMin must be ≥ amountIn × minRate / 1e18); 0 = only a non-zero minimum
    struct SwapRoute {
        Venue venue;
        bytes path;
        uint256 minRate;
    }

    /// @notice The birth certificate of an agent (ARCHITECTURE § 5.3), signed (EIP-712) by the admitted key of
    /// the fleet host the agent key was born in.
    struct BirthCertificate {
        address agent;
        address owner;
        bytes32 templateHash;
        bytes32 rulesHash;
        address vault;
        uint64 bornAt;
    }

    struct Limit {
        bool listed;
        uint120 dailyCap;
        uint120 maxPerOp;
    }

    /// @dev An allowed route is in `_routeKeys` at `slot - 1`; a removed one is not (slot 0).
    struct RouteRule {
        bool allowed;
        uint8 slot;
        Venue venue;
        uint256 minRate;
        bytes path;
    }

    /// @notice A large spend the agent asked for (I18).
    struct LargeRequest {
        Action action;
        address token;
        address to;
        uint256 amount;
        uint64 requestedAt;
        uint64 approvedUntil;
        bool executed;
        /// @dev for `Swap`: keccak256(abi.encode(venue, path, amountOutMin)); zero otherwise
        bytes32 terms;
        /// @dev the agent key that asked: only it can use the approval
        address agent;
    }

    bytes32 public constant BIRTH_CERTIFICATE_TYPEHASH = keccak256(
        "BirthCertificate(address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 bornAt)"
    );
    /// @notice Hedera's HTS system contract. Only `associateToken` is called, and never in local tests.
    address public constant HEDERA_TOKEN_SERVICE = address(0x167);
    uint256 public constant MAX_TOKENS = 8;
    uint256 public constant MAX_RECIPIENTS = 16;
    uint256 public constant MAX_SWAP_ROUTES = 8;
    /// @notice Spending is counted in 25 one-hour buckets (this hour and the 24 before it), so a spend counts for
    /// at least 24 h: the total spent in any 24 h never exceeds the cap.
    uint256 public constant WINDOW_BUCKETS = 25;
    uint256 public constant BUCKET_SECONDS = 1 hours;
    /// @notice How long an owner's approval of a large spend stays valid (I18).
    uint64 public constant APPROVAL_WINDOW = 30 minutes;
    /// @notice How long a request can wait for the owner's approval (I18): an older one must be asked again.
    uint64 public constant REQUEST_TTL = 1 hours;
    int64 private constant HTS_SUCCESS = 22;
    int64 private constant HTS_ALREADY_ASSOCIATED = 194;

    address public immutable owner;
    IEnclaveRegistry public immutable registry;
    /// @notice The account allowed to call `initialize` once (the factory).
    address public immutable deployer;

    address[] private _tokenList;
    mapping(address token => Limit) private _limits;
    address public topUpToken;
    uint120 public topUpDailyCap;
    address[] private _recipientList;
    mapping(address recipient => bool) public isAllowedRecipient;
    address public routerV2;
    address public routerV1;
    /// @notice Every address that was ever one of the two routers: it can never be a pay recipient.
    mapping(address router => bool) public wasRouter;
    uint64 public endsAt;
    address public guardian;
    bytes32 public rulesHash;
    bool public paused;
    bool public killed;

    address public agent;
    address public agentHost;
    bytes32 public agentTemplateHash;
    uint64 public agentBornAt;

    mapping(address token => uint256[WINDOW_BUCKETS]) private _spent;
    uint256[WINDOW_BUCKETS] private _topUpSpent;

    mapping(address token => uint120) public softLimitOf;
    uint256 public requestCount;
    mapping(uint256 id => LargeRequest) private _requests;
    mapping(bytes32 key => uint256 id) private _approvedRequestOf;
    /// @notice The one request per action that the owner can approve: a new request replaces the previous one.
    mapping(Action action => uint256 id) public pendingRequestOf;

    /// @notice The allowed routes only (at most `MAX_SWAP_ROUTES`): a removed route frees its place.
    bytes32[] private _routeKeys;
    mapping(bytes32 routeKey => RouteRule) private _routes;

    event RulesHashSet(bytes32 rulesHash);
    event SwapRouteSet(bytes32 indexed routeKey, Venue venue, bytes path, bool allowed, uint256 minRate);
    event TokenLimitSet(address indexed token, uint120 dailyCap, uint120 maxPerOp);
    event TopUpSet(address indexed token, uint120 dailyCap);
    event RecipientSet(address indexed recipient, bool allowed);
    event RoutersSet(address routerV2, address routerV1);
    event EndsAtSet(uint64 endsAt);
    event GuardianSet(address indexed guardian);
    event TokenAssociated(address indexed token, int64 responseCode);
    event AgentRegistered(address indexed agent, address indexed host, bytes32 templateHash, bytes32 rulesHash, uint64 bornAt);
    event AgentRemoved(address indexed agent);
    event Paid(address indexed agent, address indexed token, address indexed to, uint256 amount, bytes32 memoHash);
    event ToppedUp(address indexed agent, address indexed token, uint256 amount);
    event Swapped(
        address indexed agent,
        Venue venue,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOutMin,
        uint256 amountOut
    );
    event SoftLimitSet(address indexed token, uint120 softLimit);
    event LargeRequested(uint256 indexed id, Action action, address indexed token, address indexed to, uint256 amount);
    event LargeSwapRequested(uint256 indexed id, Venue venue, bytes path, uint256 amountOutMin);
    event LargeApproved(uint256 indexed id, uint64 validUntil);
    event LargeExecuted(uint256 indexed id);
    event PausedBy(address indexed by);
    event Unpaused(address indexed by);
    event Killed(address indexed by);

    /// @dev The rules are set by `initialize`, in the same transaction (the factory does both). Until then the
    /// vault has no end date in the future, so nothing runs.
    constructor(address owner_, IEnclaveRegistry registry_) {
        require(owner_ != address(0) && address(registry_) != address(0), "AgentVault: zero owner or registry");
        owner = owner_;
        registry = registry_;
        deployer = msg.sender;
    }

    /// @notice Sets the rules, once, by the account that deployed the vault (the factory, in `createVault`).
    /// @dev Kept out of the constructor so that the vault's creation code stays small enough to fit in the
    /// factory under the 24 KB limit.
    function initialize(Config calldata cfg) external {
        require(msg.sender == deployer && rulesHash == bytes32(0), "AgentVault: already initialized");
        require(cfg.tokens.length <= MAX_TOKENS, "AgentVault: too many tokens");
        for (uint256 i; i < cfg.tokens.length; ++i) {
            TokenLimit calldata t = cfg.tokens[i];
            require(t.token != address(0), "AgentVault: zero token");
            require(!_limits[t.token].listed, "AgentVault: token listed twice");
            _tokenList.push(t.token);
            _limits[t.token] = Limit({listed: true, dailyCap: t.dailyCap, maxPerOp: t.maxPerOp});
            emit TokenLimitSet(t.token, t.dailyCap, t.maxPerOp);
            if (t.softLimit != 0) {
                softLimitOf[t.token] = t.softLimit;
                emit SoftLimitSet(t.token, t.softLimit);
            }
        }
        _setTopUp(cfg.topUpToken, cfg.topUpDailyCap);
        _setRouters(cfg.routerV2, cfg.routerV1);
        for (uint256 i; i < cfg.recipients.length; ++i) {
            _setRecipient(cfg.recipients[i], true);
        }
        require(cfg.endsAt > block.timestamp, "AgentVault: end date in the past");
        endsAt = cfg.endsAt;
        emit EndsAtSet(cfg.endsAt);
        guardian = cfg.guardian;
        emit GuardianSet(cfg.guardian);
        for (uint256 i; i < cfg.swapRoutes.length; ++i) {
            _setSwapRoute(cfg.swapRoutes[i], true);
        }
        _setRulesHash(cfg.rulesHash);
    }

    // ------------------------------------------------------------------ the agent

    /// @notice Pays `amount` of `token` from the owner's account straight to an allowed recipient (for example
    /// the AI gateway). The vault holds nothing.
    function pay(address token, address to, uint256 amount, bytes32 memoHash) external {
        _onlyActiveAgent();
        require(isAllowedRecipient[to], "AgentVault: recipient not allowed");
        _spend(token, amount);
        _useApprovalIfLarge(Action.Pay, token, to, amount, bytes32(0));
        token.transferFromStrict(owner, to, amount);
        emit Paid(msg.sender, token, to, amount, memoHash);
    }

    /// @notice Sends `amount` of the top-up token from the owner to the agent's own account, for its x402
    /// purchases. Bounded by the `topUp` sub-cap per 24 h, on top of the token's own limits.
    function topUp(uint256 amount) external {
        _onlyActiveAgent();
        address token = topUpToken;
        require(token != address(0), "AgentVault: no top-up token");
        uint256 hour = block.timestamp / BUCKET_SECONDS;
        require(
            amount <= topUpDailyCap && _windowTotal(_topUpSpent, hour) + amount <= topUpDailyCap,
            "AgentVault: over top-up cap"
        );
        _spend(token, amount);
        _record(_topUpSpent, hour, amount);
        _useApprovalIfLarge(Action.TopUp, token, msg.sender, amount, bytes32(0));
        token.transferFromStrict(owner, msg.sender, amount);
        emit ToppedUp(msg.sender, token, amount);
    }

    /// @notice Swaps `amountIn` of the path's first token on SaucerSwap V2 or V1. The input is pulled from the
    /// owner, the router gets an allowance of exactly `amountIn`, the output goes to the owner, never to the
    /// agent, and nothing stays in the vault. Only an allowed route (venue + exact path), with a non-zero
    /// `amountOutMin` at or above the route's minimum rate.
    /// @param path V2: Uniswap V3 packed path (token, 3-byte fee, token, …); V1: packed token addresses
    /// (token, token, …), 20 bytes each
    function swap(uint256 amountIn, uint256 amountOutMin, bytes calldata path, Venue venue)
        external
        returns (uint256 amountOut)
    {
        _onlyActiveAgent();
        (address tokenIn, address tokenOut) = _pathEnds(path, venue);
        address router = _checkSwap(amountIn, amountOutMin, path, venue);
        _spend(tokenIn, amountIn);
        _useApprovalIfLarge(Action.Swap, tokenIn, router, amountIn, _swapTerms(venue, path, amountOutMin));

        uint256 balanceBefore = IERC20(tokenIn).balanceOf(address(this));
        tokenIn.transferFromStrict(owner, address(this), amountIn);
        tokenIn.approveStrict(router, amountIn);
        amountOut = venue == Venue.V2
            ? _swapV2(router, path, amountIn, amountOutMin)
            : _swapV1(router, path, amountIn, amountOutMin);
        require(
            IERC20(tokenIn).balanceOf(address(this)) == balanceBefore, "AgentVault: router did not take the exact amount"
        );
        emit Swapped(msg.sender, venue, tokenIn, tokenOut, amountIn, amountOutMin, amountOut);
    }

    function _swapV2(address router, bytes calldata path, uint256 amountIn, uint256 amountOutMin)
        private
        returns (uint256)
    {
        return ISaucerSwapV2Router(router).exactInput(
            ISaucerSwapV2Router.ExactInputParams({
                path: path,
                recipient: owner,
                deadline: block.timestamp,
                amountIn: amountIn,
                amountOutMinimum: amountOutMin
            })
        );
    }

    function _swapV1(address router, bytes calldata path, uint256 amountIn, uint256 amountOutMin)
        private
        returns (uint256)
    {
        address[] memory route = new address[](path.length / 20);
        for (uint256 i; i < route.length; ++i) {
            route[i] = address(bytes20(path[i * 20:i * 20 + 20]));
        }
        uint256[] memory amounts =
            ISaucerSwapV1Router(router).swapExactTokensForTokens(amountIn, amountOutMin, route, owner, block.timestamp);
        require(amounts.length == route.length, "AgentVault: bad V1 router answer");
        return amounts[amounts.length - 1];
    }

    /// @notice (P2, I18) Asks the owner to approve one `Pay` or `TopUp` above the token's soft limit. `to` is the
    /// recipient for `Pay` and the agent itself for `TopUp`. A large swap uses `requestLargeSwap`.
    function requestLarge(Action action, address token, address to, uint256 amount) external returns (uint256 id) {
        _onlyActiveAgent();
        if (action == Action.Pay) {
            require(isAllowedRecipient[to], "AgentVault: recipient not allowed");
        } else {
            require(action == Action.TopUp, "AgentVault: a large swap uses requestLargeSwap");
            require(to == msg.sender && token == topUpToken, "AgentVault: a top-up goes to the agent");
        }
        id = _newRequest(action, token, to, amount, bytes32(0));
    }

    /// @notice (P2, I18) Asks the owner to approve one large swap. The request binds the venue, the exact path
    /// and the minimum output (shown to the owner in `LargeSwapRequested`): the approval is for that swap only.
    function requestLargeSwap(uint256 amountIn, uint256 amountOutMin, bytes calldata path, Venue venue)
        external
        returns (uint256 id)
    {
        _onlyActiveAgent();
        (address tokenIn,) = _pathEnds(path, venue);
        address router = _checkSwap(amountIn, amountOutMin, path, venue);
        id = _newRequest(Action.Swap, tokenIn, router, amountIn, _swapTerms(venue, path, amountOutMin));
        emit LargeSwapRequested(id, venue, path, amountOutMin);
    }

    // ------------------------------------------------------------------ the owner (and the guardian)

    /// @notice (P2, I18) Approves request `id`: the agent that asked can make exactly that spend in the next 30
    /// minutes. Only the latest request of its action, at most one hour old, from the current agent.
    function approve(uint256 id) external {
        _onlyOwner();
        require(!killed, "AgentVault: vault killed");
        LargeRequest storage r = _requests[id];
        require(r.requestedAt != 0 && !r.executed, "AgentVault: unknown or used request");
        require(r.agent == agent, "AgentVault: request from another agent");
        require(pendingRequestOf[r.action] == id, "AgentVault: request replaced by a newer one");
        require(block.timestamp <= r.requestedAt + REQUEST_TTL, "AgentVault: request too old");
        uint64 validUntil = uint64(block.timestamp) + APPROVAL_WINDOW;
        r.approvedUntil = validUntil;
        _approvedRequestOf[_largeKey(r.action, r.token, r.to, r.amount, r.terms, r.agent)] = id;
        emit LargeApproved(id, validUntil);
    }

    /// @notice (P2, I18) Sets the soft limit of a listed token (0 = no approval needed). While an agent is
    /// registered, only a lower, non-zero limit.
    function setSoftLimit(address token, uint120 softLimit, bytes32 newRulesHash) external {
        _onlyOwner();
        require(_limits[token].listed, "AgentVault: token not in the rules");
        if (agent != address(0)) {
            uint120 current = softLimitOf[token];
            require(
                softLimit != 0 && (current == 0 || softLimit <= current),
                "AgentVault: rules can only get stricter while an agent is registered"
            );
        }
        softLimitOf[token] = softLimit;
        emit SoftLimitSet(token, softLimit);
        _setRulesHash(newRulesHash);
    }

    /// @notice Registers the agent key, with its birth certificate signed by an admitted `fleet-host` key (I6).
    /// The certificate must cite this vault, this owner and the current rules. Replaces any previous agent.
    function registerAgent(BirthCertificate calldata cert, bytes calldata hostSignature) external {
        _onlyOwner();
        require(!killed, "AgentVault: vault killed");
        require(cert.agent != address(0), "AgentVault: zero agent");
        require(cert.vault == address(this), "AgentVault: certificate cites another vault");
        require(cert.owner == owner, "AgentVault: certificate cites another owner");
        require(cert.rulesHash == rulesHash, "AgentVault: certificate cites other rules");
        (address host,) = Eip712.recover(certificateStructHash(cert), hostSignature);
        require(
            host != address(0) && registry.isAdmittedRoleId(host, Roles.FLEET_HOST),
            "AgentVault: certificate not signed by an admitted fleet host"
        );
        agent = cert.agent;
        agentHost = host;
        agentTemplateHash = cert.templateHash;
        agentBornAt = cert.bornAt;
        emit AgentRegistered(cert.agent, host, cert.templateHash, cert.rulesHash, cert.bornAt);
    }

    function removeAgent() external {
        _onlyOwner();
        address previous = agent;
        require(previous != address(0), "AgentVault: no agent");
        agent = address(0);
        agentHost = address(0);
        agentTemplateHash = bytes32(0);
        agentBornAt = 0;
        emit AgentRemoved(previous);
    }

    /// @notice Pauses the vault. The owner or the guardian; the guardian can do nothing else (I17).
    function pause() external {
        require(
            msg.sender == owner || (msg.sender == guardian && guardian != address(0)),
            "AgentVault: only the owner or the guardian can pause"
        );
        paused = true;
        emit PausedBy(msg.sender);
    }

    /// @notice Only the owner resumes.
    function unpause() external {
        _onlyOwner();
        require(!killed, "AgentVault: vault killed");
        paused = false;
        emit Unpaused(msg.sender);
    }

    /// @notice Stops the vault for good. Needs nothing from the enclave or the registry (I8).
    function kill() external {
        _onlyOwner();
        killed = true;
        emit Killed(msg.sender);
    }

    function setGuardian(address newGuardian, bytes32 newRulesHash) external {
        _onlyOwner();
        guardian = newGuardian;
        emit GuardianSet(newGuardian);
        _setRulesHash(newRulesHash);
    }

    /// @notice Sets the limits of a token. While an agent is registered, only stricter limits on a listed
    /// token are accepted.
    function setTokenLimit(address token, uint120 dailyCap, uint120 maxPerOp, bytes32 newRulesHash) external {
        _onlyOwner();
        Limit storage l = _limits[token];
        if (agent != address(0)) {
            require(
                l.listed && dailyCap <= l.dailyCap && maxPerOp <= l.maxPerOp,
                "AgentVault: rules can only get stricter while an agent is registered"
            );
        } else if (!l.listed) {
            require(token != address(0), "AgentVault: zero token");
            require(_tokenList.length < MAX_TOKENS, "AgentVault: too many tokens");
            _tokenList.push(token);
            l.listed = true;
        }
        l.dailyCap = dailyCap;
        l.maxPerOp = maxPerOp;
        emit TokenLimitSet(token, dailyCap, maxPerOp);
        _setRulesHash(newRulesHash);
    }

    /// @notice Sets the top-up token and sub-cap. While an agent is registered: same token, lower cap only.
    function setTopUp(address token, uint120 dailyCap, bytes32 newRulesHash) external {
        _onlyOwner();
        if (agent != address(0)) {
            require(
                token == topUpToken && dailyCap <= topUpDailyCap,
                "AgentVault: rules can only get stricter while an agent is registered"
            );
        }
        _setTopUp(token, dailyCap);
        _setRulesHash(newRulesHash);
    }

    /// @notice Allows or removes a recipient. While an agent is registered, only removals.
    function setRecipient(address recipient, bool allowed, bytes32 newRulesHash) external {
        _onlyOwner();
        if (agent != address(0)) {
            require(!allowed, "AgentVault: rules can only get stricter while an agent is registered");
        }
        _setRecipient(recipient, allowed);
        _setRulesHash(newRulesHash);
    }

    /// @notice Sets the two routers. While an agent is registered, only to drop a venue (set its router to zero).
    function setRouters(address newRouterV2, address newRouterV1, bytes32 newRulesHash) external {
        _onlyOwner();
        if (agent != address(0)) {
            require(
                (newRouterV2 == routerV2 || newRouterV2 == address(0))
                    && (newRouterV1 == routerV1 || newRouterV1 == address(0)),
                "AgentVault: rules can only get stricter while an agent is registered"
            );
        }
        _setRouters(newRouterV2, newRouterV1);
        _setRulesHash(newRulesHash);
    }

    /// @notice Allows (with its minimum rate) or removes a swap route. While an agent is registered, only a
    /// removal, or a higher minimum rate on a route already allowed.
    function setSwapRoute(SwapRoute calldata route, bool allowed, bytes32 newRulesHash) external {
        _onlyOwner();
        if (agent != address(0)) {
            RouteRule storage r = _routes[routeKey(route.venue, route.path)];
            require(
                !allowed || (r.allowed && route.minRate >= r.minRate),
                "AgentVault: rules can only get stricter while an agent is registered"
            );
        }
        _setSwapRoute(route, allowed);
        _setRulesHash(newRulesHash);
    }

    /// @notice Sets the end date. While an agent is registered, only earlier.
    function setEndsAt(uint64 newEndsAt, bytes32 newRulesHash) external {
        _onlyOwner();
        if (agent != address(0)) {
            require(newEndsAt <= endsAt, "AgentVault: rules can only get stricter while an agent is registered");
        }
        endsAt = newEndsAt;
        emit EndsAtSet(newEndsAt);
        _setRulesHash(newRulesHash);
    }

    /// @notice Associates the vault with every listed token (it holds the swap input for an instant).
    /// @dev Hedera only: calls the HTS system contract at 0x167, which does not exist in a local EVM.
    /// Call it once after creation (the factory does not, so that local tests and scripts work).
    function associateTokens() external {
        _onlyOwner();
        for (uint256 i; i < _tokenList.length; ++i) {
            _associate(_tokenList[i]);
        }
    }

    /// @notice Associates the vault with one token (Hedera only, see `associateTokens`).
    function associate(address token) external {
        _onlyOwner();
        _associate(token);
    }

    // ------------------------------------------------------------------ reads

    /// @notice ERC-8511-style read: the hash of the rules JSON published in `orders-<agent>` (`set-rules`).
    function policyOf() external view returns (bytes32) {
        return rulesHash;
    }

    /// @notice ERC-8511-style read: true once killed or past the end date.
    function isStopped() external view returns (bool) {
        return killed || block.timestamp >= endsAt;
    }

    function tokens() external view returns (TokenLimit[] memory list) {
        list = new TokenLimit[](_tokenList.length);
        for (uint256 i; i < list.length; ++i) {
            Limit storage l = _limits[_tokenList[i]];
            list[i] = TokenLimit({
                token: _tokenList[i],
                dailyCap: l.dailyCap,
                maxPerOp: l.maxPerOp,
                softLimit: softLimitOf[_tokenList[i]]
            });
        }
    }

    function limitOf(address token) external view returns (bool listed, uint120 dailyCap, uint120 maxPerOp) {
        Limit storage l = _limits[token];
        return (l.listed, l.dailyCap, l.maxPerOp);
    }

    function allowedRecipients() external view returns (address[] memory list) {
        uint256 count;
        for (uint256 i; i < _recipientList.length; ++i) {
            if (isAllowedRecipient[_recipientList[i]]) ++count;
        }
        list = new address[](count);
        uint256 j;
        for (uint256 i; i < _recipientList.length; ++i) {
            if (isAllowedRecipient[_recipientList[i]]) list[j++] = _recipientList[i];
        }
    }

    /// @notice What the agent spent of `token` in the current window (the last 24 to 25 hours).
    function spentInWindow(address token) public view returns (uint256) {
        return _windowTotal(_spent[token], block.timestamp / BUCKET_SECONDS);
    }

    /// @notice What the agent can still spend of `token` now (before the per-operation maximum).
    function remainingInWindow(address token) external view returns (uint256) {
        uint256 cap = _limits[token].dailyCap;
        uint256 spent = spentInWindow(token);
        return spent >= cap ? 0 : cap - spent;
    }

    /// @notice The swap routes allowed now.
    function swapRoutes() external view returns (SwapRoute[] memory list) {
        list = new SwapRoute[](_routeKeys.length);
        for (uint256 i; i < list.length; ++i) {
            RouteRule storage r = _routes[_routeKeys[i]];
            list[i] = SwapRoute({venue: r.venue, path: r.path, minRate: r.minRate});
        }
    }

    function swapRouteOf(Venue venue, bytes calldata path) external view returns (bool allowed, uint256 minRate) {
        RouteRule storage r = _routes[routeKey(venue, path)];
        return (r.allowed, r.minRate);
    }

    /// @notice The key of a swap route: keccak256(abi.encode(venue, path)).
    function routeKey(Venue venue, bytes memory path) public pure returns (bytes32) {
        return keccak256(abi.encode(venue, path));
    }

    function requestOf(uint256 id) external view returns (LargeRequest memory) {
        return _requests[id];
    }

    function topUpSpentInWindow() external view returns (uint256) {
        return _windowTotal(_topUpSpent, block.timestamp / BUCKET_SECONDS);
    }

    function certificateStructHash(BirthCertificate calldata cert) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                BIRTH_CERTIFICATE_TYPEHASH, cert.agent, cert.owner, cert.templateHash, cert.rulesHash, cert.vault, cert.bornAt
            )
        );
    }

    /// @notice The EIP-712 digest the fleet host signs for a birth certificate.
    function certificateDigest(BirthCertificate calldata cert) external view returns (bytes32) {
        return Eip712.hashTypedData(certificateStructHash(cert));
    }

    // ------------------------------------------------------------------ internals

    function _onlyOwner() private view {
        require(msg.sender == owner, "AgentVault: only the owner");
    }

    /// @dev The agent acts only when registered, the vault is neither killed nor paused nor past its end date,
    /// and the host that signed its birth certificate is not revoked and its image and system image are still
    /// allowed (the host's admission may have run out: an agent outlives its host's 8 days).
    function _onlyActiveAgent() private view {
        require(msg.sender == agent, "AgentVault: only the registered agent");
        require(!killed, "AgentVault: vault killed");
        require(!paused, "AgentVault: vault paused");
        require(block.timestamp < endsAt, "AgentVault: past end date");
        require(registry.isAdmittedIgnoringExpiry(agentHost, Roles.FLEET_HOST), "AgentVault: agent host revoked or disallowed");
    }

    /// @dev Checks the token's limits for `amount` and counts it. The daily cap is checked first.
    function _spend(address token, uint256 amount) private {
        require(amount != 0, "AgentVault: zero amount");
        Limit memory l = _limits[token];
        require(l.listed, "AgentVault: token not in the rules");
        uint256 hour = block.timestamp / BUCKET_SECONDS;
        require(
            amount <= l.dailyCap && _windowTotal(_spent[token], hour) + amount <= l.dailyCap,
            "AgentVault: over daily cap"
        );
        require(amount <= l.maxPerOp, "AgentVault: over per-operation max");
        _record(_spent[token], hour, amount);
    }

    /// @dev Above the soft limit, the spend must match a request the owner approved less than 30 minutes ago;
    /// the approval is used once.
    function _useApprovalIfLarge(Action action, address token, address to, uint256 amount, bytes32 terms) private {
        uint120 softLimit = softLimitOf[token];
        if (softLimit == 0 || amount <= softLimit) return;
        bytes32 key = _largeKey(action, token, to, amount, terms, msg.sender);
        uint256 id = _approvedRequestOf[key];
        LargeRequest storage r = _requests[id];
        require(
            id != 0 && !r.executed && block.timestamp <= r.approvedUntil,
            "AgentVault: above the soft limit without the owner's approval"
        );
        r.executed = true;
        delete _approvedRequestOf[key];
        emit LargeExecuted(id);
    }

    function _largeKey(Action action, address token, address to, uint256 amount, bytes32 terms, address requester)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(action, token, to, amount, terms, requester));
    }

    function _swapTerms(Venue venue, bytes calldata path, uint256 amountOutMin) private pure returns (bytes32) {
        return keccak256(abi.encode(venue, path, amountOutMin));
    }

    function _newRequest(Action action, address token, address to, uint256 amount, bytes32 terms)
        private
        returns (uint256 id)
    {
        require(_limits[token].listed && amount != 0, "AgentVault: bad large request");
        id = ++requestCount;
        pendingRequestOf[action] = id;
        _requests[id] = LargeRequest({
            action: action,
            token: token,
            to: to,
            amount: amount,
            requestedAt: uint64(block.timestamp),
            approvedUntil: 0,
            executed: false,
            terms: terms,
            agent: msg.sender
        });
        emit LargeRequested(id, action, token, to, amount);
    }

    /// @dev A bucket holds `hour << 128 | amount`. It counts while its hour is within the last 24 hours.
    function _windowTotal(uint256[WINDOW_BUCKETS] storage buckets, uint256 hour) private view returns (uint256 total) {
        for (uint256 i; i < WINDOW_BUCKETS; ++i) {
            uint256 b = buckets[i];
            // The low 128 bits hold the amount, at most a cap (< 2^120): the cast reads it exactly.
            // forge-lint: disable-next-line(unsafe-typecast)
            if (b != 0 && (b >> 128) + WINDOW_BUCKETS > hour) total += uint128(b);
        }
    }

    function _record(uint256[WINDOW_BUCKETS] storage buckets, uint256 hour, uint256 amount) private {
        uint256 i = hour % WINDOW_BUCKETS;
        uint256 b = buckets[i];
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 previous = (b >> 128) == hour ? uint128(b) : 0;
        buckets[i] = (hour << 128) | (previous + amount);
    }

    function _pathEnds(bytes calldata path, Venue venue) private pure returns (address tokenIn, address tokenOut) {
        uint256 n = path.length;
        _pathShape(n, venue);
        tokenIn = address(bytes20(path[0:20]));
        tokenOut = address(bytes20(path[n - 20:n]));
    }

    /// @dev The router of the venue must be set, the exact route allowed, and `amountOutMin` non-zero and at or
    /// above the route's minimum rate (so a zero-minimum swap cannot be sandwiched).
    function _checkSwap(uint256 amountIn, uint256 amountOutMin, bytes calldata path, Venue venue)
        private
        view
        returns (address router)
    {
        router = venue == Venue.V2 ? routerV2 : routerV1;
        require(router != address(0), "AgentVault: router not allowed");
        RouteRule storage r = _routes[routeKey(venue, path)];
        require(r.allowed, "AgentVault: swap route not allowed");
        require(
            amountOutMin != 0 && amountOutMin >= (amountIn * r.minRate) / 1e18, "AgentVault: minimum output too low"
        );
    }

    function _setSwapRoute(SwapRoute memory route, bool allowed) private {
        _pathShape(route.path.length, route.venue);
        bytes32 key = _keyOf(route);
        RouteRule storage r = _routes[key];
        if (allowed && r.slot == 0) {
            require(_routeKeys.length < MAX_SWAP_ROUTES, "AgentVault: too many swap routes");
            _routeKeys.push(key);
            r.slot = uint8(_routeKeys.length);
            r.venue = route.venue;
            r.path = route.path;
        } else if (!allowed && r.slot != 0) {
            bytes32 moved = _routeKeys[_routeKeys.length - 1];
            _routeKeys[r.slot - 1] = moved;
            _routes[moved].slot = r.slot;
            _routeKeys.pop();
            r.slot = 0;
        }
        r.allowed = allowed;
        r.minRate = route.minRate;
        emit SwapRouteSet(key, route.venue, route.path, allowed, route.minRate);
    }

    function _keyOf(SwapRoute memory route) private pure returns (bytes32) {
        return routeKey(route.venue, route.path);
    }

    function _pathShape(uint256 n, Venue venue) private pure {
        if (venue == Venue.V2) require(n >= 43 && (n - 20) % 23 == 0, "AgentVault: bad V2 path");
        else require(n >= 40 && n % 20 == 0, "AgentVault: bad V1 path");
    }

    function _setTopUp(address token, uint120 dailyCap) private {
        require(token == address(0) || _limits[token].listed, "AgentVault: top-up token not in the rules");
        topUpToken = token;
        topUpDailyCap = dailyCap;
        emit TopUpSet(token, dailyCap);
    }

    /// @dev A router, current or former, is never a pay recipient: a router holds tokens for an instant and some
    /// let anyone sweep them (VAULT-5).
    function _setRouters(address newRouterV2, address newRouterV1) private {
        require(
            !isAllowedRecipient[newRouterV2] && !isAllowedRecipient[newRouterV1], "AgentVault: a router is never a pay recipient"
        );
        wasRouter[newRouterV2] = true;
        wasRouter[newRouterV1] = true;
        routerV2 = newRouterV2;
        routerV1 = newRouterV1;
        emit RoutersSet(newRouterV2, newRouterV1);
    }

    function _setRecipient(address recipient, bool allowed) private {
        require(recipient != address(0), "AgentVault: zero recipient");
        require(!allowed || !wasRouter[recipient], "AgentVault: a router is never a pay recipient");
        if (allowed && !_inRecipientList(recipient)) {
            require(_recipientList.length < MAX_RECIPIENTS, "AgentVault: too many recipients");
            _recipientList.push(recipient);
        }
        isAllowedRecipient[recipient] = allowed;
        emit RecipientSet(recipient, allowed);
    }

    function _inRecipientList(address recipient) private view returns (bool) {
        for (uint256 i; i < _recipientList.length; ++i) {
            if (_recipientList[i] == recipient) return true;
        }
        return false;
    }

    function _setRulesHash(bytes32 newRulesHash) private {
        require(newRulesHash != bytes32(0), "AgentVault: zero rules hash");
        rulesHash = newRulesHash;
        emit RulesHashSet(newRulesHash);
    }

    function _associate(address token) private {
        (bool ok, bytes memory ret) =
            HEDERA_TOKEN_SERVICE.call(abi.encodeCall(IHederaTokenService.associateToken, (address(this), token)));
        require(ok && ret.length >= 32, "AgentVault: HTS association call failed");
        int64 responseCode = abi.decode(ret, (int64));
        require(
            responseCode == HTS_SUCCESS || responseCode == HTS_ALREADY_ASSOCIATED, "AgentVault: HTS association refused"
        );
        emit TokenAssociated(token, responseCode);
    }
}
