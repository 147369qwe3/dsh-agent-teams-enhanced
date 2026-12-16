import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const script = path.join(repoRoot, 'scripts', 'sync-candidate.mjs')
const repoVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version

function run(args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: repoRoot, encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function tempTarget() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-candidate-'))
  return dir
}

test('check fails when the target directory is absent', () => {
  const missing = path.join(tempTarget(), 'nothing-here')
  const result = run(['--check', '--target', missing])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /target missing/u)
})

test('sync copies the published set and reports the version', () => {
  const target = tempTarget()
  const result = run(['--target', target])
  assert.equal(result.status, 0, result.stderr)
  const installed = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'))
  assert.equal(installed.version, repoVersion)
  assert.ok(fs.existsSync(path.join(target, installed.main)), 'main entry must exist after copy')
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  for (const relative of manifest.files ?? []) {
    assert.ok(fs.existsSync(path.join(target, relative)), `copy set entry missing: ${relative}`)
  }
  assert.match(result.stdout, new RegExp(`-> ${repoVersion.replaceAll('.', '\\.')}`, 'u'))
})

test('check passes right after sync and fails after a version change', () => {
  const target = tempTarget()
  assert.equal(run(['--target', target]).status, 0)
  const clean = run(['--check', '--target', target])
  assert.equal(clean.status, 0, clean.stderr)
  assert.match(clean.stdout, /matches/u)

  const manifestPath = path.join(target, 'package.json')
  const installed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  installed.version = '0.0.0-stale'
  fs.writeFileSync(manifestPath, `${JSON.stringify(installed, null, 2)}\n`, 'utf8')

  const drifted = run(['--check', '--target', target])
  assert.equal(drifted.status, 1)
  assert.match(drifted.stderr, /drift/u)
  assert.match(drifted.stderr, /0\.0\.0-stale/u)
})

test('check fails when a published entry disappeared from the target', () => {
  const target = tempTarget()
  assert.equal(run(['--target', target]).status, 0)
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const victim = (manifest.files ?? []).find(relative => relative.endsWith('.mjs') || relative.endsWith('.json'))
  assert.ok(victim !== undefined, 'expected at least one file entry in the copy set')
  fs.rmSync(path.join(target, victim), { recursive: true, force: true })
  const result = run(['--check', '--target', target])
  assert.equal(result.status, 1)
  assert.match(result.stderr, new RegExp(victim.replaceAll('/', '[/\\\\]').replaceAll('.', '\\.'), 'u'))
})