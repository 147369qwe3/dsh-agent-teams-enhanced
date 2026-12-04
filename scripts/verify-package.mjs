#!/usr/bin/env node

import { access, readFile } from 'node:fs/promises'

let failures = 0

function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  PASS  ${label}`)
    return
  }

  failures += 1
  console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
}

console.log('dsh-agent-teams package verification')

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const patchText = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
// The fork patch starts with an upstream override row whose `name` is a match
// assertion against @nanmicoder/dsh-agent-teams, so the first `name:` in the
// file is deliberately not ours. Only the row under `insert:` must be ours.
const patchLines = patchText.split('\n').filter(line => !/^\s*#/.test(line))
const insertIndex = patchLines.findIndex(line => /^\s*-\s*insert:\s*$/.test(line))
const patchName = insertIndex === -1
  ? undefined
  : patchLines.slice(insertIndex + 1)
    .map(line => line.match(/^\s*name:\s*(.+?)\s*$/)?.[1])
    .find(Boolean)
    ?.replace(/^(['"])(.*)\1$/, '$2')

check(
  'cordis.patch.yml inserts the published package name',
  patchName === pkg.name,
  `patch inserts ${JSON.stringify(patchName)}, package.json has ${JSON.stringify(pkg.name)}`,
)
check(
  'files[] ships the bundle patch, lib and the merged team templates',
  ['lib', 'cordis.patch.yml', 'templates'].every(entry => pkg.files?.includes(entry)),
  `files = ${JSON.stringify(pkg.files)}`,
)
check(
  'the local fork is private and never promises public access',
  pkg.private === true && pkg.publishConfig?.access !== 'public',
  `private = ${JSON.stringify(pkg.private)}, access = ${JSON.stringify(pkg.publishConfig?.access)}`,
)
const requiredPeers = Object.keys(pkg.peerDependencies ?? {})
  .filter(name => pkg.peerDependenciesMeta?.[name]?.optional !== true)
check(
  'shared runtime peers are optional for standalone profile installs',
  requiredPeers.length === 0,
  `required peers trigger pnpm warnings: ${JSON.stringify(requiredPeers)}`,
)

for (const path of ['../lib/index.js', '../lib/client.js']) {
  try {
    await access(new URL(path, import.meta.url))
    check(`${path.slice(3)} exists`, true)
  } catch {
    check(`${path.slice(3)} exists`, false)
  }
}

const clientBundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const registeredId = clientBundle.match(/__ModuleLoader__\.load\(\{\s*id:\s*"([^"]*)"/)?.[1]
check(
  'client bundle registers under the package name',
  registeredId === pkg.name,
  `bundle registers ${JSON.stringify(registeredId)}, package.json has ${JSON.stringify(pkg.name)}`,
)

if (failures > 0) {
  console.error(`\n${failures} package verification check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nPackage verification passed')
}
