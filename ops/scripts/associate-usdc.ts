#!/usr/bin/env node
// Associates Circle USDC with the accounts that must hold it. See src/cli/associateUsdc.ts.
import { associateUsdcCli } from "../src/cli/associateUsdc.ts";

process.exit(await associateUsdcCli(process.argv.slice(2)));
