#!/usr/bin/env node
/**
 * Copy this build into the candidate package directory that the local DSH profile
 * loads through `link:`, so "released" and "running" are the same bytes.
 *
 *   node scripts/sync-candidate.mjs                 # sync into the default target
 *   node scripts/sync-candidate.mjs --check         # compare only, exit 1 on drift
 *   node scripts/sync-candidate.mjs --target <dir>  # sync somewhere else
 *
 * The copy set is `package.json.files` plus the manifest itself, which is exactly
 * what npm publishes. Anything outside that list never reaches a profile.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const DEFAULT_TARGET = 'D:/dsh-data/_agent-teams-candidate/pkg/package'
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
  const options = { target: DEFAULT_TARGET, check: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--check') {
      options.check = true
      continue
    }
    if (token === '--target') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error('--target needs a directory argument')
      options.target = value
      index += 1
      continue
    }
    throw new Error(`unknown argument: ${token}`)
  }
  return options
}

function readManifest(dir) {
  const file = path.join(dir, 'package.json')
  if (!fs.existsSync(file)) throw new Error(`no package.json under ${dir}`)
  return { file, manifest: JSON.parse(fs.readFileSync(file, 'utf8')) }
}

function copySet(manifest) {
  const files = Array.isArray(manifest.files) ? manifest.files : []
  return ['package.json', ...files]
}

function entries(dir, manifest) {
  return copySet(manifest).map(relative => ({
    relative,
    source: path.join(repoRoot, relative),
    exists: fs.existsSync(path.join(dir, relative)),
  }))
}

function stamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function missingAt(targetDir, manifest) {
  return entries(targetDir, manifest).filter(entry => !entry.exists).map(entry => entry.relative)
}

function fileDigest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function copySetFiles(manifest) {
  const files = new Set()
  const walk = (directory, prefix) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = `${prefix}/${item.name}`
      if (item.isDirectory()) walk(path.join(directory, item.name), relative)
      else files.add(relative)
    }
  }
  for (const entry of entries(repoRoot, manifest)) {
    if (fs.existsSync(entry.source) && fs.statSync(entry.source).isDirectory()) walk(entry.source, entry.relative)
    else files.add(entry.relative)
  }
  return [...files].sort()
}

function byteDriftAt(targetDir, manifest) {
  return copySetFiles(manifest).filter(relative => {
    const source = path.join(repoRoot, relative)
    const target = path.join(targetDir, relative)
    return !fs.existsSync(target) || fileDigest(source) !== fileDigest(target)
  })
}

function digestOf(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/**
 * Files named by the copy set, one entry per file (a directory entry expands to
 * everything tracked under it, so a stale `lib/index.js` cannot hide behind a
 * matching version string).
 */


function countFiles(dir) {
  let total = 0
  const walk = (current) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, item.name)
      if (item.isDirectory()) walk(full)
      else total += 1
    }
  }
  walk(dir)
  return total
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const { manifest } = readManifest(repoRoot)
  const targetDir = path.resolve(options.target)

  if (options.check) {
    if (!fs.existsSync(targetDir)) {
      console.error(`sync-candidate: target missing: ${targetDir}`)
      process.exit(1)
    }
    const installed = readManifest(targetDir).manifest
    const absent = missingAt(targetDir, manifest)
    const drifted = byteDriftAt(targetDir, manifest)
    if (installed.version === manifest.version && absent.length === 0 && drifted.length === 0) {
      console.log(`sync-candidate: ${targetDir} matches ${manifest.version} (byte-identical)`)
      return
    }
    console.error(`sync-candidate: drift at ${targetDir}`)
    console.error(`  installed version: ${installed.version}`)
    console.error(`  repo version:      ${manifest.version}`)
    if (absent.length > 0) console.error(`  missing entries:   ${absent.join(', ')}`)
    for (const relative of drifted) {
      const missing = !fs.existsSync(path.join(targetDir, relative))
      console.error(`  byte drift: ${relative}${missing ? ' (absent)' : ''}`)
    }
    process.exit(1)
  }

  if (!fs.existsSync(targetDir)) throw new Error(`target directory does not exist: ${targetDir}`)

  const previous = fs.existsSync(path.join(targetDir, 'package.json'))
    ? readManifest(targetDir).manifest.version
    : 'absent'
  const backupDir = `${targetDir}.bak-${previous}-${stamp()}`
  if (previous !== 'absent') {
    fs.cpSync(targetDir, backupDir, { recursive: true })
    console.log(`sync-candidate: previous ${previous} backed up to ${backupDir}`)
  }

  for (const entry of entries(repoRoot, manifest)) {
    if (!fs.existsSync(entry.source)) throw new Error(`copy set entry missing in repo: ${entry.relative}`)
    const destination = path.join(targetDir, entry.relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.cpSync(entry.source, destination, { recursive: true, force: true })
  }

  const installed = readManifest(targetDir).manifest
  const absent = missingAt(targetDir, installed)
  if (installed.version !== manifest.version) {
    throw new Error(`version mismatch after copy: target ${installed.version}, repo ${manifest.version}`)
  }
  if (absent.length > 0) throw new Error(`missing after copy: ${absent.join(', ')}`)

  for (const field of ['main', 'types']) {
    const value = installed[field]
    if (typeof value !== 'string') continue
    if (!fs.existsSync(path.join(targetDir, value))) throw new Error(`${field} points at a missing file: ${value}`)
  }

  console.log(`sync-candidate: ${previous} -> ${installed.version} at ${targetDir} (${countFiles(targetDir)} files)`)
  console.log('sync-candidate: restart DSH for the host to load these bytes')
}

try {
  main()
} catch (error) {
  console.error(`sync-candidate: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}