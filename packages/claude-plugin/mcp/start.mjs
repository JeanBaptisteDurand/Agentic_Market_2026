// The module's MCP server (plugin.json `mcpServers`), red team goal 8 (rehearsal finding C1).
//
// The module used to start `npx --yes sealcell mcp`: an npm name nobody on the team owns yet, so
// the first person to publish it would have run code on every machine with the module. This
// launcher names no package. It runs the command that `sealcell init` wrote in the config folder
// (`<config dir>/mcp-command.json`, 0600): the CLI that ran init, by absolute paths, or the
// published package at an exact version (`npx --yes sealcell@x.y.z mcp`) when the person chose it.
//
// The file must be a regular file of this user that nobody else can write; anything else, or no
// file, and the launcher stops with a message that says to run init. It never falls back to npx.
// No dependency, plain Node: Claude Code starts it with `node`, stdio is passed through.

import { spawn } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

/** The product name, as BRAND.name in packages/sdk/src/brand.ts (unit/launcher.spec.ts checks it). */
const NAME = 'sealcell'
const CONFIG_DIR_ENV = 'SEALCELL_CONFIG_DIR'
const FILE = 'mcp-command.json'
const EXACT = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/

function configDir(env) {
  const override = env[CONFIG_DIR_ENV]
  if (override) return override
  return join(env.HOME || homedir(), '.config', NAME)
}

/** The command to run, or the reason it is refused. */
function readCommand(path) {
  let st
  try {
    st = lstatSync(path)
  } catch {
    return { error: `no ${FILE} in the config folder` }
  }
  if (!st.isFile()) return { error: `${FILE} is not a regular file` }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return { error: `${FILE} belongs to another user` }
  if ((st.mode & 0o022) !== 0) return { error: `${FILE} can be written by other users` }
  let parsed
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return { error: `${FILE} is not JSON` }
  }
  const command = parsed && parsed.v === 1 ? parsed.command : null
  if (!Array.isArray(command) || !command.every(part => typeof part === 'string' && part.length > 0 && part.length < 4096 && !part.includes('\0'))) {
    return { error: `${FILE} has no command` }
  }
  // This CLI by absolute paths: <node> <entry> mcp.
  if (command.length === 3 && isAbsolute(command[0]) && isAbsolute(command[1]) && command[2] === 'mcp') return { command }
  // The published package, at an exact version only.
  if (command.length === 4 && command[0] === 'npx' && command[1] === '--yes' && command[3] === 'mcp') {
    const at = command[2].startsWith(`${NAME}@`) ? command[2].slice(NAME.length + 1) : ''
    if (EXACT.test(at)) return { command }
  }
  return { error: `${FILE} holds a command this launcher does not run (only this CLI by absolute paths, or ${NAME}@x.y.z)` }
}

const path = join(configDir(process.env), FILE)
const read = readCommand(path)
if ('error' in read) {
  process.stderr.write(`${NAME} MCP server not started: ${read.error} (${path}). Run "${NAME} init" first (from the repository: node packages/cli/src/cli.ts init).\n`)
  process.exit(1)
}
const [program, ...args] = read.command
const child = spawn(program, args, { stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal))
child.on('error', error => {
  process.stderr.write(`${NAME} MCP server could not start: ${error.message}\n`)
  process.exit(1)
})
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
