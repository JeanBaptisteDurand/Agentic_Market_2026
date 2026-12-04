#!/usr/bin/env node
// Splits the server's .env into one env file per VPS service, plus compose.env. See src/cli/vpsEnv.ts.
import { vpsEnvCli } from "../src/cli/vpsEnv.ts";

process.exit(await vpsEnvCli(process.argv.slice(2)));
