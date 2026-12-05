/**
 * @am/skill-video-cut: what the gate (networked, ours) uses to drive the sealed worker.
 * The worker itself runs in its own image: see `./worker` and the Dockerfile.
 */
export { CLIP_EXTENSIONS, CLIP_NAME_PATTERN, FILES, LIMITS, OUTPUT, SKILL_NAME } from "./limits.ts";
export type {
  AnalysisReport,
  ClipMetadata,
  ErrorReport,
  Job,
  Plan,
  RenderedSegment,
  RenderReport,
  Resolution,
  Segment,
  WorkerErrorCode,
} from "./types.ts";
export {
  type ChatMessage,
  PLAN_MAX_TOKENS,
  PLAN_MODEL,
  PLAN_SYSTEM_PROMPT,
  type PlanModelRequest,
  type PlanPromptInput,
  buildPlanPrompt,
  maxSegmentsFor,
  sanitizeInstruction,
} from "./plan/prompt.ts";
export {
  MAX_ANSWER_CHARS,
  PlanAnswerSchema,
  PlanParseError,
  type PlanParseErrorCode,
  checkPlan,
  parsePlanAnswer,
  readAnalysis,
} from "./plan/parse.ts";
export { checkPlanInput, fallbackPlan, isUsableClip } from "./plan/fallback.ts";
export { parseSecondsInput } from "./plan/inputs.ts";
export { type PlanModelClient, type PlanResult, makePlan } from "./plan/make.ts";
export { type FrameSizes, decodePixels, parseJob, validateJob, validatePlan } from "./worker/job.ts";
export { WorkerError } from "./worker/errors.ts";
