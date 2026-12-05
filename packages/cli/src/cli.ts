#!/usr/bin/env node
import { main } from "./main.ts";

const argv = process.argv.slice(2);

main(argv).then(
  (code) => {
    // `mcp` and `up` keep the process alive while they serve; the others end here. A launcher
    // (`opencode`, `claude`) exits with its assistant's code once its bridge is stopped.
    if (argv[0] === "opencode" || argv[0] === "claude") process.exit(code);
    if (code !== 0) process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);
