#!/usr/bin/env node
// Creates the accounts of runbook step 1 from the platform account. See src/cli/createAccounts.ts.
import { createAccountsCli } from "../src/cli/createAccounts.ts";

process.exit(await createAccountsCli(process.argv.slice(2)));
