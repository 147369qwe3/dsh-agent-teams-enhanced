#!/usr/bin/env node
/**
 * A Cordis reload re-runs the plugin's apply on the *same* Context object: the
 * host ships cordis 4.1.0, whose Fiber.restart() runs _unload()/_reload() on the
 * original fiber instead of building a new Context. `workspaceAuditor` keeps its
 * service in a WeakMap<Context, …>, so without a per-activation scope the second
 * mount would receive the service the previous unload already disposed, and every
 * later audit would answer "workspace audit service was disposed; retry after
 * reload" — which the quality gates read as "audit incomplete" and block on.
 *
 * `apply` therefore begins by scoping itself to `ctx.extend()`: a new owner per
 * activation, with the effects — and so the disposal — still riding the fiber.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../lib/index.js'
import { workspaceAuditor } from '../lib/workspace-audit-service.js'

test('a disposed audit owner stays with its own activation', async () => {
  const host = new Context()

  const first = workspaceAuditor(host)
  await first.dispose()

  // The unloaded activation keeps returning its own disposed service: a late
  // callback must never be able to start new work on it.
  assert.equal(workspaceAuditor(host), first, 'the unloaded Context must keep its disposed service')
  const stale = await first.audit(process.cwd(), {}, undefined)
  assert.equal(stale.gaps?.length, 1)
  assert.match(String(stale.gaps?.[0]?.reason), /workspace audit service was disposed/)

  // A fresh activation gets a fresh owner even though the fiber is the same.
  const second = workspaceAuditor(host.extend())
  assert.notEqual(second, first, 'the next activation must not inherit the disposed owner')
})

test('apply scopes itself to a child context before it installs anything', () => {
  const calls = []
  const child = new Proxy({}, {
    get(_target, key) {
      calls.push(`child.${String(key)}`)
      if (key === 'tools') return { get: () => undefined }
      return undefined
    },
  })
  const host = new Proxy({}, {
    get(_target, key) {
      calls.push(`host.${String(key)}`)
      if (key === 'extend') return () => child
      if (key === 'tools') return { get: () => undefined }
      return undefined
    },
  })

  // The body is allowed to fail once it runs past those first statements; what is
  // under test is that the guard still leads and the scope comes before any
  // registration, injection or effect.
  try {
    apply(host, {})
  } catch {
    // expected: the minimal fake host cannot satisfy the rest of apply
  }

  assert.equal(calls[0], 'host.tools', `the mutual-exclusion guard must stay first, but apply touched ${calls[0]}`)
  assert.equal(calls[1], 'host.extend', `apply continued to ${calls[1]} before scoping the context`)
})
