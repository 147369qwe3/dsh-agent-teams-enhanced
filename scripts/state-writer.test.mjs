import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, mkdir, writeFile, symlink } from 'node:fs/promises'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { inspectStateWriter, recoverStateWriter, assertStateWriter, WRITER_FILE } from '../lib/state-writer.js'

const stateUrl = new URL('../lib/state.js', import.meta.url).href
const workerSource = `
import * as s from ${JSON.stringify(stateUrl)};
const root=process.argv[1];
process.on('message',async ({id,action})=>{try {
 const team={id:'t',name:'t',captainSessionId:'c',createdAt:0,taskSeq:0,members:[],tasks:[]};
 if(action==='create')await s.createTeamDir(root,team);
 else if(action==='read')await s.readTeam(root,'t');
 else if(action==='mail')await s.appendMailbox(root,'t','c',s.createMessage('c','c','test'));
 else if(action==='preflight')await s.writePreflightLedger(root,{drafts:{},approvals:{}});
 else if(action==='retire')await s.recordRetiredMemberIds(root,['m']);
 else if(action==='archive')await s.archiveTeamDir(root,'t');
  else await s.withTeamLock(s.stateLockKey('team',root,'t'),async()=>{const t=await s.readTeam(root,'t');t.taskSeq++;await s.writeTeam(root,t)});
 process.send({id,ok:true});
 }catch(e){process.send({id,ok:false,error:e.message})}});
process.send({ready:true});`

async function worker(t, root) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', workerSource, root], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk })
  await once(child, 'message'); let next = 0
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.disconnect(); await ended } })
  return { child, async call(action) {
    const id = ++next
    return new Promise((resolve, reject) => {
      const onMessage = value => { if (value.id === id) { child.off('message', onMessage); resolve(value) } }
      child.on('message', onMessage)
      child.send({ id, action }, error => { if (error) { child.off('message', onMessage); reject(new Error(stderr || error.message)) } })
    })
  } }
}
async function root(t) {
  const directory = await mkdtemp(join(tmpdir(), 'teams-writer-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('a second process may read but cannot mutate any state channel or archive', async t => {
  const directory = await root(t), a = await worker(t, directory), b = await worker(t, directory)
  assert.equal((await a.call('create')).ok, true)
  assert.equal((await b.call('read')).ok, true)
  const before = await readFile(join(directory, 't', 'team.json'), 'utf8')
  for (const action of ['increment', 'mail', 'preflight', 'retire', 'archive']) {
    const result = await b.call(action)
    assert.equal(result.ok, false, action)
    assert.match(result.error, /occupied|ownership operation/)
  }
  assert.equal(await readFile(join(directory, 't', 'team.json'), 'utf8'), before)
  assert.equal((await a.call('increment')).ok, true)
  assert.equal(JSON.parse(await readFile(join(directory, 't', 'team.json'), 'utf8')).taskSeq, 1)
})

test('normal process exit releases ownership for the next process', async t => {
  const directory = await root(t), a = await worker(t, directory), b = await worker(t, directory)
  assert.equal((await a.call('create')).ok, true)
  const ended = once(a.child, 'exit'); a.child.disconnect(); await ended
  assert.equal(inspectStateWriter(directory), undefined)
  assert.equal((await b.call('increment')).ok, true)
})

test('a crashed writer stays blocked until explicit token-bound local recovery', async t => {
  const directory = await root(t), a = await worker(t, directory), b = await worker(t, directory)
  assert.equal((await a.call('create')).ok, true)
  const owner = inspectStateWriter(directory)
  assert.throws(() => recoverStateWriter(directory, owner.token, true), /still alive/)
  const ended = once(a.child, 'exit'); a.child.kill('SIGKILL'); await ended
  assert.equal((await b.call('increment')).ok, false)
  assert.throws(() => recoverStateWriter(directory, 'wrong', true), /current owner token/)
  assert.throws(() => recoverStateWriter(directory, owner.token, false), /confirmation/)
  const saved = recoverStateWriter(directory, owner.token, true)
  assert.equal(JSON.parse(await readFile(saved, 'utf8')).token, owner.token)
  assert.equal((await b.call('increment')).ok, true)
  assert.throws(() => recoverStateWriter(directory, owner.token, true), /current owner token/)
})

test('unknown, remote, malformed or interrupted ownership is never stolen', async t => {
  const directory = await root(t)
  await writeFile(join(directory, WRITER_FILE), '{partial')
  assert.throws(() => assertStateWriter(directory))
  const remote = { version: 1, token: 'remote', pid: 99999999, hostname: hostname() + '-other', startedAt: 'old' }
  await writeFile(join(directory, WRITER_FILE), JSON.stringify(remote))
  assert.throws(() => recoverStateWriter(directory, remote.token, true), /another host/)
  await rm(join(directory, WRITER_FILE)); await mkdir(join(directory, '.writer-control'))
  assert.throws(() => assertStateWriter(directory), /interrupted/)
})

test('canonical aliases share ownership and lost ownership blocks stale callbacks', async t => {
  const directory = await root(t), actual = join(directory, 'actual'), alias = join(directory, 'alias')
  await mkdir(actual); await symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assertStateWriter(actual); assertStateWriter(alias)
  await rm(join(actual, WRITER_FILE))
  assert.throws(() => assertStateWriter(alias), /occupied/)
})


test('simultaneous first writers have one winner, including before any team exists', async t => {
  const directory = await root(t), a = await worker(t, directory), b = await worker(t, directory)
  const results = await Promise.all([a.call('create'), b.call('create')])
  assert.equal(results.filter(result => result.ok).length, 1)
  assert.match(results.find(result => !result.ok).error, /occupied|ownership operation/)
  assert.equal(JSON.parse(await readFile(join(directory, 't', 'team.json'), 'utf8')).id, 't')
})

test('structured lock scopes serialize aliases of one state root', async t => {
  const { withTeamLock, stateLockKey } = await import('../lib/state.js')
  const directory = await root(t)
  const shapes = [
    ['team', 'team-1'],
    ['captain', 'captain:C:\\workspace\\session:one'],
    ['archive', 'team-1'],
    ['probe', 'ledger.json'],
    ['preflight', ''],
    ['retired-members', ''],
  ]
  for (const [name, suffix] of shapes) {
    await t.test(name, async () => {
      const actual = join(directory, `actual-${name}`), alias = join(directory, `alias-${name}`)
      await mkdir(actual)
      await symlink(actual, alias, process.platform === 'win32' ? 'junction' : 'dir')
      let value = 0
      let started
      const firstStarted = new Promise(resolve => { started = resolve })
      const first = withTeamLock(stateLockKey(name, actual, suffix), async () => {
        value = 0
        started()
        await new Promise(resolve => setTimeout(resolve, 60))
        value += 1
        return value
      })
      await firstStarted
      const second = withTeamLock(stateLockKey(name, alias, suffix), async () => {
        value += 1
        return value
      })
      assert.equal(await second, 2)
      assert.equal(await first, 1)
    })
  }
})
