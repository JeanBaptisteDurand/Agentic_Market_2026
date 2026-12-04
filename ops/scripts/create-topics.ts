#!/usr/bin/env node
// Creates the platform's HCS topics (machines, skills, verify) and records their ids. See src/cli/createTopics.ts.
import { createTopicsCli } from "../src/cli/createTopics.ts";

process.exit(await createTopicsCli(process.argv.slice(2)));
