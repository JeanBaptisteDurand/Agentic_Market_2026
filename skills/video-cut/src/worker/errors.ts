import type { WorkerErrorCode } from "../types.ts";

/** A refusal or a failure of the worker. The message names fields, never user content. */
export class WorkerError extends Error {
  readonly code: WorkerErrorCode;

  constructor(code: WorkerErrorCode, message: string) {
    super(message);
    this.name = "WorkerError";
    this.code = code;
  }
}
