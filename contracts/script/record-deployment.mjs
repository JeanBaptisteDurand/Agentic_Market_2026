#!/usr/bin/env node
// Records what a forge script just broadcast on Hedera testnet into deployments/*.json, in the format shared by
// every lane (address, Hedera contract id 0.0.x from the mirror node, deploy transaction hash).
//
//   node script/record-deployment.mjs platform   EnclaveRegistry, SkillRegistry, ReceiptVotes -> deployments/hedera-testnet.json
//   node script/record-deployment.mjs factory    AgentVaultFactory -> deployments/hedera-testnet.json
//   node script/record-deployment.mjs vault      the vault created by CreateVault -> deployments/vault-<owner 0.0.x>.json
//
// It reads contracts/broadcast/<Script>.s.sol/296/run-latest.json (written by `forge script --broadcast`).
// No key is read or written. Env: MIRROR_NODE_URL, the name every service and script reads (else the old
// HEDERA_MIRROR_NODE_URL; default: the public testnet mirror node; a mainnet one is refused),
// DEPLOYMENTS_DIR (default: ../deployments), RECORD_OFFLINE=1 to skip the mirror node (contractId left empty),
// RECORD_SINCE (unix seconds, set by deploy.sh just before forge runs): refuse a broadcast file older than that,
// so a stale testnet run is never recorded as fresh (for example after a broadcast to another chain).
// RECORD_BROADCAST_DIR (default: contracts/broadcast): where forge's broadcast files are read (the tests use a
// temporary folder, so they never write into the repository nor meet a real broadcast there).
// Prints the recorded addresses; for `vault`, the last line is the vault address.
//
// Guarded local rehearsal (docs/rehearsal.md): with HEDERA_LOCAL_REHEARSAL=1 AND MIRROR_NODE_URL on 127.0.0.1,
// it reads the chain 298 broadcast and writes `hedera-local.json` (network "hedera-local", chain 298) into
// ops/rehearsal/out (DEPLOYMENTS_DIR may move it, never into deployments/), with the `external` block of the local
// stand-ins from REHEARSAL_EXTERNAL_FILE (required there). Without the setting nothing changes.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOCAL = process.env.HEDERA_LOCAL_REHEARSAL === "1";
const CHAIN_ID = LOCAL ? 298 : 296;
const NETWORK = LOCAL ? "hedera-local" : "hedera-testnet";
const contractsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoDeployments = resolve(contractsDir, "..", "deployments");
const broadcastRoot = resolve(process.env.RECORD_BROADCAST_DIR || join(contractsDir, "broadcast"));
const deploymentsDir = resolve(process.env.DEPLOYMENTS_DIR ?? (LOCAL ? join(contractsDir, "..", "ops", "rehearsal", "out") : repoDeployments));
const mirror = (process.env.MIRROR_NODE_URL || process.env.HEDERA_MIRROR_NODE_URL || (LOCAL ? "" : "https://testnet.mirrornode.hedera.com")).replace(/\/$/, "");
function mirrorHost(url) {
  // never let `new URL` throw: its TypeError would print the whole URL (key included) as `input`
  try {
    return /^https?:\/\/[^/]+/.test(url) ? new URL(url).hostname : null;
  } catch {
    return null;
  }
}
const mirrorHostname = mirrorHost(mirror);
const isLocalHost = (host) => host === "127.0.0.1" || host === "localhost" || host === "[::1]";
if (LOCAL) {
  if (mirrorHostname === null || !isLocalHost(mirrorHostname) || mirror.includes("@")) {
    console.error("record-deployment: the local rehearsal needs MIRROR_NODE_URL on 127.0.0.1");
    process.exit(1);
  }
  if (deploymentsDir === repoDeployments) {
    console.error("record-deployment: the local rehearsal never writes into deployments/ (set DEPLOYMENTS_DIR elsewhere)");
    process.exit(1);
  }
} else if (mirrorHostname === null || /mainnet/i.test(mirrorHostname)) {
  // never echo the URL: a keyed mirror node URL would carry its key
  console.error("record-deployment: MIRROR_NODE_URL (or HEDERA_MIRROR_NODE_URL) is not a Hedera testnet mirror node");
  process.exit(1);
}
const offline = process.env.RECORD_OFFLINE === "1";

// keccak256("VaultCreated(address,address,bytes32)")
const VAULT_CREATED_TOPIC = "0x58fb3f257023f6aabbc0b987a10e27817a4a7cf839e01adacb6de7a6a01a0e1a";

// The `external` block of deployments/hedera-testnet.json (fixed by the lead, VERIFIED on 2026-12-01/02).
const EXTERNAL = {
  usdc: { tokenId: "0.0.429274", address: "0x0000000000000000000000000000000000068cda", decimals: 6 },
  saucerUsdc: { tokenId: "0.0.5449", address: "0x0000000000000000000000000000000000001549", decimals: 6 },
  erc8004: {
    identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    validation: "0x8004Cb1BF31DAf7788923b405b754f57acEB4272",
  },
  saucerswap: {
    swapRouterV2: { contractId: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
    quoterV2: { contractId: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
    routerV1: { contractId: "0.0.19264", address: "0x0000000000000000000000000000000000004b40" },
  },
  oracles: {
    chainlinkHbarUsd: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
    supraPush: "0x6Cd59830AAD978446e6cc7f6cc173aF7656Fb917",
  },
  daimoP256Verifier: "0xc2b78104907F722DABAc4C69f826a522B2754De4",
};

/** The `external` block of the deployments file: testnet's, or the local stand-ins (REHEARSAL_EXTERNAL_FILE). */
function externalBlock() {
  if (!LOCAL) return EXTERNAL;
  const file = process.env.REHEARSAL_EXTERNAL_FILE;
  if (!file || !existsSync(file)) throw new Error("the local rehearsal needs REHEARSAL_EXTERNAL_FILE (the external block of the local stand-ins)");
  return JSON.parse(readFileSync(file, "utf8"));
}

const JOBS = {
  platform: { script: "DeployPlatform.s.sol", contracts: ["EnclaveRegistry", "SkillRegistry", "ReceiptVotes"] },
  factory: { script: "DeployVaultFactory.s.sol", contracts: ["AgentVaultFactory"] },
  vault: { script: "CreateVault.s.sol", contracts: [] },
};

function readRun(script) {
  const file = join(broadcastRoot, script, String(CHAIN_ID), "run-latest.json");
  if (!existsSync(file)) throw new Error(`no broadcast file: ${file} (run forge script with --broadcast first)`);
  const run = JSON.parse(readFileSync(file, "utf8"));
  if (run.chain !== undefined && Number(run.chain) !== CHAIN_ID) {
    throw new Error(`${file} is for chain ${run.chain}, not ${LOCAL ? "the local network" : "Hedera testnet"} (${CHAIN_ID})`);
  }
  const since = process.env.RECORD_SINCE;
  if (since) {
    // forge writes the run time in seconds or milliseconds, depending on its version.
    const ts = Number(run.timestamp ?? 0);
    const seconds = ts > 1e12 ? ts / 1000 : ts;
    if (!(seconds >= Number(since))) {
      throw new Error(`${file} is older than this deployment (${seconds} < ${since}): nothing new was broadcast on chain ${CHAIN_ID}`);
    }
  }
  return run;
}

async function mirrorGet(path) {
  // The mirror node lags consensus by a few seconds: retry for about a minute.
  for (let attempt = 0; attempt < 12; attempt++) {
    const res = await fetch(`${mirror}${path}`);
    if (res.ok) return res.json();
    if (res.status !== 404) throw new Error(`mirror node ${res.status} for ${path}`);
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`mirror node: ${path} still not found`);
}

async function contractIdOf(address) {
  if (offline) return "";
  return (await mirrorGet(`/api/v1/contracts/${address}`)).contract_id;
}

async function accountIdOf(address) {
  if (offline) return `evm-${address.toLowerCase()}`;
  return (await mirrorGet(`/api/v1/accounts/${address}`)).account;
}

function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function recordContracts(job) {
  const run = readRun(job.script);
  const file = join(deploymentsDir, `${NETWORK}.json`);
  const external = externalBlock();
  const doc = readJson(file, {
    network: NETWORK,
    chainId: CHAIN_ID,
    updatedAt: "",
    contracts: {},
    external,
    topics: { machines: "", skills: "", verify: "" },
  });
  if (doc.network !== NETWORK || doc.chainId !== CHAIN_ID) throw new Error(`${file} is not for ${NETWORK} (chain ${CHAIN_ID})`);
  doc.contracts ??= {};
  doc.external ??= external;
  doc.topics ??= { machines: "", skills: "", verify: "" };
  for (const name of job.contracts) {
    const tx = run.transactions.find((t) => t.transactionType === "CREATE" && t.contractName === name);
    if (!tx) throw new Error(`${name} was not created by ${job.script}`);
    doc.contracts[name] = { address: tx.contractAddress, contractId: await contractIdOf(tx.contractAddress), deployTx: tx.hash };
    console.log(`${name} ${tx.contractAddress} ${doc.contracts[name].contractId}`);
  }
  doc.updatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  writeJson(file, doc);
  console.log(`written ${file}`);
}

async function recordVault() {
  const run = readRun(JOBS.vault.script);
  for (const receipt of run.receipts ?? []) {
    for (const log of receipt.logs ?? []) {
      if (log.topics?.[0]?.toLowerCase() !== VAULT_CREATED_TOPIC) continue;
      const owner = `0x${log.topics[1].slice(-40)}`;
      const vault = `0x${log.topics[2].slice(-40)}`;
      const rulesHash = `0x${log.data.slice(2, 66)}`;
      const ownerId = await accountIdOf(owner);
      const file = join(deploymentsDir, `vault-${ownerId}.json`);
      writeJson(file, {
        owner: ownerId,
        vault: { address: vault, contractId: await contractIdOf(vault), deployTx: receipt.transactionHash },
        rulesHash,
        updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      });
      console.log(`written ${file}`);
      console.log(vault);
      return;
    }
  }
  throw new Error("no VaultCreated event in the CreateVault broadcast");
}

const what = process.argv[2];
if (!JOBS[what]) {
  console.error("usage: node script/record-deployment.mjs platform|factory|vault");
  process.exit(2);
}
await (what === "vault" ? recordVault() : recordContracts(JOBS[what]));
