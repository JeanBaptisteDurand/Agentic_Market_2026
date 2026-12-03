#!/usr/bin/env node
import { BRAND } from "@am/sdk";
import { COMMANDS } from "./index.ts";

const [command] = process.argv.slice(2);
if (!command || command === "help" || command === "--help") {
  console.log(`${BRAND.name} <command>\n\nCommands:\n${COMMANDS.map((c) => `  ${c.name.padEnd(8)} ${c.summary}`).join("\n")}`);
  process.exit(0);
}
console.error(`${BRAND.name}: unknown command "${command}". Run "${BRAND.name} help".`);
process.exit(1);
