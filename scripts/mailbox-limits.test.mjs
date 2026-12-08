// 邮箱边界：单条消息长度上限 + 每个收件人邮箱总量上限。
// 用真实文件系统覆盖：超限拒绝给出实际长度与上限、到顶拒绝、拒绝不留半写状态、
// 两个并发追加都不丢。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendMailbox,
  createMessage,
  readMailbox,
  sanitizeKey,
  withTeamLock,
  MAILBOX_MAX_MESSAGE_BYTES,
  MAILBOX_MAX_MESSAGES,
} from '../lib/state.js'

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mailbox-limits-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function mailboxFile(root, teamId, agentKey) {
  return join(root, teamId, 'inbox', `${sanitizeKey(agentKey)}.jsonl`)
}

async function writeRawMailbox(file, messages) {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, messages.map((m) => `${JSON.stringify(m)}\n`).join(''), 'utf8')
}

test('mailbox rejects a single message over the byte limit with actual and limit', async (t) => {
  const root = await tempDir(t)
  const teamId = 'demo'
  const base = createMessage('from', 'captain', '')
  const overhead = Buffer.byteLength(JSON.stringify(base), 'utf8')
  const content = 'x'.repeat(MAILBOX_MAX_MESSAGE_BYTES - overhead + 1)
  const message = createMessage('from', 'captain', content)
  await assert.rejects(
    appendMailbox(root, teamId, 'captain', message),
    (error) => {
      assert.match(error.message, /message is too long/)
      const bytes = Buffer.byteLength(JSON.stringify(message), 'utf8')
      assert.match(error.message, new RegExp(`${bytes} bytes`))
      assert.match(error.message, new RegExp(`${MAILBOX_MAX_MESSAGE_BYTES}`))
      return true
    },
  )
  // 拒绝不留半写状态：文件不存在或为空。
  const file = mailboxFile(root, teamId, 'captain')
  let raw = ''
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    assert.equal(error.code, 'ENOENT')
  }
  assert.equal(raw.trim(), '')
})

test('mailbox accepts a message right at the byte limit', async (t) => {
  const root = await tempDir(t)
  const teamId = 'demo'
  const base = createMessage('from', 'captain', '')
  const overhead = Buffer.byteLength(JSON.stringify(base), 'utf8')
  const content = 'x'.repeat(MAILBOX_MAX_MESSAGE_BYTES - overhead)
  await appendMailbox(root, teamId, 'captain', createMessage('from', 'captain', content))
  const messages = await readMailbox(root, teamId, 'captain')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].content, content)
})

test('mailbox rejects a message when the recipient inbox is full', async (t) => {
  const root = await tempDir(t)
  const teamId = 'demo'
  const file = mailboxFile(root, teamId, 'captain')
  const seeded = []
  for (let i = 0; i < MAILBOX_MAX_MESSAGES; i += 1) {
    seeded.push(createMessage('from', 'captain', `seed-${i}`))
  }
  await writeRawMailbox(file, seeded)
  await assert.rejects(
    appendMailbox(root, teamId, 'captain', createMessage('from', 'captain', 'one-too-many')),
    (error) => {
      assert.match(error.message, /already holds/)
      assert.match(error.message, new RegExp(`${MAILBOX_MAX_MESSAGES}`))
      return true
    },
  )
  const messages = await readMailbox(root, teamId, 'captain')
  assert.equal(messages.length, MAILBOX_MAX_MESSAGES)
  assert.equal(messages.some((message) => message.content === 'one-too-many'), false)
})

test('concurrent appends through the team lock both survive', async (t) => {
  const root = await tempDir(t)
  const teamId = 'demo'
  const key = `${teamId}:inbox`
  await Promise.all([
    withTeamLock(key, () => appendMailbox(root, teamId, 'captain', createMessage('a', 'captain', 'first'))),
    withTeamLock(key, () => appendMailbox(root, teamId, 'captain', createMessage('b', 'captain', 'second'))),
  ])
  const messages = await readMailbox(root, teamId, 'captain')
  assert.deepEqual(messages.map((message) => message.content).sort(), ['first', 'second'])
})

test('simple append and read round-trips', async (t) => {
  const root = await tempDir(t)
  const teamId = 'demo'
  await appendMailbox(root, teamId, 'captain', createMessage('from', 'captain', 'hello'))
  const messages = await readMailbox(root, teamId, 'captain')
  assert.equal(messages.length, 1)
  assert.equal(messages[0].from, 'from')
  assert.equal(messages[0].to, 'captain')
  assert.equal(messages[0].content, 'hello')
})