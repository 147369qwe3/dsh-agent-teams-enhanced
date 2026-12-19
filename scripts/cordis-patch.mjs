#!/usr/bin/env node
/**
 * Build-time composer for `cordis.patch.yml`.
 *
 * The enhanced fork ships five team templates as data (`templates/*.json`)
 * and one host row. Users must not have to paste JSON into their own profile
 * patch to use a template, so the templates are merged into the bundle patch
 * that `dsh plugin add` already reconciles.
 *
 * Rules this file enforces (each one has a test in cordis-patch.test.mjs):
 *
 * 1. the patch inserts exactly one independent fork row and does NOT emit a
 *    `disabled: true` override for the upstream AgentTeams row. A disable
 *    override that matches nothing (the clean-install case) is reported by the
 *    host loader as an unmatched patch, and on cordis 4.2.x that warning path
 *    throws (`ctx.root` is inject-only) and aborts the whole plugin tree. When
 *    the upstream bundle IS installed, `src/activation-guard.ts` refuses the
 *    mount because both implementations claim the same `agent_teams_*` names —
 *    a loud error, never a silent double registration;
 * 2. `profiles` and `toolPolicies` merge by key: identical values collapse to
 *    one entry, different values under the same key abort the build instead of
 *    letting one template silently win;
 * 3. every `tool_policy` a profile member names must exist in the merged
 *    policies, and every seed task must name a member of the same profile —
 *    a dangling reference would only surface when a team is created;
 * 4. the emitted YAML is byte-stable: sorted keys, no timestamps, no absolute
 *    paths, so a rebuild of unchanged inputs produces an identical file.
 *
 * Templates stay route-free: they must not carry provider/model/credential or
 * session fields. Members inherit the target machine's routing by omission.
 *
 * CLI: `node scripts/cordis-patch.mjs` writes the patch,
 *      `node scripts/cordis-patch.mjs --check` fails when it is out of date.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Upstream row this fork must not run beside.
 *
 * Both fields describe the *other* package — the released upstream bundle — and
 * are deliberately NOT this package's name. The generated patch no longer
 * disables that row: an unmatched disable override crashes old hosts on
 * cordis 4.2.x (see the file header). Instead the fork is inserted on its own
 * and `src/activation-guard.ts` refuses the mount at runtime when the upstream
 * `agent_teams_*` names are already registered. This constant stays exported so
 * the guard message and tests can name the exact conflicting package.
 */
export const UPSTREAM_ROW = Object.freeze({
  id: 'agent-teams',
  name: '@nanmicoder/dsh-agent-teams',
})

/** Host row id of the fork. Independent from the package name on purpose. */
export const FORK_ROW_ID = 'agent-teams-enhanced'

/** Teams are read from a directory the upstream plugin never writes. */
export const FORK_STATE_DIR = '.agent-teams-enhanced'

/** Template files merged into the patch, in the order their members are listed. */
export const TEMPLATE_FILES = Object.freeze(['dev-general.json', 'code-review.json', 'research.json', 'issue-triage.json', 'tiered-roles.json'])

/** Host rows accept only these top-level keys; anything else is a template mistake. */
const TEMPLATE_KEYS = new Set(['memberMaxDepth', 'toolPolicies', 'profiles'])

/**
 * Fields that would bind a template to one machine, one account, or one
 * attempt. They belong in owner configuration, not in a shipped template.
 */
const FORBIDDEN_FIELDS = new Set([
  'provider', 'model', 'reasoning_effort', 'fallback',
  'sessionId', 'session_id', 'attemptId', 'attempt_id',
  'apiKey', 'api_key', 'token', 'password',
])

/** Package-relative template directory (also the published `files` entry). */
const TEMPLATES = new URL('../templates/', import.meta.url)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function fail(message) {
  throw new Error(`cordis.patch.yml: ${message}`)
}

/** Reject machine-bound or credential-shaped fields anywhere in a template. */
function checkFields(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => checkFields(item, `${where}[${index}]`))
    return
  }
  if (!isPlainObject(value)) return
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_FIELDS.has(key)) {
      fail(`${where}: "${key}" is machine- or account-specific and must not ship in a template`)
    }
    checkFields(item, `${where}.${key}`)
  }
}

/** Structural validation that does not depend on the plugin's own resolvers. */
function checkProfile(name, profile, policies) {
  const where = `profile "${name}"`
  if (!isPlainObject(profile)) fail(`${where} must be an object`)
  const members = profile.members
  if (!Array.isArray(members) || members.length === 0) fail(`${where} needs at least one member`)
  const names = new Set()
  for (const member of members) {
    if (!isPlainObject(member) || typeof member.name !== 'string' || member.name.trim() === '') {
      fail(`${where} has a member without a name`)
    }
    if (names.has(member.name)) fail(`${where} lists member "${member.name}" twice`)
    names.add(member.name)
    if (member.tool_policy !== undefined && !Object.hasOwn(policies, member.tool_policy)) {
      fail(`${where}: member "${member.name}" selects undeclared tool policy "${member.tool_policy}"`)
    }
  }
  // Seed tasks are optional: a captain-planning profile leaves the DAG to the captain.
  const tasks = profile.tasks ?? []
  if (!Array.isArray(tasks)) fail(`${where}.tasks must be a list`)
  const seen = new Set()
  for (const task of tasks) {
    if (!isPlainObject(task) || typeof task.id !== 'string' || task.id.trim() === '') {
      fail(`${where} has a task without an id`)
    }
    if (typeof task.subject !== 'string' || task.subject.trim() === '') {
      fail(`${where}: task "${task.id}" has no subject`)
    }
    if (task.assignee !== undefined && !names.has(task.assignee)) {
      fail(`${where}: task "${task.id}" names unknown assignee "${task.assignee}"`)
    }
    for (const dependency of task.dependencies ?? []) {
      if (!seen.has(dependency)) {
        fail(`${where}: task "${task.id}" depends on "${dependency}" which is not an earlier task of this profile`)
      }
    }
    seen.add(task.id)
  }
}

/** Merge one key: identical values collapse, different values abort the build. */
function mergeKeyed(target, incoming, kind, where) {
  for (const [key, value] of Object.entries(incoming)) {
    const existing = target[key]
    if (existing === undefined) {
      target[key] = value
      continue
    }
    if (JSON.stringify(existing) !== JSON.stringify(value)) {
      fail(`${kind} "${key}" is declared differently by ${where}; resolve the conflict in the templates instead of letting one win`)
    }
  }
}

/**
 * Merge the template files into the profile/toolPolicies dictionaries the
 * plugin config takes. Pure: takes parsed templates and returns data.
 * @param {Array<{file: string, config: unknown}>} templates parsed template files
 */
export function mergeTemplates(templates) {
  if (!Array.isArray(templates) || templates.length === 0) fail('no templates were supplied')
  const profiles = {}
  const toolPolicies = {}
  let memberMaxDepth
  for (const { file, config } of templates) {
    if (!isPlainObject(config)) fail(`${file} must contain a JSON object`)
    for (const key of Object.keys(config)) {
      if (!TEMPLATE_KEYS.has(key)) fail(`${file}: unsupported top-level key "${key}"`)
    }
    if (config.memberMaxDepth !== 0) {
      fail(`${file}: memberMaxDepth must be 0 so template members cannot delegate further`)
    }
    if (memberMaxDepth === undefined) memberMaxDepth = config.memberMaxDepth
    else if (memberMaxDepth !== config.memberMaxDepth) fail(`${file}: memberMaxDepth differs from the other templates`)
    checkFields(config, file)
    mergeKeyed(toolPolicies, config.toolPolicies ?? {}, 'tool policy', file)
    mergeKeyed(profiles, config.profiles ?? {}, 'profile', file)
  }
  if (Object.keys(profiles).length === 0) fail('the templates declare no profiles')
  for (const [name, profile] of Object.entries(profiles)) checkProfile(name, profile, toolPolicies)
  return {
    profiles: sortKeys(profiles),
    toolPolicies: sortKeys(toolPolicies),
    memberMaxDepth: memberMaxDepth ?? 0,
  }
}

/** Deterministic object key order; nested objects keep their declaration order. */
function sortKeys(record) {
  return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
}

/**
 * Complete plugin config for the fork row. Every value a template could not
 * supply is set explicitly here rather than left to the plugin defaults, so
 * the installed file documents what the profile actually runs with.
 */
export function forkConfig(merged) {
  return {
    stateDir: FORK_STATE_DIR,
    memberProvider: 'spawn',
    memberMaxDepth: merged.memberMaxDepth,
    maxMembers: 8,
    slashCommand: true,
    toolPolicies: merged.toolPolicies,
    profiles: merged.profiles,
  }
}

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.-]*$/

/** Keys stay bare where YAML allows it; scalars are JSON strings, which YAML reads identically. */
function keyText(key) {
  return PLAIN_KEY.test(key) ? key : JSON.stringify(key)
}

function scalarText(value) {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  fail(`cannot emit non-scalar value of type ${typeof value}`)
}

function isScalar(value) {
  return value === null || typeof value !== 'object'
}

/**
 * Emit one mapping entry. `dash` renders a sequence item (`- key: value`), where
 * the value's children start at the dash's content column.
 */
function emitValue(key, value, indent, out, dash) {
  const lead = dash ? `${' '.repeat(indent)}- ` : ' '.repeat(indent)
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push(`${lead}${keyText(key)}: []`)
      return
    }
    out.push(`${lead}${keyText(key)}:`)
    for (const item of value) {
      if (Array.isArray(item)) fail(`nested lists are not used by this patch (key "${key}")`)
      if (isPlainObject(item)) {
        const entries = Object.entries(item)
        if (entries.length === 0) {
          out.push(`${' '.repeat(indent + 2)}- {}`)
          continue
        }
        emitItem(entries, indent + 2, out)
        continue
      }
      out.push(`${' '.repeat(indent + 2)}- ${scalarText(item)}`)
    }
    return
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0) {
      out.push(`${lead}${keyText(key)}: {}`)
      return
    }
    out.push(`${lead}${keyText(key)}:`)
    emitMapping(entries, indent + 2, out)
    return
  }
  out.push(`${lead}${keyText(key)}: ${scalarText(value)}`)
}

/** A plain mapping: every key on its own line. */
function emitMapping(entries, indent, out) {
  for (const [key, value] of entries) emitValue(key, value, indent, out, false)
}

/** One block-sequence item: the first key shares the dash line, the rest align below it. */
function emitItem(entries, indent, out) {
  entries.forEach(([key, value], index) => {
    if (index === 0) {
      emitValue(key, value, indent, out, true)
      return
    }
    emitValue(key, value, indent + 2, out, false)
  })
}

const HEADER = `# dsh-agent-teams-enhanced bundle patch — generated by scripts/cordis-patch.mjs; do not edit.
#
# Mounts the enhanced fork as one host row. It does NOT emit a \`disabled: true\`
# override for the upstream AgentTeams row: on a clean install that override
# matches nothing, and on cordis 4.2.x the host's unmatched-patch warning path
# throws (\`ctx.root\` is inject-only) and aborts the whole plugin tree — exactly
# the old-host boot failure this patch must avoid.
#
# Install: \`dsh plugin --profile <name> add <path-to-this-package>\`. Stop the
# upstream bundle first, confirm its row is gone or inactive, then enable this
# one: both implementations register the same agent_teams_* tools, so only one
# may be active in a host. The plugin refuses to mount when those names are
# already registered (src/activation-guard.ts).
#
# The five team templates (dev-general, code-review, research, issue-triage, tiered-roles) are merged into
# \`config.profiles\`/\`config.toolPolicies\` at build time. Identical policies from
# several templates collapse to one entry; conflicting values abort the build.
# Team state lives under <workspace>/.agent-teams-enhanced, so this fork never
# reads teams written by the upstream plugin.
`

/**
 * Render the complete patch for one package name.
 * @param {{packageName: string, merged: ReturnType<typeof mergeTemplates>}} input
 */
export function renderPatch({ packageName, merged }) {
  const out = []
  // The patch file is a top-level sequence of layer operations.
  // Insert-only: a disable override for the upstream row would be an unmatched
  // patch on a clean install and crash cordis 4.2.x hosts (see file header).
  const insertRow = { id: FORK_ROW_ID, name: packageName, config: forkConfig(merged) }
  emitItem([['insert', [insertRow]]], 0, out)
  return `${HEADER}${out.join('\n')}\n`
}

/** Read the template files and the package manifest from a repository root URL. */
export function generatePatch(root = new URL('../', import.meta.url)) {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  const templates = TEMPLATE_FILES.map(file => ({
    file,
    config: JSON.parse(readFileSync(new URL(`templates/${file}`, root), 'utf8')),
  }))
  return renderPatch({ packageName: pkg.name, merged: mergeTemplates(templates) })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = new URL('../cordis.patch.yml', import.meta.url)
  const generated = generatePatch()
  const check = process.argv.slice(2).includes('--check')
  if (check) {
    let current
    try {
      current = readFileSync(target, 'utf8')
    } catch {
      console.error(`cordis.patch.yml is missing; run: node ${fileURLToPath(import.meta.url)}`)
      process.exitCode = 1
    }
    if (current !== undefined && current !== generated) {
      console.error('cordis.patch.yml is out of date with package.json/templates; run: node scripts/cordis-patch.mjs')
      process.exitCode = 1
    } else if (current !== undefined) {
      console.log('cordis.patch.yml matches package.json and the five templates')
    }
  } else {
    writeFileSync(target, generated)
    const packageName = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).name
    console.log(`Wrote cordis.patch.yml: inserts ${FORK_ROW_ID} (${packageName}) with ${TEMPLATE_FILES.length} merged profiles (no upstream disable override)`)
  }
}
