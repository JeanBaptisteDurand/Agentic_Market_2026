// Type-checks the mod (hooks/, types/, tests/) against Claude Code's own API
// declarations, with the tsconfig the declarations' header gives, written
// outside the module folder (the engine owns `.claude-plugin/types/`).
//
// Where the declarations are:
//   1. CLAUDE_CODE_TYPES: the path of a `claude-code.d.ts` (the bundled
//      plugin-authoring skill's `types/claude-code.d.ts`);
//   2. else `.claude-plugin/types/claude-code/index.d.ts`, which Claude Code lays
//      in a mod folder it hot-reloads (`claude --plugin-dir packages/claude-plugin`).
// Without either (CI has no Claude Code), it says so and exits 0; with
// `--require`, it exits 1.

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const laid = join(root, '.claude-plugin', 'types', 'claude-code', 'index.d.ts')
const given = process.env.CLAUDE_CODE_TYPES
const types = given !== undefined && given !== '' ? resolve(given) : existsSync(laid) ? laid : null

if (types === null || !existsSync(types)) {
  const said = 'typecheck:mod skipped: no Claude Code declarations (set CLAUDE_CODE_TYPES, or load the mod once with --plugin-dir).'
  console.log(said)
  process.exit(process.argv.includes('--require') ? 1 : 0)
}

const config = {
  compilerOptions: {
    target: 'es2023',
    lib: ['es2023'],
    types: [],
    module: 'esnext',
    moduleResolution: 'bundler',
    strict: true,
    noUncheckedIndexedAccess: true,
    noEmit: true,
    skipLibCheck: true,
    jsx: 'react',
    jsxFactory: 'h',
    jsxFragmentFactory: 'Fragment',
  },
  files: [types],
  include: ['hooks', 'types', 'tests'].map(folder => join(root, folder)),
}

const folder = mkdtempSync(join(tmpdir(), 'sealcell-mod-typecheck-'))
const file = join(folder, 'tsconfig.json')
writeFileSync(file, JSON.stringify(config, null, 2))
console.log(`typecheck:mod with ${types}`)
const run = spawnSync('tsc', ['-p', file], { stdio: 'inherit', shell: process.platform === 'win32' })
process.exit(run.status ?? 1)
