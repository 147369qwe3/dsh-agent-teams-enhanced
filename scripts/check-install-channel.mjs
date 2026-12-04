/** Probe real pnpm selection in a fresh profile; metadata visibility alone is insufficient. */
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The package this probe is allowed to resolve from a registry.
 *
 * Named explicitly as the *upstream published* package, because it is not this
 * build: the enhanced fork is `private: true` and ships as a local tarball, so
 * it has no registry entry to select from. A literal here previously made a
 * renamed checkout probe a package it is not; the constant keeps the value in
 * one place and the guard below refuses the fork's own name.
 */
export const PUBLISHED_PACKAGE_NAME = '@nanmicoder/dsh-agent-teams'

const LOCAL_MANIFEST = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export async function checkInstallChannel({ pnpmCli, registry, expectedVersion, packageName = PUBLISHED_PACKAGE_NAME }) {
  if (typeof packageName !== 'string' || packageName === '') throw Error('A package name is required')
  // A private local build is never published, so "did the registry select my
  // version?" has no meaning for it: probing its own name would fail with a
  // resolution error that reads like a policy problem. Refuse it by name.
  if (packageName === LOCAL_MANIFEST.name) {
    throw Error(`${packageName} is this private local build; it is distributed as a tarball and has no registry channel to probe`)
  }
  const url = new URL(registry)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) throw Error('Use HTTPS or a loopback fixture registry')
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(expectedVersion)) throw Error('Expected an exact plugin version')
  const root = mkdtempSync(join(tmpdir(), 'agentteams-channel-'))
  const home = join(root, 'home'), project = join(root, 'profile')
  mkdirSync(home); mkdirSync(project)
  writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'agentteams-channel-probe', private: true }))
  writeFileSync(join(project, 'pnpm-workspace.yaml'), 'packages:\n  - .\nautoInstallPeers: false\n')
  const userConfig = join(home, '.npmrc')
  writeFileSync(userConfig, '')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:npm_config_|pnpm_config_|node_auth_token$)/i.test(key)))
  Object.assign(env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, 'config'), XDG_CACHE_HOME: join(home, 'cache'), PNPM_HOME: join(home, 'pnpm'), npm_config_userconfig: userConfig })
  async function run(args) {
    return new Promise((accept, reject) => {
      const child = spawn(process.execPath, [resolve(pnpmCli), ...args], { cwd: project, env, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = '', timedOut = false
      const append = data => { output = (output + data).slice(-16384) }
      child.stdout.on('data', append); child.stderr.on('data', append)
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 120000)
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('close', code => { clearTimeout(timer); accept({ code, timedOut, output }) })
    })
  }
  try {
    const version = await run(['--version'])
    if (version.code !== 0 || version.timedOut) throw Error('Cannot identify pnpm: ' + version.output)
    const selected = await run(['add', `${packageName}@latest`, '--save-exact', '--lockfile-only', '--ignore-scripts', `--registry=${registry}`, '--config.fetch-retries=0'])
    if (selected.code !== 0 || selected.timedOut) throw Error('Package resolution failed: ' + selected.output)
    const resolvedVersion = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).dependencies?.[packageName]
    if (!resolvedVersion || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(resolvedVersion)) throw Error('pnpm did not save an exact selected version')
    return { registry, pnpmVersion: version.output.trim(), requested: `${packageName}@latest`, expectedVersion, resolvedVersion, ready: resolvedVersion === expectedVersion, scope: 'Fresh-profile version resolution only; does not prove host activation or native Desktop UI.' }
  } finally { rmSync(root, { recursive: true, force: true }) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flags = new Map()
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i], value = process.argv[i + 1]
    if (!['--pnpm-cli', '--registry', '--expected-version', '--package-name'].includes(key) || !value || flags.has(key)) throw Error('Invalid arguments')
    flags.set(key, value)
  }
  if (!['--pnpm-cli', '--registry', '--expected-version'].every(key => flags.has(key))) throw Error('Required: --pnpm-cli <pnpm.mjs> --registry <url> --expected-version <version> [--package-name <name>]')
  const result = await checkInstallChannel({
    pnpmCli: flags.get('--pnpm-cli'),
    registry: flags.get('--registry'),
    expectedVersion: flags.get('--expected-version'),
    ...(flags.has('--package-name') ? { packageName: flags.get('--package-name') } : {}),
  })
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.ready ? 0 : 1
}
