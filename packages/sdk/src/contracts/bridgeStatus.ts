/**
 * The local bridge's read-only status JSON, served on `http://127.0.0.1:<port>` (spec S3 § 4),
 * meant for the panel's band (spec S7 § 8): the leak counter and today's spending of the `init`
 * wallet. No request content. Since PR #73 it needs the bridge's local token
 * (`authorization: Bearer <token>` or `x-api-key: <token>`, read from the 0600 `bridge-token` file
 * in the config folder); without it the bridge answers 401. No panel code reads it on `main` yet:
 * whoever builds the band reads the token file first.
 */
import { z } from "zod";
import { TokenAmountSchema } from "./fleetApi.ts";
import { EntityIdSchema, IsoDateTimeSchema } from "./primitives.ts";

/** The path of the status JSON on the bridge. */
export const BRIDGE_STATUS_PATH = "/local/status";

const ByteCountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const BridgeStatusSchema = z.object({
  version: z.literal(1),
  updatedAt: IsoDateTimeSchema,
  leaks: z.object({
    /** "Sent in clear to unverified machines": must stay 0. */
    sentInClearToUnverifiedBytes: ByteCountSchema,
    /** Bytes sent encrypted (HPKE) to machines admitted on Hedera. */
    sentEncryptedToVerifiedBytes: ByteCountSchema,
    /** Requests counted since the bridge started. */
    requests: ByteCountSchema,
  }),
  spend: z.object({
    /** The UTC day the counter covers (`2026-12-05`). */
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Circle USDC spent today by the `init` wallet, in token units (`"0.15"`). */
    spentToday: TokenAmountSchema,
    /** I11 caps, in token units: 1 USDC per day, 0.20 USDC per call. */
    dailyCap: TokenAmountSchema,
    perCallCap: TokenAmountSchema,
  }),
  machines: z.object({
    /** Machines the bridge verified on Hedera in this session. */
    verified: z.number().int().min(0),
    gateway: z.object({
      account: EntityIdSchema.nullable(),
      admitted: z.boolean(),
      expiresAt: IsoDateTimeSchema.nullable(),
    }),
  }),
});
export type BridgeStatus = z.infer<typeof BridgeStatusSchema>;
