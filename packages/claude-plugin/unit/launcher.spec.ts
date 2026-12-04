// Red team goal 8, finding S8-1 (rehearsal C1): the module's MCP server was `npx --yes sealcell mcp`,
// an npm name nobody on the team owns. The module now starts mcp/start.mjs, which runs only the
// command `init` wrote in the config folder, and never asks npm for a name.

import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { BRAND } from '../hooks/brand.ts'

const LAUNCHER = new URL('../mcp/start.mjs', import.meta.url).pathname
const here = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

/** A temporary home with an `npx` that records its calls, and a fake CLI that echoes its arguments and stdin. */
function setup() {
  const home = mkdtempSync(join(tmpdir(), 'launcher-'))
  dirs.push(home)
  const bin = join(home, 'bin')
  const config = join(home, 'config')
  mkdirSync(bin)
  mkdirSync(config, { mode: 0o700 })
  const calls = join(home, 'npx-calls.log')
  writeFileSync(join(bin, 'npx'), `#!/bin/sh\necho "npx $*" >> "${calls}"\nexit 0\n`)
  chmodSync(join(bin, 'npx'), 0o755)
  const fake = join(home, 'fake-cli.mjs')
  writeFileSync(fake, `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(JSON.stringify({args:process.argv.slice(2),stdin:s}));process.exit(7)})\n`)
  const file = join(config, 'mcp-command.json')
  const write = (command: unknown, mode = 0o600) => {
    rmSync(file, { force: true })
    writeFileSync(file, JSON.stringify({ v: 1, command }), { mode })
    chmodSync(file, mode)
  }
  const run = (input = '') =>
    spawnSync(process.execPath, [LAUNCHER], {
      encoding: 'utf8',
      input,
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, SEALCELL_CONFIG_DIR: config },
    })
  const npxCalls = () => {
    try {
      return readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean)
    } catch {
      return []
    }
  }
  return { home, config, fake, file, write, run, npxCalls }
}

describe('the module MCP launcher', () => {
  it('is what plugin.json starts, and neither the manifest nor the marketplace names an npm package to run', () => {
    expect(JSON.parse(here('../.claude-plugin/plugin.json')).mcpServers[BRAND.name]).toEqual({
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/mcp/start.mjs'],
    })
    expect(here('../.claude-plugin/plugin.json')).not.toMatch(/npx/)
    expect(here('../../../.claude-plugin/marketplace.json')).not.toMatch(/npx/)
    expect(here('../mcp/start.mjs')).toContain(`const NAME = '${BRAND.name}'`)
  })

  it('without the file init writes, stops and says to run init; npx is never called', () => {
    const s = setup()
    const r = s.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`Run "${BRAND.name} init" first`)
    expect(s.npxCalls()).toEqual([])
  })

  it('runs the CLI init wrote, by absolute paths, with stdio passed through and its exit code', () => {
    const s = setup()
    s.write([process.execPath, s.fake, 'mcp'])
    const r = s.run('{"jsonrpc":"2.0"}')
    expect(r.status).toBe(7)
    expect(JSON.parse(r.stdout)).toEqual({ args: ['mcp'], stdin: '{"jsonrpc":"2.0"}' })
    expect(s.npxCalls()).toEqual([])
  })

  it('runs the published package only at an exact version', () => {
    const s = setup()
    s.write(['npx', '--yes', `${BRAND.name}@0.1.0`, 'mcp'])
    expect(s.run().status).toBe(0)
    expect(s.npxCalls()).toEqual([`npx --yes ${BRAND.name}@0.1.0 mcp`])
  })

  it('refuses an unpinned or ranged npm name, a relative program, a file others can write, and a symbolic link', () => {
    const s = setup()
    const refused = [
      ['npx', '--yes', BRAND.name, 'mcp'],
      ['npx', '--yes', `${BRAND.name}@latest`, 'mcp'],
      ['npx', '--yes', `${BRAND.name}@^0.1.0`, 'mcp'],
      ['npx', '--yes', `evil@0.1.0`, 'mcp'],
      ['node', s.fake, 'mcp'],
      [process.execPath, s.fake, 'mcp', '--extra'],
      'npx --yes sealcell mcp',
    ]
    for (const command of refused) {
      s.write(command)
      const r = s.run()
      expect(r.status, JSON.stringify(command)).toBe(1)
      expect(r.stdout).toBe('')
    }
    s.write([process.execPath, s.fake, 'mcp'], 0o622)
    expect(s.run().stderr).toContain('can be written by other users')
    s.write([process.execPath, s.fake, 'mcp'])
    const real = join(s.home, 'elsewhere.json')
    writeFileSync(real, readFileSync(s.file))
    rmSync(s.file)
    symlinkSync(real, s.file)
    expect(s.run().stderr).toContain('not a regular file')
    expect(s.npxCalls()).toEqual([])
  })
})
