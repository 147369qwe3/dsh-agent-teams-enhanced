import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rerunCommands } from '../lib/rerun.js'

test('a timed-out rerun stops a descendant before it can write', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'agent-teams-tree-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, 'child.cjs'), `setTimeout(() => require('node:fs').writeFileSync('marker', 'late'), 6000)\n`)
  await writeFile(join(cwd, 'parent.cjs'), `require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'ignore' }); setInterval(() => {}, 1000)\n`)
  const result = await rerunCommands(cwd, [{ command: `"${process.execPath}" parent.cjs`, status: 'passed', exitCode: 0 }], 5000)
  assert.equal(result[0].exitCode, null)
  assert.equal(result[0].ok, false)
  await new Promise(resolve => setTimeout(resolve, 1800))
  await assert.rejects(readFile(join(cwd, 'marker')))
})
