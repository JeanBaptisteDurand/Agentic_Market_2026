/** `@am/well-known`: the discovery files written at deploy time (spec S4 § 3, P1). See README.md. */
export { buildWellKnown, AGENT_SKILLS_SCHEMA, UCP_VERSION, X402_HANDLER, X402_NETWORK, type BuildResult, type PublishedSkill, type WellKnownFiles, type WellKnownInput } from "./generate.ts";
export { collectSkills, type CollectResult } from "./collect.ts";
export { writeWellKnown } from "./write.ts";
