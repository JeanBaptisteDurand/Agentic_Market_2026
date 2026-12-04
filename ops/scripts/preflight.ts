#!/usr/bin/env node
// The checks before any deploy; prints no value. See src/cli/preflight.ts.
import { preflightCli } from "../src/cli/preflight.ts";

process.exit(await preflightCli(process.argv.slice(2)));
