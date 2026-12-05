#!/usr/bin/env node
// One epoch of the creators' pool (rule v2: skills and agent templates, docs/tokenomics.md): dry run by default, --send pays and records it. See src/rewards/cli.ts.
import { rewardsEpochCli } from "../src/rewards/cli.ts";

process.exit(await rewardsEpochCli(process.argv.slice(2)));
