#!/usr/bin/env node
// Publishes a sealed skill on SkillRegistry and posts its HCS-2 message. See src/cli/publishSkill.ts.
import { publishSkillCli } from "../src/cli/publishSkill.ts";

process.exit(await publishSkillCli(process.argv.slice(2)));
