#!/usr/bin/env node
// Lists our sealed services and online agents in Hashgraph Online's directory (HCS-10, HCS-11, HCS-14). See src/hol/cli.ts.
import { registerHolCli } from "../src/hol/cli.ts";

process.exit(await registerHolCli(process.argv.slice(2)));
