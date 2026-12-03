/**
 * The contract functions the fleet tools call with the owner wallet, and the reads they make.
 * The reference is `contracts/abi/*.json`; `fleet/test/abi.test.ts` checks every selector here.
 */
import { parseAbi } from "viem";

export const VAULT_FACTORY_ABI = parseAbi([
  "function createVault(((address token, uint120 dailyCap, uint120 maxPerOp, uint120 softLimit)[] tokens, address topUpToken, uint120 topUpDailyCap, address[] recipients, address routerV2, address routerV1, uint64 endsAt, address guardian, bytes32 rulesHash) cfg) returns (address vault)",
  "event VaultCreated(address indexed owner, address indexed vault, bytes32 rulesHash)",
]);

export const VAULT_OWNER_ABI = parseAbi([
  // owner calls
  "function associateTokens()",
  "function pause()",
  "function unpause()",
  "function kill()",
  "function approve(uint256 id)",
  "function setGuardian(address newGuardian, bytes32 newRulesHash)",
  "function registerAgent((address agent, address owner, bytes32 templateHash, bytes32 rulesHash, address vault, uint64 bornAt) cert, bytes hostSignature)",
  // reads
  "function owner() view returns (address)",
  "function agent() view returns (address)",
  "function guardian() view returns (address)",
  "function paused() view returns (bool)",
  "function killed() view returns (bool)",
  "function endsAt() view returns (uint64)",
  "function isStopped() view returns (bool)",
  "function policyOf() view returns (bytes32)",
  "function topUpDailyCap() view returns (uint120)",
  "function topUpSpentInWindow() view returns (uint256)",
  "function spentInWindow(address token) view returns (uint256)",
  "function limitOf(address token) view returns (bool listed, uint120 dailyCap, uint120 maxPerOp)",
  "function requestOf(uint256 id) view returns ((uint8 action, address token, address to, uint256 amount, uint64 requestedAt, uint64 approvedUntil, bool executed))",
]);

export const ENCLAVE_REGISTRY_READ_ABI = parseAbi([
  "function isAdmitted(address key, string role) view returns (bool)",
  "function admissionOf(address key, string role) view returns ((bytes32 imageId, bytes32 hpkeKey, bytes32 quoteHash, uint64 admittedAt, uint64 expiresAt, uint64 hcsTopic, uint64 hcsSequence, uint8 route))",
]);

export const CHAINLINK_LATEST_ABI = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
