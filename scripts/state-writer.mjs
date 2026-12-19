#!/usr/bin/env node
import { inspectStateWriter, recoverStateWriter } from '../lib/state-writer.js'
const args = process.argv.slice(2)
const [root, action, token, confirmation] = args
try {
  if (!root || (action !== undefined && action !== '--recover') || (action === undefined && args.length !== 1)
    || (action === '--recover' && (args.length !== 4 || confirmation !== '--confirm-stopped'))) {
    throw new Error('Usage: node scripts/state-writer.mjs <state-root> [--recover <current-token> --confirm-stopped]. Stop every old host first. Inspect without flags before recovery.')
  }
  if (action === '--recover') console.log(JSON.stringify({ recovered: recoverStateWriter(root, token, true) }))
  else console.log(JSON.stringify({ owner: inspectStateWriter(root) ?? null }, null, 2))
} catch (error) { console.error(error.message); process.exitCode = 1 }
