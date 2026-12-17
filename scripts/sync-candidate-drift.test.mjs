import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const syncScript = path.join(repoRoot, 'scripts', 'sync-candidate.mjs')
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-candidate-drift-'))
const sourceRoot = path.join(scratch, 'source')
const targetRoot = path.join(scratch, 'target')

function setup() {
  fs.rmSync(scratch, { recursive: true, force: true })
  fs.mkdirSync(path.join(sourceRoot, 'lib'), { recursive: true })
  fs.mkdirSync(path.join(sourceRoot, 'scripts'), { recursive: true })
  fs.mkdirSync(targetRoot, { recursive: true })
  // The copy lives inside the fixture: the script derives its repo root from its own path.
  fs.copyFileSync(syncScript, path.join(sourceRoot, 'scripts', 'sync-candidate.mjs'))
  fs.writeFileSync(path.join(sourceRoot, 'package.json'), JSON.stringify({ version: '1.0.0', files: ['lib'] }))
  fs.writeFileSync(path.join(sourceRoot, 'lib', 'index.js'), 'export const marker = "new"\n')
  fs.cpSync(path.join(sourceRoot, 'lib'), path.join(targetRoot, 'lib'), { recursive: true })
  fs.copyFileSync(path.join(sourceRoot, 'package.json'), path.join(targetRoot, 'package.json'))
}

function runCheck() {
  return spawnSync(process.execPath, [path.join(sourceRoot, 'scripts', 'sync-candidate.mjs'), '--check', '--target', targetRoot], {
    cwd: sourceRoot,
    encoding: 'utf8',
  })
}

test('sync-candidate check rejects same-version byte drift in an existing file', () => {
  setup()
  fs.writeFileSync(path.join(targetRoot, 'lib', 'index.js'), 'export const marker = "old"\n')
  const result = runCheck()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /byte drift: lib\/index\.js/)
})

test('sync-candidate check accepts byte-identical copy sets', () => {
  setup()
  const result = runCheck()
  assert.equal(result.status, 0)
  assert.match(result.stdout, /matches 1\.0\.0 \(byte-identical\)/)
})

test('sync-candidate check reports missing files and changed bytes', () => {
  setup()
  fs.rmSync(path.join(targetRoot, 'lib', 'index.js'))
  const result = runCheck()
  assert.equal(result.status, 1)
  assert.match(result.stderr, /byte drift: lib\/index\.js \(absent\)/)
})

test.after(() => fs.rmSync(scratch, { recursive: true, force: true }))
