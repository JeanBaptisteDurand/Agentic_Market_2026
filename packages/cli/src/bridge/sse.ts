/**
 * No streaming through the seal in v1 (COMMON.md): the bridge asks the gateway for a complete
 * answer, then, when its local client asked for `stream: true`, re-emits it as Server-Sent
 * Events in the client's own format (OpenAI chat completion chunks, or Anthropic message
 * events). The content is the same; only the framing changes.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const sse = (data: unknown, event?: string): string => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`;

export const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-cache",
  connection: "keep-alive",
} as const;

/** OpenAI `chat.completion` → `chat.completion.chunk` events, then `[DONE]`. */
export function openAiCompletionToSse(completion: unknown, options: { includeUsage?: boolean } = {}): string {
  const c = isObject(completion) ? completion : {};
  const base = {
    id: typeof c.id === "string" ? c.id : `chatcmpl-${Date.now()}`,
    object: "chat.completion.chunk",
    created: typeof c.created === "number" ? c.created : Math.floor(Date.now() / 1000),
    model: typeof c.model === "string" ? c.model : "",
    ...(typeof c.system_fingerprint === "string" ? { system_fingerprint: c.system_fingerprint } : {}),
  };
  const choices = Array.isArray(c.choices) ? c.choices.filter(isObject) : [];
  let out = "";
  for (const choice of choices) {
    const message = isObject(choice.message) ? choice.message : {};
    const delta: Json = { role: typeof message.role === "string" ? message.role : "assistant" };
    if (message.content !== undefined && message.content !== null) delta.content = message.content;
    for (const key of ["reasoning_content", "reasoning", "refusal"] as const) {
      if (message[key] !== undefined && message[key] !== null) delta[key] = message[key];
    }
    if (Array.isArray(message.tool_calls)) {
      delta.tool_calls = message.tool_calls.filter(isObject).map((call, index) => ({
        index,
        ...(typeof call.id === "string" ? { id: call.id } : {}),
        type: typeof call.type === "string" ? call.type : "function",
        function: isObject(call.function) ? call.function : {},
      }));
    }
    out += sse({ ...base, choices: [{ index: typeof choice.index === "number" ? choice.index : 0, delta, logprobs: null, finish_reason: null }] });
  }
  for (const choice of choices) {
    out += sse({
      ...base,
      choices: [{ index: typeof choice.index === "number" ? choice.index : 0, delta: {}, logprobs: null, finish_reason: typeof choice.finish_reason === "string" ? choice.finish_reason : "stop" }],
    });
  }
  if (options.includeUsage && isObject(c.usage)) out += sse({ ...base, choices: [], usage: c.usage });
  return `${out}data: [DONE]\n\n`;
}

/** Anthropic `message` → `message_start`, one start/delta/stop per content block, `message_delta`, `message_stop`. */
export function anthropicMessageToSse(message: unknown): string {
  const m = isObject(message) ? message : {};
  const usage = isObject(m.usage) ? m.usage : {};
  const content = Array.isArray(m.content) ? m.content.filter(isObject) : [];
  let out = sse(
    {
      type: "message_start",
      message: {
        id: typeof m.id === "string" ? m.id : `msg_${Date.now()}`,
        type: "message",
        role: "assistant",
        model: typeof m.model === "string" ? m.model : "",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...usage, output_tokens: 0 },
      },
    },
    "message_start",
  );
  content.forEach((block, index) => {
    const type = typeof block.type === "string" ? block.type : "text";
    if (type === "text") {
      out += sse({ type: "content_block_start", index, content_block: { type: "text", text: "" } }, "content_block_start");
      out += sse({ type: "content_block_delta", index, delta: { type: "text_delta", text: typeof block.text === "string" ? block.text : "" } }, "content_block_delta");
    } else if (type === "tool_use") {
      out += sse({ type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }, "content_block_start");
      out += sse({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) } }, "content_block_delta");
    } else if (type === "thinking") {
      out += sse({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }, "content_block_start");
      out += sse({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: typeof block.thinking === "string" ? block.thinking : "" } }, "content_block_delta");
      if (typeof block.signature === "string") out += sse({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: block.signature } }, "content_block_delta");
    } else {
      // redacted_thinking and other blocks arrive whole in their start event.
      out += sse({ type: "content_block_start", index, content_block: block }, "content_block_start");
    }
    out += sse({ type: "content_block_stop", index }, "content_block_stop");
  });
  out += sse(
    {
      type: "message_delta",
      delta: { stop_reason: typeof m.stop_reason === "string" ? m.stop_reason : "end_turn", stop_sequence: m.stop_sequence ?? null },
      usage: { output_tokens: typeof usage.output_tokens === "number" ? usage.output_tokens : 0 },
    },
    "message_delta",
  );
  out += sse({ type: "message_stop" }, "message_stop");
  return out;
}
