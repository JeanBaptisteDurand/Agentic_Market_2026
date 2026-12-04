#!/usr/bin/env node
// The EVM address of each key of the .env (never the key). See src/cli/addresses.ts.
import { addressesCli } from "../src/cli/addresses.ts";

process.exit(await addressesCli(process.argv.slice(2)));
