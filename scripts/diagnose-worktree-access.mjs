#!/usr/bin/env node
/** Read-only Git/copy access report. Never modifies ACLs, Git state or files. */
import { access, lstat, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const run = promisify(execFile)
async function inspectPath(path) {
  const result = { path, exists: false, directory: false, readable: false, writeAccessCheck: false }
  try {
    const stat = await lstat(path)
    result.exists = true; result.directory = stat.isDirectory()
    try { await access(path, constants.R_OK); result.readable = true } catch {}
    try { await access(path, constants.W_OK); result.writeAccessCheck = true } catch {}
  } catch (error) { result.error = `${error.code ?? 'UNKNOWN'}: ${error.message}` }
  return result
}
async function inspectGit(path) {
  const result = { path }
  try {
    const query = async flag => (await run('git', ['--no-optional-locks', '-C', path, 'rev-parse', flag], { windowsHide: true, timeout: 10000 })).stdout.trim()
    result.top = await query('--show-toplevel')
    result.gitDir = await query('--absolute-git-dir')
    const common = await query('--git-common-dir')
    result.commonDir = await realpath(resolve(path, common))
    result.branch = (await run('git', ['--no-optional-locks', '-C', path, 'symbolic-ref', '--short', 'HEAD'], { windowsHide: true, timeout: 10000 })).stdout.trim()
  } catch (error) { result.error = String(error.stderr || error.message).trim() }
  return result
}

export async function diagnoseWorktreeAccess(workspace, copy) {
  const root = resolve(workspace), memberCopy = resolve(copy)
  const [mainGit, copyGit] = await Promise.all([inspectGit(root), inspectGit(memberCopy)])
  const paths = [...new Set([root, memberCopy, mainGit.gitDir, mainGit.commonDir, copyGit.gitDir, copyGit.commonDir].filter(Boolean))]
  return {
    readOnly: true, platform: process.platform, node: process.version,
    workspace: root, copy: memberCopy, mainGit, copyGit,
    sameGitRepository: mainGit.commonDir !== undefined && copyGit.commonDir !== undefined
      ? mainGit.commonDir === copyGit.commonDir : null,
    copyIsIndependentWorktree: copyGit.top !== undefined
      && resolve(copyGit.top) === memberCopy && copyGit.gitDir !== mainGit.gitDir
      && copyGit.commonDir !== undefined && copyGit.commonDir === mainGit.commonDir,
    paths: await Promise.all(paths.map(inspectPath)),
    writeProven: false, memberActivationProven: false,
    guidance: [
      'fs.access(W_OK) is advisory, especially for Windows ACLs. Read access and this report do not prove writes, commits or sandbox activation will succeed.',
      'Check the member copy AND the shared Git metadata shown above. A linked copy may be readable while the shared metadata is not writable.',
      'For SetNamedSecurityInfoW / Win32 5, preserve the exact error and inspect the listed paths with Windows Get-Acl -LiteralPath. Do not grant Everyone permissions or run recursive ACL resets.',
      'Preserve existing branches and team records. After an authorized permission repair, validate a new disposable team/copy first; do not overwrite historical task state.',
    ],
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2)
  if (args.length !== 4 || args[0] !== '--workspace' || args[2] !== '--copy') {
    console.error('Usage: node scripts/diagnose-worktree-access.mjs --workspace <main-repo> --copy <member-copy>')
    process.exitCode = 2
  } else {
    console.log(JSON.stringify(await diagnoseWorktreeAccess(args[1], args[3]), null, 2))
  }
}
