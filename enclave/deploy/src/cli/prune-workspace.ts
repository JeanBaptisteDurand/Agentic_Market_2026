/**
 * Keeps in a machine image only the workspace packages its role needs at run time (run by
 * `docker/machine.Dockerfile`, from the repository root, after `pnpm install --prod`):
 *
 *   node enclave/deploy/src/cli/prune-workspace.ts @am/skill-base
 */
import { pruneWorkspace } from "../workspace.ts";

const name = process.argv[2];
if (!name || !/^@am\/[a-z0-9-]+$/.test(name)) {
  process.stderr.write("usage: prune-workspace.ts <@am/package>\n");
  process.exit(2);
}
const { kept, removed } = pruneWorkspace(process.cwd(), name);
process.stdout.write(`${JSON.stringify({ package: name, kept, removed })}\n`);
