import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rerunCommands, RerunCleanupError } from '../lib/rerun.js'

function fakeChild(pid, { exitCode = null, signalCode = null, kill = () => {} } = {}) {
  const child = new EventEmitter()
  child.pid = pid
  child.exitCode = exitCode
  child.signalCode = signalCode
  child.kill = kill
  return child
}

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

test('a Windows taskkill failure rejects and prevents later rerun commands', async () => {
  const calls = []
  const runtime = {
    platform: 'win32',
    commandTimeoutMs: 10,
    cleanupTimeoutMs: 20,
    spawn(command, args) {
      calls.push(command)
      if (command === 'verify-one') return fakeChild(4101)
      assert.equal(command, 'taskkill')
      assert.deepEqual(args, ['/PID', '4101', '/T', '/F'])
      const killer = fakeChild(undefined)
      process.nextTick(() => { killer.exitCode = 1; killer.emit('close', 1) })
      return killer
    },
    kill() { throw new Error('POSIX kill must not be used on Windows') },
  }

  await assert.rejects(
    rerunCommands('.', [
      { command: 'verify-one', status: 'passed' },
      { command: 'verify-two', status: 'passed' },
    ], 10, runtime),
    error => error instanceof RerunCleanupError && /taskkill exited 1/.test(error.message),
  )
  assert.deepEqual(calls, ['verify-one', 'taskkill'])
})

test('a Windows taskkill timeout rejects and prevents later rerun commands', async () => {
  let timedOutKillerWasStopped = false
  const calls = []
  const runtime = {
    platform: 'win32',
    commandTimeoutMs: 10,
    cleanupTimeoutMs: 10,
    spawn(command) {
      calls.push(command)
      if (command === 'verify-one') return fakeChild(4102)
      assert.equal(command, 'taskkill')
      return fakeChild(undefined, { kill() { timedOutKillerWasStopped = true } })
    },
    kill() { throw new Error('POSIX kill must not be used on Windows') },
  }

  await assert.rejects(
    rerunCommands('.', [
      { command: 'verify-one', status: 'passed' },
      { command: 'verify-two', status: 'passed' },
    ], 10, runtime),
    error => error instanceof RerunCleanupError && /taskkill did not finish/.test(error.message),
  )
  assert.equal(timedOutKillerWasStopped, true)
  assert.deepEqual(calls, ['verify-one', 'taskkill'])
})

test('a POSIX process-group signal failure rejects as unconfirmed cleanup', async () => {
  const runtime = {
    platform: 'linux',
    commandTimeoutMs: 10,
    cleanupTimeoutMs: 10,
    spawn(command) {
      assert.equal(command, 'verify')
      return fakeChild(4103)
    },
    kill(pid, signal) {
      assert.equal(pid, -4103)
      assert.equal(signal, 'SIGKILL')
      throw new Error('injected EPERM')
    },
  }

  await assert.rejects(
    rerunCommands('.', [{ command: 'verify', status: 'passed' }], 10, runtime),
    error => error instanceof RerunCleanupError && /injected EPERM/.test(error.message),
  )
})

test('a command that remains open after cleanup rejects as unconfirmed', async () => {
  let signalled = false
  const runtime = {
    platform: 'linux',
    commandTimeoutMs: 10,
    cleanupTimeoutMs: 10,
    spawn() { return fakeChild(4104) },
    kill(pid, signal) {
      assert.equal(pid, -4104)
      assert.equal(signal, 'SIGKILL')
      signalled = true
    },
  }

  await assert.rejects(
    rerunCommands('.', [{ command: 'verify', status: 'passed' }], 10, runtime),
    error => error instanceof RerunCleanupError && /command did not exit after tree cleanup/.test(error.message),
  )
  assert.equal(signalled, true)
})
