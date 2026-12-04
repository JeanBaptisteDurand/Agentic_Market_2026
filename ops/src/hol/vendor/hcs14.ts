/*
 * Vendored from @hashgraphonline/standards-sdk 0.1.192 (npm, published 2026-10-19),
 * https://github.com/hashgraph-online/standards-sdk, files src/hcs-14/did.ts (`createUaid`, AID
 * form), src/hcs-14/canonical.ts (`canonicalizeAgentData`), src/hcs-14/types.ts
 * (`CanonicalAgentDataSchema`), src/hcs-14/caip.ts (`isHederaCaip10`) and src/hcs-14/base58.ts
 * (`base58Encode`), as published in dist/es of that version.
 * Copyright Hashgraph Online, the package's author.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * What was kept, and what was changed (Apache-2.0 § 4 b):
 * - kept: the HCS-14 AID form, `uaid:aid:<base58 of sha384(canonical JSON)>;<params>`: the
 *   canonical agent data (trimmed, `registry` and `protocol` lowercased, skills sorted, keys in
 *   the order skills, name, nativeId, protocol, registry, version), the rule that an `hcs-10`
 *   agent's `nativeId` is a Hedera CAIP-10 id, the default parameters (`registry`, `nativeId`
 *   from the data, `uid` "0") and their order (uid, registry, proto, nativeId, domain, src);
 * - left out: the `uaid:did:` form (`createUaidFromDidImpl`), `parseHcs14Did`, the
 *   `acp-virtuals` rule, `includeParams: false`, base58 decoding;
 * - changed: synchronous (the SDK goes through an async crypto adapter; here node:crypto
 *   sha384 directly), and the schema is written for zod 4 (same rules).
 * Checked against the SDK itself before it was removed: the vectors in ops/test/holProfiles.test.ts.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

export const CanonicalAgentDataSchema = z.object({
  registry: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  protocol: z.string().min(1),
  nativeId: z.string().min(1),
  skills: z.array(z.number().int().nonnegative()),
});

export type CanonicalAgentData = z.infer<typeof CanonicalAgentDataSchema>;

export type UaidParams = { uid?: string; registry?: string; proto?: string; nativeId?: string; domain?: string; src?: string };

const CAIP10_HEDERA_REGEX = /^hedera:(mainnet|testnet|previewnet|devnet):\d+\.\d+\.\d+(?:-[a-zA-Z0-9]{5})?$/;

export function isHederaCaip10(value: string): boolean {
  return CAIP10_HEDERA_REGEX.test(value);
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE = 58;

export function base58Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  if (zeros === bytes.length) return "1".repeat(zeros);
  const digits = [0];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i] as number;
    for (let j = 0; j < digits.length; j++) {
      const val = ((digits[j] as number) << 8) + carry;
      digits[j] = val % BASE;
      carry = (val / BASE) | 0;
    }
    while (carry > 0) {
      digits.push(carry % BASE);
      carry = (carry / BASE) | 0;
    }
  }
  let result = "";
  for (let i = 0; i < zeros; i++) result += "1";
  for (let i = digits.length - 1; i >= 0; i--) result += ALPHABET[digits[i] as number];
  return result;
}

export function canonicalizeAgentData(input: CanonicalAgentData): { normalized: CanonicalAgentData; canonicalJson: string } {
  const parsed = CanonicalAgentDataSchema.parse(input);
  if (parsed.protocol.trim().toLowerCase() === "hcs-10" && !isHederaCaip10(parsed.nativeId.trim())) {
    throw new Error("HCS-14: For protocol hcs-10, nativeId must be CAIP-10 (hedera:<network>:<account>)");
  }
  const normalized: CanonicalAgentData = {
    registry: parsed.registry.trim().toLowerCase(),
    name: parsed.name.trim(),
    version: parsed.version.trim(),
    protocol: parsed.protocol.trim().toLowerCase(),
    nativeId: parsed.nativeId.trim(),
    skills: [...parsed.skills].sort((a, b) => a - b),
  };
  const canonicalObject = {
    skills: normalized.skills,
    name: normalized.name,
    nativeId: normalized.nativeId,
    protocol: normalized.protocol,
    registry: normalized.registry,
    version: normalized.version,
  };
  return { normalized, canonicalJson: JSON.stringify(canonicalObject) };
}

function buildParamString(params: UaidParams): string {
  const entries: Array<[string, string]> = [];
  if (params.uid) entries.push(["uid", params.uid]);
  if (params.registry) entries.push(["registry", params.registry]);
  if (params.proto) entries.push(["proto", params.proto]);
  if (params.nativeId) entries.push(["nativeId", params.nativeId]);
  if (params.domain) entries.push(["domain", params.domain]);
  if (params.src) entries.push(["src", params.src]);
  return entries.map(([k, v]) => `${k}=${v}`).join(";");
}

/** HCS-14 `createUaid(data, params)`, AID form. */
export function createUaid(input: CanonicalAgentData, params: UaidParams = {}): string {
  const { normalized, canonicalJson } = canonicalizeAgentData(input);
  const id = base58Encode(createHash("sha384").update(Buffer.from(canonicalJson, "utf8")).digest());
  const merged: UaidParams = { ...params };
  if (!merged.registry) merged.registry = normalized.registry;
  if (!merged.nativeId) merged.nativeId = normalized.nativeId;
  if (!merged.uid) merged.uid = "0";
  const paramString = buildParamString(merged);
  return paramString ? `uaid:aid:${id};${paramString}` : `uaid:aid:${id}`;
}
