// The module as files: the product name everywhere it must be spelled out,
// the manifest, the marketplace, the state references, and the static guards
// of rule I15 (the mod reads no file, runs nothing, posts nothing).

import { readFileSync, readdirSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { BRAND as SDK_BRAND } from '../../sdk/src/brand.ts'
import { BRAND, MCP_KEY, MCP_SERVER_DEFAULT, PANE_ID, PANE_TITLE } from '../hooks/brand.ts'
import { DEFAULT_API_BASE_URL, DEFAULT_MIRROR_NODE_URL, spendArgs } from '../hooks/model.ts'

const here = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const json = (path: string): any => JSON.parse(here(path))

const manifest = json('../.claude-plugin/plugin.json')
const marketplace = json('../../../.claude-plugin/marketplace.json')
const hooks = readdirSync(new URL('../hooks/', import.meta.url)).filter(name => /\.tsx?$/.test(name))
const sources = hooks.map(name => ({ name, text: here(`../hooks/${name}`) }))
const all = sources.map(source => source.text).join('\n')
/** The code without its comments: the guards below judge what runs, not what is said about it. */
const code = all.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('the product name', () => {
  it('is the one of packages/sdk', () => {
    expect(BRAND).toEqual(SDK_BRAND)
  })

  it('names the module, its MCP server, its command and its state', () => {
    expect(manifest.name).toBe(BRAND.name)
    expect(MCP_KEY).toBe(BRAND.name)
    expect(MCP_SERVER_DEFAULT).toBe(`plugin:${BRAND.name}:${BRAND.name}`)
    const plugins = [...all.matchAll(/plugin: '([^']+)'/g)].map(match => match[1])
    expect(plugins.length).toBeGreaterThan(0)
    expect(new Set(plugins)).toEqual(new Set([BRAND.name]))
    expect(all).toContain(`name: '${BRAND.name}'`)
    expect(all).toContain(`{ command: '${BRAND.name}' }`)
    expect(all).toContain(`/^mcp__(?:plugin_${BRAND.name}_)?${BRAND.name}__fleet_[a-z_]+$/`)
    expect(here('../types/index.d.ts')).toContain(`    ${BRAND.name}: {`)
  })

  it('names the pane online-agents, "Online agents" (S7 § 3.2)', () => {
    expect(PANE_ID).toBe('online-agents')
    expect(PANE_TITLE).toBe('Online agents')
    const ids = [...all.matchAll(/(?:requestId|id): '([a-z-]+)' }/g)].map(match => match[1])
    expect(new Set(ids)).toEqual(new Set([PANE_ID]))
  })
})

describe('the manifest and the marketplace', () => {
  it('declares the MCP server (the launcher of the CLI init configured), which replaces `claude mcp add` (S7 § 3.1)', () => {
    expect(Object.keys(manifest.mcpServers)).toEqual([MCP_KEY])
    expect(manifest.mcpServers[MCP_KEY]).toEqual({ command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/mcp/start.mjs'] })
  })

  it('declares the hosts the module reaches, the placeholder domain included (S7 § 3.3)', () => {
    expect(manifest.network.hosts).toEqual([
      new URL(DEFAULT_API_BASE_URL).hostname,
      new URL(DEFAULT_MIRROR_NODE_URL).hostname,
      'testnet.hashio.io',
      '296.rpc.thirdweb.com',
    ])
  })

  it('gives the options the defaults the code uses', () => {
    const config = manifest.userConfig
    expect(config.apiBaseUrl.default).toBe(DEFAULT_API_BASE_URL)
    expect(config.mirrorNodeUrl.default).toBe(DEFAULT_MIRROR_NODE_URL)
    expect(config.spendVia.options).toEqual(['mcp', 'chat'])
    expect(config.spendVia.default).toBe('mcp')
    expect(config.owner.default).toBe('')
    expect(config.demoOwner.default).toBe('')
    expect(manifest.types).toBe('./types/index.d.ts')
  })

  it('is listed by the marketplace at the repository root', () => {
    expect(marketplace.plugins).toEqual([
      expect.objectContaining({ name: BRAND.name, source: './packages/claude-plugin' }),
    ])
  })
})

describe('the state references', () => {
  it('keep one shape tag and one initial value per key in every file', () => {
    const declared = new Map<string, string>()
    for (const match of all.matchAll(/atom\(\{ plugin: '[^']+', key: '([^']+)' \} as const, ([^,]+), \{ shape: '([^']+)' \}\)/g)) {
      const [, key, initial, shape] = match
      const seen = declared.get(key ?? '')
      if (seen !== undefined) expect(`${initial} ${shape}`).toBe(seen)
      declared.set(key ?? '', `${initial} ${shape}`)
    }
    expect([...declared.keys()].sort()).toEqual(['detail', 'draft', 'fleet', 'ui'])
  })
})

describe('rule I15, in the source', () => {
  it('reads no file and runs no program', () => {
    expect(code).not.toMatch(/\$\.fs\.|\$\.process\.|\$\.env\.|\$\.settings\./)
    expect(code).not.toMatch(/\.config\/|agents\.json|owner\.json|wallet\.json/)
  })

  it('reaches the network only by GET, in one place', () => {
    const fetches = sources.filter(source => source.text.includes('$.http.fetch('))
    expect(fetches.map(source => source.name)).toEqual(['data.ts'])
    expect([...all.matchAll(/\$\.http\.fetch\(/g)]).toHaveLength(1)
    expect(all).toContain("method: 'GET'")
    expect(all).not.toMatch(/method: '(POST|PUT|PATCH|DELETE)'/)
  })

  it('sends a spend to the MCP with ids only, never a confirmation of its own', () => {
    const asked = [
      spendArgs({ action: 'launch', draftId: 'draft-1' }),
      spendArgs({ action: 'topup', agent: 'dca-1' }),
      spendArgs({ action: 'testVault', agent: 'dca-1' }),
      spendArgs({ action: 'approve', agent: 'dca-1', id: '7' }),
    ]
    expect(asked.map(args => Object.keys(args).sort())).toEqual([['draftId'], ['agent'], ['agent'], ['agent', 'id']])
    expect(JSON.stringify(asked)).not.toMatch(/confirm|budget|amount|accept/i)
  })
})
