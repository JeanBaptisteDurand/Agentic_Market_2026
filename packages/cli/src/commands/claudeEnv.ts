/**
 * The environment `<name> claude` gives the coding assistant (spec S3 § 1 step 9, slice 7): its API
 * pointed at the local bridge, every model slot on the sealed model. Exported alone, without the
 * launcher's process code, as `@am/cli/claude-env`: the measurement (`demo/measurement`) sets its
 * "after" run with it, so both stay the same list.
 */
import type { Env } from "../config.ts";

export type ClaudeOptions = { port: number; token: string; model: string; disableBetas: boolean };

/** The variables that carry the address and the credentials (the rest names models or switches model features). */
export const CLAUDE_ENV_CONNECTION_VARIABLES = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"] as const;

/** The environment of the coding assistant's process. */
export function claudeEnv(base: Env, options: ClaudeOptions): Env {
  return {
    ...base,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${options.port}`,
    ANTHROPIC_AUTH_TOKEN: options.token,
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_MODEL: options.model,
    // Every model slot points to the sealed model: no request goes out for another one.
    ANTHROPIC_DEFAULT_OPUS_MODEL: options.model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: options.model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: options.model,
    ANTHROPIC_SMALL_FAST_MODEL: options.model,
    CLAUDE_CODE_SUBAGENT_MODEL: options.model,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
    ...(options.disableBetas ? { CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1" } : {}),
  };
}
