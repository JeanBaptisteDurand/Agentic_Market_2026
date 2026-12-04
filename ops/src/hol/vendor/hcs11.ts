/*
 * Vendored from @hashgraphonline/standards-sdk 0.1.192 (npm, published 2026-10-19),
 * https://github.com/hashgraph-online/standards-sdk, files src/hcs-11/types.ts (the enums) and
 * src/hcs-11/client.ts (the zod schemas), as published in dist/es of that version.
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
 * - kept: `SocialLinkSchema`, `AIAgentDetailsSchema`, `BaseProfileSchema` and
 *   `AIAgentProfileSchema`, field by field, with the same rules (required fields, `min(1)`, the
 *   enum values, optional fields, unknown keys stripped); the enums `ProfileType`, `AIAgentType`
 *   and `AIAgentCapability`, with the same numbers;
 * - left out: the personal, MCP-server and Flora profiles of the `HCS11ProfileSchema` union (we
 *   publish and read back AI-agent profiles only, `type: 1`), and the whole `HCS11Client`;
 * - changed: written for zod 4 (the SDK uses zod 3): `z.record(z.any())` is
 *   `z.record(z.string(), z.any())`, and `z.nativeEnum(<TypeScript enum>)` is `z.enum(<as const
 *   object>)` with the same numbers (TypeScript enums are not erasable syntax).
 */
import { z } from "zod";

/** `ProfileType` (HCS-11). */
export const ProfileType = { PERSONAL: 0, AI_AGENT: 1, MCP_SERVER: 2, FLORA: 3 } as const;

/** `AIAgentType` (HCS-11). */
export const AIAgentType = { MANUAL: 0, AUTONOMOUS: 1 } as const;

/** `AIAgentCapability` (HCS-11). */
export const AIAgentCapability = {
  TEXT_GENERATION: 0,
  IMAGE_GENERATION: 1,
  AUDIO_GENERATION: 2,
  VIDEO_GENERATION: 3,
  CODE_GENERATION: 4,
  LANGUAGE_TRANSLATION: 5,
  SUMMARIZATION_EXTRACTION: 6,
  KNOWLEDGE_RETRIEVAL: 7,
  DATA_INTEGRATION: 8,
  MARKET_INTELLIGENCE: 9,
  TRANSACTION_ANALYTICS: 10,
  SMART_CONTRACT_AUDIT: 11,
  GOVERNANCE_FACILITATION: 12,
  SECURITY_MONITORING: 13,
  COMPLIANCE_ANALYSIS: 14,
  FRAUD_DETECTION: 15,
  MULTI_AGENT_COORDINATION: 16,
  API_INTEGRATION: 17,
  WORKFLOW_AUTOMATION: 18,
} as const;

export const SocialLinkSchema = z.object({
  platform: z.string().min(1),
  handle: z.string().min(1),
});

export const AIAgentDetailsSchema = z.object({
  type: z.enum(AIAgentType),
  capabilities: z.array(z.enum(AIAgentCapability)).min(1),
  model: z.string().min(1),
  creator: z.string().optional(),
});

export const BaseProfileSchema = z.object({
  version: z.string().min(1),
  type: z.enum(ProfileType),
  display_name: z.string().min(1),
  alias: z.string().optional(),
  bio: z.string().optional(),
  socials: z.array(SocialLinkSchema).optional(),
  profileImage: z.string().optional(),
  uaid: z.string().optional(),
  properties: z.record(z.string(), z.any()).optional(),
  inboundTopicId: z.string().optional(),
  outboundTopicId: z.string().optional(),
  base_account: z.string().optional(),
});

export const AIAgentProfileSchema = BaseProfileSchema.extend({
  type: z.literal(ProfileType.AI_AGENT),
  aiAgent: AIAgentDetailsSchema,
});

export type AIAgentProfile = z.infer<typeof AIAgentProfileSchema>;
