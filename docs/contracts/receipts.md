# Receipts and birth certificates: the bytes that are hashed and signed

Two structures are signed by an admitted machine key (secp256k1) as EIP-712 typed data, so that
a contract can check them with `ecrecover`:

- the **receipt** of every paid call (ARCHITECTURE § 5.2, spec S2 § 1): signed by the gateway or
  a skill's machine; checked by the bridge and `skill_run` (lane D), recorded on HCS
  (`ledger-<agent>`, by its hash), and checked on chain by `ReceiptVotes` (lane E, I10);
- the **birth certificate** of a night agent (ARCHITECTURE § 5.3): signed by the fleet host;
  checked on chain by `AgentVault.registerAgent` (lane C, I6).

Code: `buildReceipt`, `receiptHash`, `signReceipt`, `verifyReceipt`; `buildBirthCertificate`,
`birthCertificateHash`, `signBirthCertificate`, `verifyBirthCertificate` (`@am/sdk`). A signer is
a viem `LocalAccount` (or anything with `address` and `sign({ hash })`): the sdk never holds a key.

## The EIP-712 domain (both structures)

```text
EIP712Domain(string name,string version,uint256 chainId)
name    = BRAND.name   (today "sealcell": the product's working name)
version = "1"
chainId = 296          (Hedera testnet)
```

No `verifyingContract`: a receipt does not depend on the address of `ReceiptVotes`.
**When the product name changes, the domain changes:** the contracts that check these
signatures must use the same name (the sdk tests pin today's digests, and fail on a rename).

```text
domainSeparator = keccak256(abi.encode(
    keccak256("EIP712Domain(string name,string version,uint256 chainId)"),
    keccak256(bytes(name)),
    keccak256(bytes("1")),
    296))
digest = keccak256(0x19 ‖ 0x01 ‖ domainSeparator ‖ hashStruct(message))
```

The signature is 65 bytes, `r ‖ s ‖ v`, with `v` = 27 or 28 and a low `s` (at most n/2). The sdk
refuses any other form, as OpenZeppelin's `ECDSA.recover` does, so a receipt the bridge accepts
is also accepted on chain.

## The receipt

| Field | EIP-712 type | JSON | Meaning |
|---|---|---|---|
| `version` | `uint16` | number | receipt format version: 1 |
| `role` | `string` | `inference` or `skill:<id>` | the `EnclaveRegistry` role of the signing machine; the skill id follows `skill:` |
| `serviceVersion` | `string` | `1.0.0`, or a model id | the skill version; for `inference`, the model that served the call |
| `payer` | `address` | lowercase address | the payer; `ReceiptVotes` requires `payer == msg.sender` |
| `amount` | `uint256` | base units string | what the call cost, Circle USDC base units |
| `paymentRef` | `string` | `0.0.x-seconds-nanos` or `credit:<id>` | the x402 settlement transaction, or the credit pack id |
| `requestHash` | `bytes32` | 32 bytes | sha256 of the request body, in clear (before HPKE): `hashBody` |
| `responseHash` | `bytes32` | 32 bytes | sha256 of the response body, in clear |
| `gpuAttestationHash` | `bytes32` | 32 bytes | gateway: hash of the GPU verification used; skills: 32 zero bytes |
| `timestamp` | `uint64` | unix seconds | when the machine signed |
| `nonce` | `bytes32` | 32 bytes | random |

```text
Receipt(uint16 version,string role,string serviceVersion,address payer,uint256 amount,string paymentRef,bytes32 requestHash,bytes32 responseHash,bytes32 gpuAttestationHash,uint64 timestamp,bytes32 nonce)

hashStruct(receipt) = keccak256(abi.encode(
    keccak256(<the type string above>),
    version,
    keccak256(bytes(role)),
    keccak256(bytes(serviceVersion)),
    payer,
    amount,
    keccak256(bytes(paymentRef)),
    requestHash, responseHash, gpuAttestationHash,
    timestamp,
    nonce))
```

**The receipt hash is the EIP-712 digest.** It is what the machine signs, what goes on HCS
(`ledger-line.receiptHash`, hcs-messages.md) and what `ReceiptVotes` records so that a receipt
votes only once (I10).

**Test vector** (the digest changes with the product name; today `sealcell`):

<!-- schema: ReceiptSchema -->
```json
{
  "version": 1,
  "role": "skill:video-cut",
  "serviceVersion": "1.0.0",
  "payer": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  "amount": "50000",
  "paymentRef": "0.0.6514537-1796900000-123456789",
  "requestHash": "0xa3bb0f1f79e786d6178675876ef2436fcf15320abe6139c289befdb5cd5aeef3",
  "responseHash": "0xc13f8fa911574eb7721c9784f96b4f26916a72ea8b6fe8aeed66696b2de150c9",
  "gpuAttestationHash": "0x0000000000000000000000000000000000000000000000000000000000000000",
  "timestamp": 1796900000,
  "nonce": "0xabababababababababababababababababababababababababababababababab"
}
```

digest = `0x14ff190488c6c70e8d5f4650e36ba7bbc015d77df953149216f219c9e4862d17`
(`requestHash` and `responseHash` are the sha256 of `example request body` and
`example response body`; checked by `packages/sdk/test/receipts.test.ts`, which also recomputes
the digest with the `abi.encode` formula above).

### Transport: `receipts.jsonl` and HTTP

A signed receipt is `{ receipt, signer, signature }`; `signer` is the machine key (lowercase).
It travels as canonical JSON (sorted keys, no spaces: `signedReceiptToJson`), one per line in
`~/.config/<name>/receipts.jsonl`. **The JSON is never what is signed:** only the EIP-712 digest is.

<!-- schema: SignedReceiptSchema -->
```json
{
  "receipt": {
    "amount": "15000",
    "gpuAttestationHash": "0x1212121212121212121212121212121212121212121212121212121212121212",
    "nonce": "0x0101010101010101010101010101010101010101010101010101010101010101",
    "payer": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
    "paymentRef": "credit:7f3a9c21d4",
    "requestHash": "0x3434343434343434343434343434343434343434343434343434343434343434",
    "responseHash": "0x5656565656565656565656565656565656565656565656565656565656565656",
    "role": "inference",
    "serviceVersion": "deepseek/deepseek-v4.1-flash-1017",
    "timestamp": 1796900000,
    "version": 1
  },
  "signature": "0x111111111111111111111111111111111111111111111111111111111111111122222222222222222222222222222222222222222222222222222222222222221b",
  "signer": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984"
}
```

(Shape only: this signature is a placeholder and does not verify.)

### What each lane checks

- **The bridge and `skill_run`** (lane D): `verifyReceipt(signed, { expectedSigner })` with the
  key admitted now for the role in `EnclaveRegistry`; also check that `requestHash` is the hash
  of what was sent and `payer` is our address.
- **`ReceiptVotes`** (lane E): recompute the digest from the fields, `ecrecover`, check
  `wasAdmitted(signer, role)` with `role` starting with `skill:`, `payer == msg.sender`, and that
  the digest has not voted yet; the vote weight is `amount`.
- **The machine** (lane A, E): one receipt per paid call, one ledger line per receipt
  (`ledgerLineFromReceipt`); for a call served from a credit pack, the line's `txId` is the
  transaction that bought the pack.

## The birth certificate

| Field | EIP-712 type | Meaning |
|---|---|---|
| `version` | `uint16` | 1 |
| `agent` | `address` | the agent key's address (its account was created from it) |
| `owner` | `address` | the owner's address (the vault's owner) |
| `templateHash` | `bytes32` | keccak256 of the template id's UTF-8 bytes: `templateHash("smart-dca-plus")` |
| `rulesHash` | `bytes32` | the rules hash, equal to the vault's `policyOf()` |
| `vault` | `address` | the vault the agent may spend through (it exists before the agent is born) |
| `issuedAt` | `uint64` | unix seconds |

```text
BirthCertificate(uint16 version,address agent,address owner,bytes32 templateHash,bytes32 rulesHash,address vault,uint64 issuedAt)

hashStruct(certificate) = keccak256(abi.encode(
    keccak256(<the type string above>),
    version, agent, owner, templateHash, rulesHash, vault, issuedAt))
```

`AgentVault.registerAgent(agentKey, certificate, signature)` recomputes the digest, recovers the
signer, and accepts only if the signer is admitted now for `fleet-host` in `EnclaveRegistry`,
`certificate.vault == address(this)` and `certificate.agent == agentKey` (I6). Off chain:
`verifyBirthCertificate(signed, { expectedHost, expectedVault, expectedRulesHash })`. The signed
certificate also travels in the agent's first journal entry (`born`, hcs-messages.md).

**Test vector:**

<!-- schema: BirthCertificateSchema -->
```json
{
  "version": 1,
  "agent": "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  "owner": "0x5b38da6a701c568545dcfcb03fcb875f56beddc4",
  "templateHash": "0x7dd3360272eaab6b4b9147e1a35108969131c22e75c9f0985282d77f1031f6ec",
  "rulesHash": "0x4de051f63ebb1a75e6e22233cf3dc59861be8d5ecf5d4d9fff59dbd78ba0192a",
  "vault": "0x9a3e0f7c41d2b8e6a5c4b3d2e1f0a9b8c7d6e5f4",
  "issuedAt": 1796950800
}
```

digest = `0x877207b04118fa770fafcc20ea22565cc054452b8c0b4fb2e1e2569cba35ce91`
(checked by `packages/sdk/test/birthCertificate.test.ts`).

## The bridge ↔ enclave channel (HPKE)

Not signed, encrypted: HPKE (RFC 9180), DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM,
base mode, `info` = `hpke-channel/v1` by default.

- Request: `enc (32 bytes) ‖ ciphertext`, to the HPKE key **admitted on chain** for the machine
  (`sealRequest`, `openRequest`).
- Response: `response_nonce (16 bytes) ‖ ciphertext`, with a key exported from the request's
  HPKE context, as Oblivious HTTP does (RFC 9458 § 4.4, exporter label
  `hpke-channel/v1 response`): only the sender of the request can read it.
- The receipt's `requestHash` and `responseHash` are over the bodies in clear.
