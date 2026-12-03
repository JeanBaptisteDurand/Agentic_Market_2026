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
/// allowed recipients (the SaucerSwap routers among them), an end date, pause and kill. A `guardian` can only
/// pause (I17). The agent key is accepted only with a birth certificate signed by an admitted `fleet-host`
/// key that cites this vault (I6). A refusal reverts: its reason is in the reverted transaction (there is no
/// `lastRefusal` storage, spec S1 § 4.1, way (a)).
///
/// (P2, I18) Above a token's soft limit, a spend runs only with the owner's approval: the agent calls
/// `requestLarge`, the owner calls `approve(id)`, and the agent has 30 minutes to make exactly that spend.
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
    /// @param recipients allowed recipients: the AI gateway for `pay`, the routers for `swap` (max 16)
    /// @param routerV2 SaucerSwap SwapRouter V2 (`exactInput`); zero = no V2 swaps
    /// @param routerV1 SaucerSwap RouterV3 of V1 (`swapExactTokensForTokens`); zero = no V1 swaps
    /// @param endsAt end date (unix seconds): nothing runs at or after it
    /// @param guardian the only other key that can pause (zero = none)
    /// @param rulesHash hash of the rules JSON published in the first `set-rules` message of `orders-<agent>`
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

    /// @notice A large spend the agent asked for (I18).
    struct LargeRequest {
        Action action;
        address token;
        address to;
        uint256 amount;
        uint64 requestedAt;
        uint64 approvedUntil;
        bool executed;
    }

    bytes32 public constant BIRTH_CERTIFICATE_TYPEHASH = keccak256(
        "BirthCertificate(address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 bornAt)"
    );
    /// @notice Hedera's HTS system contract. Only `associateToken` is called, and never in local tests.
    address public constant HEDERA_TOKEN_SERVICE = address(0x167);
    uint256 public constant MAX_TOKENS = 8;
    uint256 public constant MAX_RECIPIENTS = 16;
    /// @notice Spending is counted in 25 one-hour buckets (this hour and the 24 before it), so a spend counts for
    /// at least 24 h: the total spent in any 24 h never exceeds the cap.
    uint256 public constant WINDOW_BUCKETS = 25;
    uint256 public constant BUCKET_SECONDS = 1 hours;
    /// @notice How long an owner's approval of a large spend stays valid (I18).
    uint64 public constant APPROVAL_WINDOW = 30 minutes;
    int64 private constant HTS_SUCCESS = 22;
    int64 private constant HTS_ALREADY_ASSOCIATED = 194;

    address public immutable owner;
    IEnclaveRegistry public immutable registry;

    address[] private _tokenList;
    mapping(address token => Limit) private _limits;
    address public topUpToken;
    uint120 public topUpDailyCap;
    address[] private _recipientList;
    mapping(address recipient => bool) public isAllowedRecipient;
    address public routerV2;
    address public routerV1;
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

    event RulesHashSet(bytes32 rulesHash);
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
    event LargeApproved(uint256 indexed id, uint64 validUntil);
    event LargeExecuted(uint256 indexed id);
    event PausedBy(address indexed by);
    event Unpaused(address indexed by);
    event Killed(address indexed by);

    constructor(address owner_, IEnclaveRegistry registry_, Config memory cfg) {
        require(owner_ != address(0) && address(registry_) != address(0), "AgentVault: zero owner or registry");
        owner = owner_;
        registry = registry_;

        require(cfg.tokens.length <= MAX_TOKENS, "AgentVault: too many tokens");
        for (uint256 i; i < cfg.tokens.length; ++i) {
            TokenLimit memory t = cfg.tokens[i];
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
        for (uint256 i; i < cfg.recipients.length; ++i) {
            _setRecipient(cfg.recipients[i], true);
        }
        routerV2 = cfg.routerV2;
        routerV1 = cfg.routerV1;
        emit RoutersSet(cfg.routerV2, cfg.routerV1);
        require(cfg.endsAt > block.timestamp, "AgentVault: end date in the past");
        endsAt = cfg.endsAt;
        emit EndsAtSet(cfg.endsAt);
        guardian = cfg.guardian;
        emit GuardianSet(cfg.guardian);
        _setRulesHash(cfg.rulesHash);
    }

    // ------------------------------------------------------------------ the agent

    /// @notice Pays `amount` of `token` from the owner's account straight to an allowed recipient (for example
    /// the AI gateway). The vault holds nothing.
    function pay(address token, address to, uint256 amount, bytes32 memoHash) external {
        _onlyActiveAgent();
        require(
            isAllowedRecipient[to] && to != routerV2 && to != routerV1, "AgentVault: recipient not allowed"
        );
        _spend(token, amount);
        _useApprovalIfLarge(Action.Pay, token, to, amount);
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
        _useApprovalIfLarge(Action.TopUp, token, msg.sender, amount);
        token.transferFromStrict(owner, msg.sender, amount);
        emit ToppedUp(msg.sender, token, amount);
    }

    /// @notice Swaps `amountIn` of the path's first token on SaucerSwap V2 or V1. The input is pulled from the
    /// owner, the router gets an allowance of exactly `amountIn`, the output goes to the owner, never to the
    /// agent, and nothing stays in the vault.
    /// @param path V2: Uniswap V3 packed path (token, 3-byte fee, token, …); V1: packed token addresses
    /// (token, token, …), 20 bytes each
    function swap(uint256 amountIn, uint256 amountOutMin, bytes calldata path, Venue venue)
        external
        returns (uint256 amountOut)
    {
        _onlyActiveAgent();
        address router = venue == Venue.V2 ? routerV2 : routerV1;
        require(router != address(0) && isAllowedRecipient[router], "AgentVault: router not allowed");
        (address tokenIn, address tokenOut) = _pathEnds(path, venue);
        _spend(tokenIn, amountIn);
        _useApprovalIfLarge(Action.Swap, tokenIn, router, amountIn);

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

    /// @notice (P2, I18) Asks the owner to approve one spend above the token's soft limit. `to` is the recipient
    /// for `Pay`, the agent itself for `TopUp`, and the router of the chosen venue for `Swap`.
    function requestLarge(Action action, address token, address to, uint256 amount) external returns (uint256 id) {
        _onlyActiveAgent();
        require(_limits[token].listed && amount != 0, "AgentVault: bad large request");
        if (action == Action.Pay) {
            require(isAllowedRecipient[to] && to != routerV2 && to != routerV1, "AgentVault: recipient not allowed");
        } else if (action == Action.TopUp) {
            require(to == msg.sender && token == topUpToken, "AgentVault: a top-up goes to the agent");
        } else {
            require(to != address(0) && (to == routerV2 || to == routerV1) && isAllowedRecipient[to], "AgentVault: router not allowed");
        }
        id = ++requestCount;
        _requests[id] = LargeRequest({
            action: action,
            token: token,
            to: to,
            amount: amount,
            requestedAt: uint64(block.timestamp),
            approvedUntil: 0,
            executed: false
        });
        emit LargeRequested(id, action, token, to, amount);
    }

    // ------------------------------------------------------------------ the owner (and the guardian)

    /// @notice (P2, I18) Approves request `id`: the agent can make exactly that spend in the next 30 minutes.
    function approve(uint256 id) external {
        _onlyOwner();
        require(!killed, "AgentVault: vault killed");
        LargeRequest storage r = _requests[id];
        require(r.requestedAt != 0 && !r.executed, "AgentVault: unknown or used request");
        uint64 validUntil = uint64(block.timestamp) + APPROVAL_WINDOW;
        r.approvedUntil = validUntil;
        _approvedRequestOf[_largeKey(r.action, r.token, r.to, r.amount)] = id;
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

    /// @notice Sets the two routers. Only while no agent is registered (to drop a venue with an agent, remove
    /// its router from the recipients).
    function setRouters(address newRouterV2, address newRouterV1, bytes32 newRulesHash) external {
        _onlyOwner();
        require(agent == address(0), "AgentVault: rules can only get stricter while an agent is registered");
        routerV2 = newRouterV2;
        routerV1 = newRouterV1;
        emit RoutersSet(newRouterV2, newRouterV1);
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
    /// and the host that signed its birth certificate has not been revoked.
    function _onlyActiveAgent() private view {
        require(msg.sender == agent, "AgentVault: only the registered agent");
        require(!killed, "AgentVault: vault killed");
        require(!paused, "AgentVault: vault paused");
        require(block.timestamp < endsAt, "AgentVault: past end date");
        require(!registry.isRevoked(agentHost), "AgentVault: agent host revoked");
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
    function _useApprovalIfLarge(Action action, address token, address to, uint256 amount) private {
        uint120 softLimit = softLimitOf[token];
        if (softLimit == 0 || amount <= softLimit) return;
        bytes32 key = _largeKey(action, token, to, amount);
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

    function _largeKey(Action action, address token, address to, uint256 amount) private pure returns (bytes32) {
        return keccak256(abi.encode(action, token, to, amount));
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
        if (venue == Venue.V2) require(n >= 43 && (n - 20) % 23 == 0, "AgentVault: bad V2 path");
        else require(n >= 40 && n % 20 == 0, "AgentVault: bad V1 path");
        tokenIn = address(bytes20(path[0:20]));
        tokenOut = address(bytes20(path[n - 20:n]));
    }

    function _setTopUp(address token, uint120 dailyCap) private {
        require(token == address(0) || _limits[token].listed, "AgentVault: top-up token not in the rules");
        topUpToken = token;
        topUpDailyCap = dailyCap;
        emit TopUpSet(token, dailyCap);
    }

    function _setRecipient(address recipient, bool allowed) private {
        require(recipient != address(0), "AgentVault: zero recipient");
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
