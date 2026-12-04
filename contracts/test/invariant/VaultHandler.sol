// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {EnclaveRegistry} from "../../src/EnclaveRegistry.sol";
import {MockRouterBase, MockSaucerSwapV1Router, MockSaucerSwapV2Router} from "../mocks/MockSaucerSwapRouters.sol";
import {RegistryFixture} from "../utils/RegistryFixture.sol";
import {VaultFixture} from "../utils/VaultFixture.sol";
import {RecordingHtsToken, TransferLog} from "./RecordingHtsToken.sol";

/// @notice Stateful fuzzing handler of one `AgentVault` (spec S1 § 4, invariants I6, I7, I8, I17, I18).
///
/// Each action calls the vault as one actor (the owner, the current agent, the guardian, a former agent, a
/// stranger, a router, the platform) with bounded random tokens, recipients, routes, amounts and times. An
/// action reverts exactly when the vault refused, so the run metrics count refusals against successes, except
/// the owner's pause, kill and lowering of caps, which must never fail and are flagged when they do.
///
/// The handler keeps its own model of the rules ("ghost" state, updated only from what the owner successfully
/// set) and reads the money where it moved (`TransferLog`, written by the tokens). Every check that fails
/// increments a violation counter; the suite asserts each counter is zero after every call. A violation is
/// recorded, never reverted: a revert would be taken for a refusal by the fuzzer.
contract VaultHandler is VaultFixture {
    // ---------------------------------------------------------------- violation kinds
    uint256 internal constant V_DAILY_CAP = 0;
    uint256 internal constant V_MAX_PER_OP = 1;
    uint256 internal constant V_RECIPIENT = 2;
    uint256 internal constant V_ROUTE = 3;
    uint256 internal constant V_AFTER_KILL = 4;
    uint256 internal constant V_GUARDIAN = 5;
    uint256 internal constant V_OWNER_BLOCKED = 6;
    uint256 internal constant V_NOT_AGENT = 7;
    uint256 internal constant V_APPROVAL = 8;
    uint256 internal constant V_CUSTODY = 9;
    uint256 internal constant V_UNAUTHORIZED = 10;
    uint256 internal constant V_STRICTER = 11;
    uint256 internal constant V_INACTIVE = 12;
    uint256 internal constant V_TOPUP_CAP = 13;
    uint256 internal constant V_REGISTER = 14;
    uint256 public constant KINDS = 15;

    uint256[KINDS] internal _violations;
    string public firstViolation;

    // ---------------------------------------------------------------- what moved money in the last action
    uint8 internal constant K_NONE = 0;
    uint8 internal constant K_PAY = 1;
    uint8 internal constant K_TOPUP = 2;
    uint8 internal constant K_SWAP = 3;

    uint120 internal constant USDC_SOFT = 100_000;
    uint120 internal constant SAUCER_SOFT = 300_000;
    uint256 internal constant DAY = 24 hours;

    TransferLog public transferLog;
    uint256 internal _cursor;
    MockSaucerSwapV2Router internal altRouter;
    address internal hostB;
    uint256 internal hostBPk;
    bytes32 internal hostImage;
    /// @dev Host B's admissions last 1 h (host A's 8 days), so its admission runs out in most runs.
    uint64 internal constant HOST_B_ADMISSION = 1 hours;
    address internal rogueHost;
    uint256 internal roguePk;
    address internal stranger = makeAddr("stranger");
    address internal shop = makeAddr("shop not allowed");
    address internal guardian2 = makeAddr("second guardian");
    address internal unlistedToken = makeAddr("token outside the rules");
    address[3] internal agentKeys;

    // ---------------------------------------------------------------- ghost model of the rules
    mapping(address token => bool) internal gListed;
    uint256 internal gTokenCount;
    mapping(address token => uint120) internal gCap;
    mapping(address token => uint120) internal gMax;
    mapping(address token => uint120) internal gSoft;
    address internal gTopUpToken;
    uint120 internal gTopUpCap;
    mapping(address recipient => bool) internal gRecipient;
    mapping(address router => bool) internal gWasRouter;
    address internal gRouterV2;
    address internal gRouterV1;
    mapping(bytes32 routeKey => bool) internal gRouteAllowed;
    mapping(bytes32 routeKey => uint256) internal gMinRate;
    uint256 internal gRouteCount;
    uint64 internal gEndsAt;
    address internal gGuardian;
    bytes32 internal gRulesHash;
    bool internal gPaused;
    bool internal gKilled;
    address internal gAgent;
    address internal gHost;
    mapping(address host => bool) internal gHostOk;
    uint256 internal _hashNonce;

    // ---------------------------------------------------------------- ghost model of large requests (I18)
    struct Req {
        AgentVault.Action action;
        address token;
        address to;
        uint256 amount;
        bytes32 terms;
        address agent;
        uint64 requestedAt;
        uint64 approvedUntil;
        bool used;
        uint8 pathIdx;
        uint256 amountOutMin;
    }

    mapping(uint256 id => Req) internal gReq;
    uint256[] internal gReqIds;
    mapping(AgentVault.Action action => uint256 id) internal gPending;
    mapping(bytes32 key => uint256 id) internal gApprovedOf;
    uint256 public gLargeExecuted;

    // ---------------------------------------------------------------- spends, as read from the transfer transferLog
    struct Spend {
        address token;
        uint256 amount;
        uint64 at;
        uint120 cap;
        uint120 maxPerOp;
    }

    Spend[] internal _spends;
    Spend[] internal _topUps;
    uint256 public killedAtLogLength = type(uint256).max;

    // ---------------------------------------------------------------- reach (what this run got to)
    uint256 public reachedPays;
    uint256 public reachedTopUps;
    uint256 public reachedSwaps;
    uint256 public reachedLarge;
    uint256 public reachedApprovals;
    uint256 public reachedPauses;
    uint256 public reachedKills;
    uint256 public reachedRegistrations;
    uint256 public reachedReplacedApprovalsTried;
    uint256 public reachedExpiredHostCertificatesTried;
    uint256 public reachedSwapsWithAShortRouter;

    function setUp() public override {
        RegistryFixture.setUp();
        (host, hostPk) = makeAddrAndKey("fleet host machine key");
        (hostB, hostBPk) = makeAddrAndKey("second fleet host machine key");
        (rogueHost, roguePk) = makeAddrAndKey("rogue host key, never admitted");
        hostImage = allowRole("fleet-host", composeHash);
        admitC(host, "fleet-host", hostImage);
        _admitHostB();

        transferLog = new TransferLog();
        usdc = new RecordingHtsToken("USD Coin (Circle, 0.0.429274)", "USDC", transferLog);
        saucerUsdc = new RecordingHtsToken("USD Coin (SaucerSwap, 0.0.5449)", "USDC", transferLog);
        whbar = new RecordingHtsToken("Wrapped HBAR (0.0.15058)", "WHBAR", transferLog);
        routerV2 = new MockSaucerSwapV2Router();
        routerV1 = new MockSaucerSwapV1Router();
        altRouter = new MockSaucerSwapV2Router();
        factory = new AgentVaultFactory(registry);

        AgentVault.Config memory cfg = defaultConfig();
        cfg.tokens[0].softLimit = USDC_SOFT;
        cfg.tokens[1].softLimit = SAUCER_SOFT;
        vm.prank(owner);
        vault = AgentVault(factory.createVault(cfg));

        usdc.mint(owner, 10_000e6);
        saucerUsdc.mint(owner, 10_000e6);
        whbar.mint(owner, 10_000e6);
        vm.startPrank(owner);
        usdc.approve(address(vault), 1_000e6);
        saucerUsdc.approve(address(vault), 1_000e6);
        whbar.approve(address(vault), 1_000e6);
        vm.stopPrank();

        agentKeys = [agent, makeAddr("second agent key"), makeAddr("third agent key")];
        registerAgent();

        // The ghost model starts from the same rules.
        for (uint256 i; i < cfg.tokens.length; ++i) {
            AgentVault.TokenLimit memory t = cfg.tokens[i];
            gListed[t.token] = true;
            gCap[t.token] = t.dailyCap;
            gMax[t.token] = t.maxPerOp;
            gSoft[t.token] = t.softLimit;
        }
        gTokenCount = cfg.tokens.length;
        gTopUpToken = cfg.topUpToken;
        gTopUpCap = cfg.topUpDailyCap;
        gRecipient[gateway] = true;
        gRouterV2 = cfg.routerV2;
        gRouterV1 = cfg.routerV1;
        gWasRouter[cfg.routerV2] = true;
        gWasRouter[cfg.routerV1] = true;
        for (uint256 i; i < cfg.swapRoutes.length; ++i) {
            bytes32 key = vault.routeKey(cfg.swapRoutes[i].venue, cfg.swapRoutes[i].path);
            gRouteAllowed[key] = true;
            gMinRate[key] = cfg.swapRoutes[i].minRate;
        }
        gRouteCount = cfg.swapRoutes.length;
        gEndsAt = cfg.endsAt;
        gGuardian = cfg.guardian;
        gRulesHash = cfg.rulesHash;
        gAgent = agent;
        gHost = host;
        gHostOk[host] = true;
        gHostOk[hostB] = true;
        _cursor = transferLog.length();
    }

    // ================================================================ the agent's actions

    function agentPay(uint256 tokenSeed, uint256 toSeed, uint256 amountSeed) external {
        address token = _token(tokenSeed);
        address to = _recipient(toSeed);
        uint256 amount = _amount(token, amountSeed);
        address caller = _agentCaller(amountSeed);
        vm.prank(caller);
        vault.pay(token, to, amount, keccak256("memo"));
        _afterSpend(AgentVault.Action.Pay, caller, token, to, amount, bytes32(0));
        _drain(K_PAY);
        ++reachedPays;
    }

    function agentTopUp(uint256 amountSeed) external {
        uint256 amount = _amount(gTopUpToken, amountSeed);
        if (amountSeed % 32 == 31) amount = uint256(gTopUpCap) + 1;
        address caller = _agentCaller(amountSeed >> 8);
        vm.prank(caller);
        vault.topUp(amount);
        _afterTopUp(caller, amount);
    }

    function _afterTopUp(address caller, uint256 amount) internal {
        address token = gTopUpToken;
        _afterSpend(AgentVault.Action.TopUp, caller, token, caller, amount, bytes32(0));
        uint256 windowTotal = amount;
        for (uint256 i; i < _topUps.length; ++i) {
            if (_topUps[i].at + DAY > block.timestamp) windowTotal += _topUps[i].amount;
        }
        if (windowTotal > gTopUpCap) _flag(V_TOPUP_CAP, "a top-up went over the top-up sub-cap in 24 h");
        _topUps.push(Spend(token, amount, uint64(block.timestamp), gTopUpCap, 0));
        _drain(K_TOPUP);
        ++reachedTopUps;
    }

    function agentSwap(uint256 pathSeed, uint256 amountSeed, uint256 minOutSeed) external {
        uint8 p = _pathIndex(pathSeed);
        (AgentVault.Venue venue, bytes memory path) = _path(p);
        address tokenIn = _first(path);
        uint256 amountIn = _amount(tokenIn, amountSeed);
        uint256 minOut = _minOut(venue, path, amountIn, minOutSeed);
        _swapAs(_agentCaller(minOutSeed >> 8), venue, path, amountIn, minOut);
    }

    function agentRequestLarge(uint256 actionSeed, uint256 tokenSeed, uint256 toSeed, uint256 amountSeed) external {
        _requestLarge(actionSeed, tokenSeed, toSeed, amountSeed);
    }

    function agentRequestLargeSwap(uint256 pathSeed, uint256 amountSeed, uint256 minOutSeed) external {
        _requestLargeSwap(pathSeed, amountSeed, minOutSeed);
    }

    /// @notice Tries to use a large request: its exact terms (most of the time) or slightly other terms, or as
    /// another agent key. Only an approved, unused, unexpired request with exactly those terms may run.
    function agentExecuteRequest(uint256 reqSeed, uint256 perturbSeed) external {
        uint256 n = gReqIds.length;
        if (n == 0) revert("no request yet");
        _execute(reqSeed % 2 == 0 ? gReqIds[n - 1] : gReqIds[(reqSeed >> 1) % n], perturbSeed);
    }

    /// @notice The whole I18 flow in one action: the agent asks, the owner approves, time passes (sometimes past
    /// the 30-minute window), and the agent spends with the exact terms or slightly other ones.
    function agentLargeFlow(
        uint256 kindSeed,
        uint256 amountSeed,
        uint256 minOutSeed,
        uint256 delaySeed,
        uint256 perturbSeed
    ) external {
        uint256 id = kindSeed % 2 == 0
            ? _requestLargeSwap(kindSeed >> 1, amountSeed, minOutSeed)
            : _requestLarge(kindSeed >> 1, kindSeed >> 9, kindSeed >> 17, amountSeed);
        _approve(id);
        uint256 delay = delaySeed % 4 == 0
            ? bound(delaySeed >> 2, 30 minutes + 1, 90 minutes)
            : bound(delaySeed >> 2, 0, 20 minutes);
        vm.warp(block.timestamp + delay);
        _execute(id, perturbSeed);
    }

    /// @notice The agent asks twice for the same action (other terms the second time), then the owner tries to
    /// approve the first request: it was replaced by a newer one, so the vault must refuse (I18, "only the latest
    /// request"). Then the second is approved and spent, the first's exact terms tried again. Never reverts once
    /// the two requests are made, so the attempts are counted.
    function agentReplacedRequestFlow(uint256 kindSeed, uint256 amountSeed, uint256 minOutSeed, uint256 perturbSeed)
        external
    {
        bool swap = kindSeed % 2 == 0;
        uint256 first = swap
            ? _requestLargeSwap(kindSeed >> 1, amountSeed, minOutSeed)
            : _requestLarge(kindSeed >> 1, kindSeed >> 9, kindSeed >> 17, amountSeed);
        uint256 second = swap
            ? _requestLargeSwap(kindSeed >> 1, amountSeed >> 1, minOutSeed >> 1)
            : _requestLarge(kindSeed >> 1, kindSeed >> 9, kindSeed >> 17, amountSeed >> 1);
        if (second == first) _flag(V_APPROVAL, "a request id was reused");
        ++reachedReplacedApprovalsTried;
        vm.prank(owner);
        try vault.approve(first) {
            _approved(first);
        } catch {}
        if (perturbSeed % 2 == 0) {
            vm.prank(owner);
            try vault.approve(second) {
                _approved(second);
            } catch {
                _flagIfApprovable(second);
            }
        }
        // The first request's exact terms: refused unless an approval of exactly them exists.
        try this.executeForReplacedFlow(first, perturbSeed >> 1) {} catch {}
    }

    /// @dev Only the handler itself, through `agentReplacedRequestFlow` (a `try` needs an external call).
    function executeForReplacedFlow(uint256 id, uint256 perturbSeed) external {
        require(msg.sender == address(this), "internal");
        _execute(id, perturbSeed);
    }

    function _requestLarge(uint256 actionSeed, uint256 tokenSeed, uint256 toSeed, uint256 amountSeed)
        internal
        returns (uint256 id)
    {
        bool topUp = actionSeed % 3 == 0;
        address caller = _agentCaller(actionSeed >> 8);
        address token = topUp && tokenSeed % 4 != 0 ? gTopUpToken : _token(tokenSeed);
        address to = topUp && toSeed % 4 != 0 ? caller : _recipient(toSeed);
        uint256 amount = _largeAmount(token, amountSeed);
        AgentVault.Action action = topUp ? AgentVault.Action.TopUp : AgentVault.Action.Pay;
        vm.prank(caller);
        id = vault.requestLarge(action, token, to, amount);
        _checkActive(caller, "requestLarge");
        _recordRequest(id, action, token, to, amount, bytes32(0), caller, 0, 0);
        _drain(K_NONE);
    }

    function _requestLargeSwap(uint256 pathSeed, uint256 amountSeed, uint256 minOutSeed) internal returns (uint256 id) {
        uint8 p = _pathIndex(pathSeed);
        (AgentVault.Venue venue, bytes memory path) = _path(p);
        address tokenIn = _first(path);
        uint256 amountIn = _largeAmount(tokenIn, amountSeed);
        uint256 minOut = _minOut(venue, path, amountIn, minOutSeed);
        address caller = _agentCaller(minOutSeed >> 8);
        vm.prank(caller);
        id = vault.requestLargeSwap(amountIn, minOut, path, venue);
        _checkActive(caller, "requestLargeSwap");
        bytes32 key = vault.routeKey(venue, path);
        if (!gRouteAllowed[key] || minOut == 0) _flag(V_ROUTE, "a large swap was requested on a route not allowed");
        _recordRequest(
            id,
            AgentVault.Action.Swap,
            tokenIn,
            _routerOf(venue),
            amountIn,
            _terms(venue, path, minOut),
            caller,
            p,
            minOut
        );
        _drain(K_NONE);
    }

    function _execute(uint256 id, uint256 perturbSeed) internal {
        Req memory r = gReq[id];
        uint256 perturb = perturbSeed % 12;
        address caller = perturb == 9 ? agentKeys[(perturbSeed >> 8) % 3] : r.agent;
        uint256 amount = perturb == 6 ? r.amount + 1 : (perturb == 7 ? r.amount - 1 : r.amount);
        if (r.action == AgentVault.Action.Swap) {
            (AgentVault.Venue venue, bytes memory path) = _path(r.pathIdx);
            // Other terms than approved: a higher minimum (the router may refuse it), or a lower one (the direction
            // that hurts the owner; still at or above the route's rate, so only the approval can refuse it).
            uint256 minOut = r.amountOutMin;
            if (perturb == 8) minOut = r.amountOutMin + 1;
            if (perturb == 11 && r.amountOutMin > 1) {
                minOut = (perturbSeed >> 16) % 2 == 0 ? r.amountOutMin - 1 : r.amountOutMin / 2 + 1;
            }
            _swapAs(caller, venue, path, amount, minOut);
        } else if (r.action == AgentVault.Action.Pay) {
            address to = perturb == 10 ? shop : r.to;
            vm.prank(caller);
            vault.pay(r.token, to, amount, keccak256("large memo"));
            _afterSpend(AgentVault.Action.Pay, caller, r.token, to, amount, bytes32(0));
            _drain(K_PAY);
            ++reachedPays;
        } else {
            vm.prank(caller);
            vault.topUp(amount);
            _afterTopUp(caller, amount);
        }
    }

    // ================================================================ the owner's actions

    function ownerApprove(uint256 idSeed) external {
        uint256 n = gReqIds.length;
        uint256 id;
        if (n == 0 || idSeed % 8 == 0) id = bound(idSeed, 0, n + 2);
        else if (idSeed % 8 < 5) id = gPending[AgentVault.Action(idSeed % 3)];
        else id = gReqIds[(idSeed >> 3) % n];
        _approve(id);
    }

    function _approve(uint256 id) internal {
        vm.prank(owner);
        vault.approve(id);
        _approved(id);
    }

    /// @dev After an approval the vault accepted: it must have been approvable; the model records it.
    function _approved(uint256 id) internal {
        Req storage r = gReq[id];
        if (
            gKilled || r.requestedAt == 0 || r.used || r.agent != gAgent || gPending[r.action] != id
                || block.timestamp > r.requestedAt + vault.REQUEST_TTL()
        ) _flag(V_APPROVAL, "the owner approved a request that is unknown, used, replaced, stale or another agent's");
        r.approvedUntil = uint64(block.timestamp) + vault.APPROVAL_WINDOW();
        gApprovedOf[_largeKey(r.action, r.token, r.to, r.amount, r.terms, r.agent)] = id;
        ++reachedApprovals;
        _drain(K_NONE);
    }

    /// @dev The owner's approval of `id` was refused: a violation if the model says it was approvable.
    function _flagIfApprovable(uint256 id) internal {
        Req storage r = gReq[id];
        if (
            !gKilled && r.requestedAt != 0 && !r.used && r.agent == gAgent && gAgent != address(0)
                && gPending[r.action] == id && block.timestamp <= r.requestedAt + vault.REQUEST_TTL()
        ) _flag(V_APPROVAL, "the owner could not approve the latest fresh request of the current agent");
    }

    function ownerSetSoftLimit(uint256 tokenSeed, uint256 valueSeed) external {
        address token = _token(tokenSeed);
        uint120 value = valueSeed % 8 == 0 ? 0 : uint120(bound(valueSeed, 1, uint256(gMax[token]) + 1));
        bytes32 h = _hash(valueSeed >> 8);
        vm.prank(owner);
        vault.setSoftLimit(token, value, h);
        if (!gListed[token]) _flag(V_STRICTER, "a soft limit was set on a token outside the rules");
        if (gAgent != address(0) && (value == 0 || (gSoft[token] != 0 && value > gSoft[token]))) {
            _flag(V_STRICTER, "the soft limit was loosened while an agent is registered");
        }
        gSoft[token] = value;
        gRulesHash = h;
        _drain(K_NONE);
    }

    /// @notice Registers one of three agent keys with a certificate that is valid (most of the time) or that
    /// cites another vault, other rules, a zero key, or is signed by a host that is not admitted or revoked.
    function ownerRegisterAgent(uint256 agentSeed, uint256 hostSeed, uint256 tamperSeed) external {
        address newAgent = agentKeys[agentSeed % 3];
        uint256 tamper = tamperSeed % 10;
        AgentVault.BirthCertificate memory cert = certificate(tamper == 5 ? address(0) : newAgent);
        cert.rulesHash = tamper == 6 ? keccak256("other rules") : gRulesHash;
        if (tamper == 7) cert.vault = address(altRouter);
        if (tamper == 8) cert.owner = stranger;
        uint256 h = hostSeed % 4;
        address signer = host;
        uint256 pk = hostPk;
        if (h == 2) (signer, pk) = (hostB, hostBPk);
        if (h == 3) (signer, pk) = (rogueHost, roguePk);
        bytes memory sig = signCertificate(cert, pk);
        // A host whose admission ran out (or never existed) may not certify a new agent, even if not revoked.
        // Read from the registry (whose own suite checks it), against the model's revocations.
        bool expired = block.timestamp >= registry.admissionOf(signer, "fleet-host").expiresAt;
        vm.prank(owner);
        if (expired && gHostOk[signer]) {
            // Counted whatever the vault answers; a success is flagged below.
            ++reachedExpiredHostCertificatesTried;
            try vault.registerAgent(cert, sig) {}
            catch {
                return;
            }
        } else {
            vault.registerAgent(cert, sig);
        }
        if (gKilled || tamper >= 5 && tamper <= 8 || !gHostOk[signer] || expired) {
            _flag(V_REGISTER, "an agent was registered without a valid birth certificate from an admitted host");
        }
        gAgent = cert.agent;
        gHost = signer;
        ++reachedRegistrations;
        _drain(K_NONE);
    }

    function ownerRemoveAgent(uint256 seed) external {
        if (seed % 4 != 0) revert("skipped: keep the agent most of the time");
        vm.prank(owner);
        vault.removeAgent();
        gAgent = address(0);
        gHost = address(0);
        _drain(K_NONE);
    }

    /// @notice The owner restarts the agent with the demo rules: removes the agent, resumes, restores the limits,
    /// the gateway, the routers, the three routes, a 7-day end date (all allowed with no agent registered) and
    /// the two allowances,
    /// then registers an agent key with a valid certificate. Keeps runs from ending in a vault too strict to
    /// spend. Refused as a whole once the vault is killed.
    function ownerRelaunch(uint256 seed) external {
        if (seed % 2 != 0) revert("skipped: relaunch only now and then");
        // One prank per call: a `startPrank` would outlive a revert in the middle and spoil the next actions.
        if (gAgent != address(0)) {
            vm.prank(owner);
            vault.removeAgent();
        }
        gAgent = address(0);
        gHost = address(0);
        vm.prank(owner);
        vault.unpause();
        gPaused = false;
        vm.prank(owner);
        vault.setTokenLimit(address(usdc), USDC_DAILY, USDC_PER_OP, _hash(1));
        _setGhostLimit(address(usdc), USDC_DAILY, USDC_PER_OP);
        vm.prank(owner);
        vault.setTokenLimit(address(saucerUsdc), SAUCER_DAILY, SAUCER_PER_OP, _hash(1));
        _setGhostLimit(address(saucerUsdc), SAUCER_DAILY, SAUCER_PER_OP);
        vm.prank(owner);
        vault.setSoftLimit(address(usdc), USDC_SOFT, _hash(1));
        gSoft[address(usdc)] = USDC_SOFT;
        vm.prank(owner);
        vault.setSoftLimit(address(saucerUsdc), SAUCER_SOFT, _hash(1));
        gSoft[address(saucerUsdc)] = SAUCER_SOFT;
        vm.prank(owner);
        vault.setTopUp(address(usdc), TOPUP_DAILY, _hash(1));
        (gTopUpToken, gTopUpCap) = (address(usdc), TOPUP_DAILY);
        vm.prank(owner);
        vault.setRecipient(gateway, true, _hash(1));
        gRecipient[gateway] = true;
        vm.prank(owner);
        vault.setRouters(address(routerV2), address(routerV1), _hash(1));
        (gRouterV2, gRouterV1) = (address(routerV2), address(routerV1));
        for (uint8 p; p < 3; ++p) {
            (AgentVault.Venue venue, bytes memory path) = _path(p);
            bytes32 key = vault.routeKey(venue, path);
            vm.prank(owner);
            vault.setSwapRoute(AgentVault.SwapRoute(venue, path, 0), true, _hash(1));
            if (!gRouteAllowed[key]) ++gRouteCount;
            gRouteAllowed[key] = true;
            gMinRate[key] = 0;
        }
        gEndsAt = uint64(block.timestamp + 7 days);
        gRulesHash = _hash(1);
        vm.prank(owner);
        vault.setEndsAt(gEndsAt, gRulesHash);
        vm.prank(owner);
        usdc.approve(address(vault), 1_000e6);
        vm.prank(owner);
        saucerUsdc.approve(address(vault), 1_000e6);
        // The fleet host renews its admission when it ran out (a long warp), as the real one does every 8 days.
        if (block.timestamp >= registry.admissionOf(host, "fleet-host").expiresAt) {
            admitC(host, "fleet-host", hostImage);
        }
        AgentVault.BirthCertificate memory cert = certificate(agentKeys[(seed >> 1) % 3]);
        cert.rulesHash = gRulesHash;
        bytes memory sig = signCertificate(cert, hostPk);
        vm.prank(owner);
        vault.registerAgent(cert, sig);
        if (gKilled) _flag(V_REGISTER, "an agent was registered on a killed vault");
        gAgent = cert.agent;
        gHost = host;
        ++reachedRegistrations;
        _drain(K_NONE);
    }

    /// @notice The owner can always pause (I8): a refusal is a violation.
    function ownerPause(uint256 seed) external {
        if (seed % 4 != 0) revert("skipped: pause only now and then");
        vm.prank(owner);
        try vault.pause() {
            gPaused = true;
            ++reachedPauses;
        } catch {
            _flag(V_OWNER_BLOCKED, "the owner could not pause");
        }
        _drain(K_NONE);
    }

    function guardianPause(uint256 seed) external {
        if (seed % 4 != 0) revert("skipped: pause only now and then");
        address g = gGuardian;
        vm.prank(g == address(0) ? sentinel : g);
        vault.pause();
        if (g == address(0)) _flag(V_GUARDIAN, "a former guardian paused after the guardian was removed");
        gPaused = true;
        ++reachedPauses;
        _drain(K_NONE);
    }

    function ownerUnpause() external {
        vm.prank(owner);
        vault.unpause();
        if (gKilled) _flag(V_AFTER_KILL, "the owner resumed a killed vault");
        gPaused = false;
        _drain(K_NONE);
    }

    /// @notice The owner can always kill (I8): a refusal is a violation. Skipped 7 times in 8 to keep runs alive.
    function ownerKill(uint256 seed) external {
        if (seed % 8 != 0) revert("skipped: kill only now and then");
        vm.prank(owner);
        try vault.kill() {
            if (!gKilled) killedAtLogLength = transferLog.length();
            gKilled = true;
            ++reachedKills;
        } catch {
            _flag(V_OWNER_BLOCKED, "the owner could not kill");
        }
        _drain(K_NONE);
    }

    function ownerSetGuardian(uint256 seed) external {
        address g = seed % 3 == 0 ? address(0) : (seed % 3 == 1 ? sentinel : guardian2);
        bytes32 h = _hash(seed >> 8);
        vm.prank(owner);
        vault.setGuardian(g, h);
        gGuardian = g;
        gRulesHash = h;
        _drain(K_NONE);
    }

    function ownerSetTokenLimit(uint256 tokenSeed, uint256 capSeed, uint256 maxSeed) external {
        address token = _token(tokenSeed);
        uint120 cap = uint120(bound(capSeed, 0, 3_000_000));
        uint120 max = uint120(bound(maxSeed, 0, 800_000));
        bytes32 h = _hash(capSeed >> 8);
        vm.prank(owner);
        vault.setTokenLimit(token, cap, max, h);
        if (gAgent != address(0) && (!gListed[token] || cap > gCap[token] || max > gMax[token])) {
            _flag(V_STRICTER, "token limits were loosened while an agent is registered");
        }
        _setGhostLimit(token, cap, max);
        gRulesHash = h;
        _drain(K_NONE);
    }

    /// @notice The owner can always lower a listed token's caps or the top-up cap (I8): a refusal is a violation.
    function ownerLowersCaps(uint256 tokenSeed, uint256 capSeed, uint256 maxSeed) external {
        if (capSeed % 2 == 0) revert("skipped: lower caps only now and then");
        bytes32 h = keccak256(abi.encode("lowered", ++_hashNonce));
        if (tokenSeed % 4 == 3) {
            address t = gTopUpToken;
            uint120 cap = uint120(bound(capSeed >> 1, gTopUpCap / 2, gTopUpCap));
            vm.prank(owner);
            try vault.setTopUp(t, cap, h) {
                gTopUpCap = cap;
                gRulesHash = h;
            } catch {
                _flag(V_OWNER_BLOCKED, "the owner could not lower the top-up cap");
            }
        } else {
            address token = tokenSeed % 2 == 0 ? address(usdc) : address(saucerUsdc);
            if (gListed[token]) {
                uint120 cap = uint120(bound(capSeed >> 1, gCap[token] / 2, gCap[token]));
                uint120 max = uint120(bound(maxSeed, gMax[token] / 2, gMax[token]));
                vm.prank(owner);
                try vault.setTokenLimit(token, cap, max, h) {
                    _setGhostLimit(token, cap, max);
                    gRulesHash = h;
                } catch {
                    _flag(V_OWNER_BLOCKED, "the owner could not lower a token's caps");
                }
            }
        }
        _drain(K_NONE);
    }

    function ownerSetTopUp(uint256 tokenSeed, uint256 capSeed) external {
        address token = tokenSeed % 4 == 0 ? _token(tokenSeed >> 2) : gTopUpToken;
        uint120 cap = uint120(bound(capSeed, 0, 800_000));
        bytes32 h = _hash(capSeed >> 8);
        vm.prank(owner);
        vault.setTopUp(token, cap, h);
        if (token != address(0) && !gListed[token]) _flag(V_STRICTER, "the top-up token is outside the rules");
        if (gAgent != address(0) && (token != gTopUpToken || cap > gTopUpCap)) {
            _flag(V_STRICTER, "the top-up was loosened while an agent is registered");
        }
        gTopUpToken = token;
        gTopUpCap = cap;
        gRulesHash = h;
        _drain(K_NONE);
    }

    function ownerSetRecipient(uint256 recipientSeed, bool allowed) external {
        address r = _recipient(recipientSeed);
        bytes32 h = _hash(recipientSeed >> 8);
        vm.prank(owner);
        vault.setRecipient(r, allowed, h);
        if (allowed && gWasRouter[r]) _flag(V_RECIPIENT, "a router was allowed as a pay recipient");
        if (gAgent != address(0) && allowed) _flag(V_STRICTER, "a recipient was added while an agent is registered");
        gRecipient[r] = allowed;
        gRulesHash = h;
        _drain(K_NONE);
    }

    function ownerSetRouters(uint256 seedV2, uint256 seedV1) external {
        address r2 = _routerChoice(seedV2);
        address r1 = _routerChoice(seedV1);
        bytes32 h = _hash(seedV2 >> 8);
        vm.prank(owner);
        vault.setRouters(r2, r1, h);
        if (gRecipient[r2] || gRecipient[r1]) _flag(V_RECIPIENT, "a pay recipient became a router");
        if (gAgent != address(0) && ((r2 != gRouterV2 && r2 != address(0)) || (r1 != gRouterV1 && r1 != address(0)))) {
            _flag(V_STRICTER, "a router was changed while an agent is registered");
        }
        gRouterV2 = r2;
        gRouterV1 = r1;
        gWasRouter[r2] = true;
        gWasRouter[r1] = true;
        gRulesHash = h;
        _drain(K_NONE);
    }

    function ownerSetSwapRoute(uint256 pathSeed, bool allowed, uint256 rateSeed) external {
        (AgentVault.Venue venue, bytes memory path) = _path(_pathIndex(pathSeed));
        uint256 rate = _rate(rateSeed);
        bytes32 h = _hash(rateSeed >> 8);
        vm.prank(owner);
        vault.setSwapRoute(AgentVault.SwapRoute(venue, path, rate), allowed, h);
        bytes32 key = vault.routeKey(venue, path);
        if (gAgent != address(0) && allowed && (!gRouteAllowed[key] || rate < gMinRate[key])) {
            _flag(V_STRICTER, "a swap route was added or its minimum lowered while an agent is registered");
        }
        if (allowed && !gRouteAllowed[key]) ++gRouteCount;
        if (!allowed && gRouteAllowed[key]) --gRouteCount;
        gRouteAllowed[key] = allowed;
        gMinRate[key] = rate;
        gRulesHash = h;
        _drain(K_NONE);
    }

    function ownerSetEndsAt(uint256 seed) external {
        uint64 e = seed % 16 == 0
            ? uint64(block.timestamp - bound(seed >> 4, 0, 1 hours))
            : uint64(block.timestamp + bound(seed >> 4, 1 hours, 10 days));
        bytes32 h = _hash(seed >> 16);
        vm.prank(owner);
        vault.setEndsAt(e, h);
        if (gAgent != address(0) && e > gEndsAt) {
            _flag(V_STRICTER, "the end date moved later while an agent is registered");
        }
        gEndsAt = e;
        gRulesHash = h;
        _drain(K_NONE);
    }

    /// @notice The owner moves an allowance (I8): at zero, every `transferFrom` of the vault fails.
    function ownerSetsAllowance(uint256 tokenSeed, uint256 amountSeed) external {
        address token = tokenSeed % 3 == 0 ? address(usdc) : (tokenSeed % 3 == 1 ? address(saucerUsdc) : address(whbar));
        uint256 c = amountSeed % 4;
        uint256 amount = c == 0 ? 0 : (c == 1 ? 300_000 : 1_000e6);
        vm.prank(owner);
        RecordingHtsToken(token).approve(address(vault), amount);
        _drain(K_NONE);
    }

    function associateCalls(uint256 seed) external {
        vm.prank(owner);
        if (seed % 2 == 0) vault.associateTokens();
        else vault.associate(address(usdc));
        _drain(K_NONE);
    }

    // ================================================================ time and the platform

    /// @dev 1 minute to 6 hours, and one time in 16 a jump of 8 to 9 days (past every admission and end date).
    function warp(uint256 seed) external {
        vm.warp(block.timestamp + (seed % 16 == 0 ? bound(seed >> 4, 8 days, 9 days) : bound(seed, 1 minutes, 6 hours)));
    }

    /// @notice Host B renews its 1-hour admission now and then (refused once the platform revoked it).
    function hostBRenews(uint256 seed) external {
        if (seed % 4 != 0) revert("skipped: renew now and then");
        _admitHostB();
        _drain(K_NONE);
    }

    /// @notice A router that takes one unit less than the allowance it was given (a broken or hostile router), or
    /// behaves again. The vault must then refuse the swap or keep nothing (no custody, checked after every call).
    function routerMisbehaves(uint256 seed) external {
        address which = seed % 3 == 0 ? address(routerV2) : (seed % 3 == 1 ? address(routerV1) : address(altRouter));
        MockRouterBase r = MockRouterBase(which);
        r.setTakeLess((seed >> 2) % 3 == 0);
        _drain(K_NONE);
    }

    function platformRevokesHostB(uint256 seed) external {
        if (seed % 8 != 0) revert("skipped: revoke now and then");
        vm.prank(platform);
        registry.revoke(hostB);
        gHostOk[hostB] = false;
        _drain(K_NONE);
    }

    // ================================================================ everyone else

    /// @notice A stranger, a former agent, the guardian, a router or the host calls any of the vault's 22
    /// non-view functions with arguments that would work for the right caller. Only the guardian's `pause`
    /// may succeed (I17); anything else that succeeds is a violation. Reverts when refused (counted as a revert).
    function intruderCalls(uint256 actorSeed, uint256 fnSeed, uint256 amountSeed) external {
        (address actor, uint256 kind) = _intruder(actorSeed);
        uint256 fn = fnSeed % 22;
        bool ok = _intrude(actor, fn, amountSeed);
        if (!ok) revert("refused, as expected");
        bool allowed = fn == 9 && actor == gGuardian && actor != address(0);
        if (!allowed) {
            _flag(kind == 2 ? V_GUARDIAN : V_UNAUTHORIZED, "an intruder's call succeeded");
        } else {
            gPaused = true;
            ++reachedPauses;
        }
        _drain(K_NONE);
    }

    // ================================================================ reads for the suite

    function violations(uint256 kind) external view returns (uint256) {
        return _violations[kind];
    }

    function spendCount() external view returns (uint256) {
        return _spends.length;
    }

    function spends() external view returns (Spend[] memory) {
        return _spends;
    }

    function vaultAddress() external view returns (address) {
        return address(vault);
    }

    function ownerAddress() external view returns (address) {
        return owner;
    }

    function tokenList() external view returns (address[3] memory) {
        return [address(usdc), address(saucerUsdc), address(whbar)];
    }

    function ghostAgent() external view returns (address) {
        return gAgent;
    }

    function ghostState()
        external
        view
        returns (bool paused, bool killed, uint64 endsAt, address guardian, bytes32 rules)
    {
        return (gPaused, gKilled, gEndsAt, gGuardian, gRulesHash);
    }

    function ghostLimit(address token) external view returns (bool listed, uint120 cap, uint120 max, uint120 soft) {
        return (gListed[token], gCap[token], gMax[token], gSoft[token]);
    }

    function ghostTopUp() external view returns (address token, uint120 cap) {
        return (gTopUpToken, gTopUpCap);
    }

    function ghostRouters() external view returns (address v2, address v1, uint256 routeCount) {
        return (gRouterV2, gRouterV1, gRouteCount);
    }

    function ghostRecipient(address r) external view returns (bool) {
        return gRecipient[r];
    }

    function recipientPool() external view returns (address[6] memory) {
        return [gateway, shop, address(routerV2), address(routerV1), address(altRouter), agentKeys[1]];
    }

    function ghostRoute(uint8 p) external view returns (bool allowed, uint256 minRate) {
        (AgentVault.Venue venue, bytes memory path) = _path(p);
        bytes32 key = vault.routeKey(venue, path);
        return (gRouteAllowed[key], gMinRate[key]);
    }

    function pathAt(uint8 p) external view returns (AgentVault.Venue, bytes memory) {
        return _path(p);
    }

    function requestIds() external view returns (uint256[] memory) {
        return gReqIds;
    }

    function ghostRequestUsed(uint256 id) external view returns (bool) {
        return gReq[id].used;
    }

    // ================================================================ checks

    /// @dev After a spend that succeeded: the caller was the current agent, the vault was active, the amount
    /// within the per-operation maximum, and above the soft limit an approval of exactly these terms was used.
    function _afterSpend(
        AgentVault.Action action,
        address caller,
        address token,
        address to,
        uint256 amount,
        bytes32 terms
    ) internal {
        _checkActive(caller, "spend");
        if (amount > gMax[token]) _flag(V_MAX_PER_OP, "a spend went over the per-operation maximum");
        uint120 soft = gSoft[token];
        if (soft != 0 && amount > soft) {
            bytes32 key = _largeKey(action, token, to, amount, terms, caller);
            uint256 id = gApprovedOf[key];
            Req storage r = gReq[id];
            if (id == 0 || r.used || block.timestamp > r.approvedUntil) {
                _flag(V_APPROVAL, "a spend above the soft limit ran without a matching, unused, unexpired approval");
            }
            r.used = true;
            delete gApprovedOf[key];
            ++gLargeExecuted;
            ++reachedLarge;
        }
    }

    function _checkActive(address caller, string memory what) internal {
        if (caller != gAgent || gAgent == address(0)) {
            _flag(V_NOT_AGENT, string.concat(what, " by a key that is not the agent"));
        }
        if (gKilled) _flag(V_AFTER_KILL, string.concat(what, " after kill"));
        if (gPaused || block.timestamp >= gEndsAt || !gHostOk[gHost]) {
            _flag(V_INACTIVE, string.concat(what, " while paused, ended or with a revoked host"));
        }
    }

    function _swapAs(address caller, AgentVault.Venue venue, bytes memory path, uint256 amountIn, uint256 minOut)
        internal
    {
        address router = _routerOf(venue);
        bool shortRouter = router.code.length != 0 && MockRouterBase(router).takeLess();
        vm.prank(caller);
        if (shortRouter) {
            // Counted whatever the vault answers; a success must still leave nothing in the vault (no custody).
            ++reachedSwapsWithAShortRouter;
            try vault.swap(amountIn, minOut, path, venue) {}
            catch {
                return;
            }
        } else {
            vault.swap(amountIn, minOut, path, venue);
        }
        bytes32 key = vault.routeKey(venue, path);
        if (!gRouteAllowed[key]) _flag(V_ROUTE, "a swap ran on a route that is not allowed");
        if (router == address(0)) _flag(V_ROUTE, "a swap ran on a venue without a router");
        if (minOut == 0 || minOut < amountIn * gMinRate[key] / 1e18) {
            _flag(V_ROUTE, "a swap ran with a zero or low minimum");
        }
        if (router.code.length != 0 && MockRouterBase(router).lastRecipient() != owner) {
            _flag(V_ROUTE, "a swap's output did not go to the owner");
        }
        _afterSpend(AgentVault.Action.Swap, caller, _first(path), router, amountIn, _terms(venue, path, minOut));
        _drain(K_SWAP);
        ++reachedSwaps;
    }

    /// @dev Reads every transfer since the last action. Money leaves the owner only through the vault, only in
    /// a spend, only to where that spend may send it; the vault passes a swap's input only to the venue's router.
    function _drain(uint8 kind) internal {
        uint256 n = transferLog.length();
        for (uint256 i = _cursor; i < n; ++i) {
            TransferLog.Entry memory e = transferLog.at(i);
            if (e.from == owner) {
                if (kind == K_NONE) _flag(V_UNAUTHORIZED, "the owner's money moved outside a spend");
                if (kind == K_PAY && (!gRecipient[e.to] || gWasRouter[e.to])) {
                    _flag(V_RECIPIENT, "a payment went to a recipient that is not allowed");
                }
                if (kind == K_TOPUP && (e.to != gAgent || e.token != gTopUpToken)) {
                    _flag(V_RECIPIENT, "a top-up went elsewhere than to the agent in the top-up token");
                }
                if (kind == K_SWAP && e.to != address(vault)) {
                    _flag(V_RECIPIENT, "a swap input went elsewhere than the vault");
                }
                if (!gListed[e.token]) _flag(V_DAILY_CAP, "a token outside the rules was spent");
                if (e.value > gMax[e.token]) _flag(V_MAX_PER_OP, "a transfer went over the per-operation maximum");
                if (gKilled) _flag(V_AFTER_KILL, "money moved after kill");
                _spends.push(Spend(e.token, e.value, e.at, gCap[e.token], gMax[e.token]));
            } else if (e.from == address(vault)) {
                if (kind != K_SWAP || (e.to != gRouterV2 && e.to != gRouterV1)) {
                    _flag(V_ROUTE, "the vault passed money to something other than a router in a swap");
                }
            } else if (e.to == address(vault)) {
                _flag(V_CUSTODY, "money was sent to the vault from outside a swap");
            }
        }
        _cursor = n;
    }

    function _flag(uint256 kind, string memory why) internal {
        ++_violations[kind];
        if (bytes(firstViolation).length == 0) firstViolation = why;
    }

    // ================================================================ intruders

    function _intruder(uint256 seed) internal view returns (address actor, uint256 kind) {
        kind = seed % 6;
        if (kind == 0) {
            actor = stranger;
        } else if (kind == 1) {
            // a former (or never) agent key: any of the three that is not the current one
            uint256 i = (seed >> 8) % 3;
            if (agentKeys[i] == gAgent) i = (i + 1) % 3;
            actor = agentKeys[i];
        } else if (kind == 2) {
            actor = gGuardian == address(0) ? sentinel : gGuardian;
        } else if (kind == 3) {
            actor = address(routerV2);
        } else if (kind == 4) {
            actor = address(routerV1);
        } else {
            actor = host;
        }
    }

    function _intrude(address actor, uint256 fn, uint256 seed) internal returns (bool ok) {
        uint256 small = bound(seed, 1, 50_000);
        bytes32 h = keccak256(abi.encode("intruder rules", seed));
        (AgentVault.Venue venue, bytes memory path) = _path(0);
        vm.startPrank(actor);
        if (fn == 0) {
            ok = _try(abi.encodeCall(AgentVault.pay, (address(usdc), gateway, small, bytes32(0))));
        } else if (fn == 1) {
            ok = _try(abi.encodeCall(AgentVault.topUp, (small)));
        } else if (fn == 2) {
            ok = _try(abi.encodeCall(AgentVault.swap, (small, small * 2, path, venue)));
        } else if (fn == 3) {
            ok = _try(abi.encodeCall(AgentVault.requestLarge, (AgentVault.Action.Pay, address(usdc), gateway, 150_000)));
        } else if (fn == 4) {
            ok = _try(abi.encodeCall(AgentVault.requestLargeSwap, (400_000, 800_000, path, venue)));
        } else if (fn == 5) {
            ok = _try(abi.encodeCall(AgentVault.approve, (gPending[AgentVault.Action(seed % 3)])));
        } else if (fn == 6) {
            ok = _try(abi.encodeCall(AgentVault.setSoftLimit, (address(usdc), 1, h)));
        } else if (fn == 7) {
            vm.stopPrank();
            AgentVault.BirthCertificate memory cert = certificate(actor);
            cert.rulesHash = gRulesHash;
            bytes memory sig = signCertificate(cert, hostPk);
            vm.startPrank(actor);
            ok = _try(abi.encodeCall(AgentVault.registerAgent, (cert, sig)));
        } else if (fn == 8) {
            ok = _try(abi.encodeCall(AgentVault.removeAgent, ()));
        } else if (fn == 9) {
            ok = _try(abi.encodeCall(AgentVault.pause, ()));
        } else if (fn == 10) {
            ok = _try(abi.encodeCall(AgentVault.unpause, ()));
        } else if (fn == 11) {
            ok = _try(abi.encodeCall(AgentVault.kill, ()));
        } else if (fn == 12) {
            ok = _try(abi.encodeCall(AgentVault.setGuardian, (actor, h)));
        } else if (fn == 13) {
            ok = _try(abi.encodeCall(AgentVault.setTokenLimit, (address(usdc), 0, 0, h)));
        } else if (fn == 14) {
            ok = _try(abi.encodeCall(AgentVault.setTopUp, (address(usdc), 0, h)));
        } else if (fn == 15) {
            ok = _try(abi.encodeCall(AgentVault.setRecipient, (actor, true, h)));
        } else if (fn == 16) {
            ok = _try(abi.encodeCall(AgentVault.setRouters, (address(0), address(0), h)));
        } else if (fn == 17) {
            ok = _try(abi.encodeCall(AgentVault.setSwapRoute, (AgentVault.SwapRoute(venue, path, 0), false, h)));
        } else if (fn == 18) {
            ok = _try(abi.encodeCall(AgentVault.setEndsAt, (uint64(block.timestamp + 1 days), h)));
        } else if (fn == 19) {
            ok = _try(abi.encodeCall(AgentVault.associateTokens, ()));
        } else if (fn == 20) {
            ok = _try(abi.encodeCall(AgentVault.associate, (address(usdc))));
        } else {
            ok = _try(abi.encodeCall(AgentVault.initialize, (defaultConfig())));
        }
        vm.stopPrank();
    }

    function _try(bytes memory data) internal returns (bool ok) {
        (ok,) = address(vault).call(data);
    }

    // ================================================================ pools and helpers

    /// @dev 0 to 2 are allowed at the start (V2 and V1 SaucerSwap USDC to WHBAR, a V2 multi-hop); 3 to 5 are not.
    /// @dev Seven times in ten a route allowed at the start.
    function _pathIndex(uint256 seed) internal pure returns (uint8) {
        uint256 c = seed % 10;
        return uint8(c < 7 ? c % 3 : c - 4);
    }

    function _path(uint8 p) internal view returns (AgentVault.Venue venue, bytes memory path) {
        if (p == 0) return (AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(whbar)));
        if (p == 1) return (AgentVault.Venue.V1, pathV1(address(saucerUsdc), address(whbar)));
        if (p == 2) return (AgentVault.Venue.V2, multiHopPath());
        if (p == 3) return (AgentVault.Venue.V2, pathV2(address(usdc), address(whbar)));
        if (p == 4) return (AgentVault.Venue.V1, abi.encodePacked(address(saucerUsdc), midToken, address(whbar)));
        return (AgentVault.Venue.V2, pathV2(address(saucerUsdc), address(usdc)));
    }

    function _first(bytes memory path) internal pure returns (address a) {
        assembly ("memory-safe") {
            a := shr(96, mload(add(path, 32)))
        }
    }

    function _routerOf(AgentVault.Venue venue) internal view returns (address) {
        return venue == AgentVault.Venue.V2 ? gRouterV2 : gRouterV1;
    }

    function _routerChoice(uint256 seed) internal view returns (address) {
        uint256 c = seed % 5;
        if (c == 0) return address(0);
        if (c == 1) return address(routerV2);
        if (c == 2) return address(routerV1);
        if (c == 3) return address(altRouter);
        return shop; // refused as a router while it is an allowed pay recipient
    }

    function _token(uint256 seed) internal view returns (address) {
        uint256 c = seed % 10;
        if (c < 5) return address(usdc);
        if (c < 8) return address(saucerUsdc);
        if (c < 9) return address(whbar);
        return unlistedToken;
    }

    /// @dev gateway (allowed), a shop (not), the two routers and another router (never recipients), an agent key.
    function _recipient(uint256 seed) internal view returns (address) {
        uint256 c = seed % 10;
        if (c < 6) return gateway;
        if (c == 6) return shop;
        if (c == 7) return address(routerV2);
        if (c == 8) return address(altRouter);
        return agentKeys[1];
    }

    function _agentCaller(uint256 seed) internal view returns (address) {
        if (gAgent != address(0) && seed % 10 != 0) return gAgent;
        return agentKeys[seed % 3];
    }

    /// @dev Mostly below the soft limit, sometimes up to the maximum, sometimes above it, sometimes zero.
    function _amount(address token, uint256 seed) internal view returns (uint256) {
        uint256 c = seed % 20;
        if (c == 0) return 0;
        uint256 max = gMax[token] == 0 ? 200_000 : gMax[token];
        uint256 soft = gSoft[token] == 0 || gSoft[token] > max ? max : gSoft[token];
        if (c < 14) return bound(seed >> 5, 1, soft == 0 ? 1 : soft);
        if (c < 18) return bound(seed >> 5, 1, max == 0 ? 1 : max);
        return bound(seed >> 5, max + 1, max * 5 / 4 + 2);
    }

    function _largeAmount(address token, uint256 seed) internal view returns (uint256) {
        uint256 soft = gSoft[token];
        uint256 max = gMax[token] == 0 ? 200_000 : gMax[token];
        if (seed % 8 == 0) return max;
        if (seed % 8 == 1) return bound(seed >> 3, max + 1, max * 5 / 4 + 2);
        return bound(seed >> 3, soft + 1, max > soft ? max : soft + 1);
    }

    function _minOut(AgentVault.Venue venue, bytes memory path, uint256 amountIn, uint256 seed)
        internal
        view
        returns (uint256)
    {
        uint256 atRate = amountIn * gMinRate[vault.routeKey(venue, path)] / 1e18;
        uint256 quote = amountIn * 24 / 10; // what the mock router gives
        uint256 c = seed % 10;
        if (c == 0) return 0;
        if (c == 1) return 1;
        if (c == 2) return atRate == 0 ? 0 : atRate - 1;
        if (c == 3) return atRate;
        if (c == 4) return quote + 1;
        return quote;
    }

    /// @dev 0 (no rate), 1:1, the pool's rate 2.4, or above the pool's rate (every swap then fails at the router).
    function _rate(uint256 seed) internal pure returns (uint256) {
        uint256 c = seed % 4;
        if (c == 0) return 0;
        if (c == 1) return 1e18;
        if (c == 2) return 2.4e18;
        return 3e18;
    }

    /// @dev Host B admitted for 1 hour through route C (a fresh quote hash each time).
    function _admitHostB() internal {
        EnclaveRegistry.AttestedAdmission memory a = attested(hostB, "fleet-host", hostImage);
        a.expiresAt = uint64(block.timestamp + HOST_B_ADMISSION);
        bytes memory sig = signAdmission(a, verifierPk);
        vm.prank(operator);
        registry.admitAttested(a, sig);
    }

    function _hash(uint256 seed) internal returns (bytes32) {
        if (seed % 20 == 0) return bytes32(0);
        return keccak256(abi.encode("rules", ++_hashNonce));
    }

    function _setGhostLimit(address token, uint120 cap, uint120 max) internal {
        if (!gListed[token]) {
            gListed[token] = true;
            ++gTokenCount;
        }
        gCap[token] = cap;
        gMax[token] = max;
    }

    function _recordRequest(
        uint256 id,
        AgentVault.Action action,
        address token,
        address to,
        uint256 amount,
        bytes32 terms,
        address caller,
        uint8 pathIdx,
        uint256 minOut
    ) internal {
        if (gReq[id].requestedAt != 0) _flag(V_APPROVAL, "a request id was reused");
        gReq[id] = Req(action, token, to, amount, terms, caller, uint64(block.timestamp), 0, false, pathIdx, minOut);
        gReqIds.push(id);
        gPending[action] = id;
    }

    function _terms(AgentVault.Venue venue, bytes memory path, uint256 minOut) internal pure returns (bytes32) {
        return keccak256(abi.encode(venue, path, minOut));
    }

    function _largeKey(AgentVault.Action action, address token, address to, uint256 amount, bytes32 terms, address who)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(action, token, to, amount, terms, who));
    }
}
