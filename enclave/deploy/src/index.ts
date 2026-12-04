/**
 * `@am/enclave-deploy`: the operator side of our sealed machines (spec S2 § 3 and § 4):
 * compose templates and their I14 checks, the Phala deploy wrapper, the admission script.
 */
export * from "./composeCheck.ts";
export * from "./skillComposeCheck.ts";
export * from "./workspace.ts";
export * from "./compose.ts";
export * from "./phala.ts";
export * from "./admission.ts";
export * from "./adapters.ts";
