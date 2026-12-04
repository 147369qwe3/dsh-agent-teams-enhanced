/**
 * 阶段四①：worktree 隔离（施工图 docs/worktree-design.md）。
 * 团队 opt-in（isolation:"worktree"）后，成员在独立 git 工作副本里干活；
 * 成果通过 agent_teams_land 合回主工作区并在主树重跑验收才算落地。
 * 默认关闭时本模块不被调用，行为与旧版完全一致。
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { readdir, access } from 'node:fs/promises';
const execFileAsync = promisify(execFile);
async function git(workspace, args) {
    try {
        const { stdout } = await execFileAsync('git', [...args], { cwd: workspace, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        return stdout.trim();
    }
    catch (error) {
        const stderr = error.stderr;
        throw new Error(`git ${args[0]} failed: ${typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : String(error)}`);
    }
}
export function worktreeBranch(teamId, memberName) {
    return `teams/${teamId}/${memberName}`;
}
export function worktreePath(stateRoot, teamId, memberName) {
    return join(stateRoot, 'worktrees', teamId, memberName);
}
/** The workspace must be a git repository with a clean tree before isolation or landing. */
export async function assertGitReady(workspace) {
    let inside;
    try {
        inside = await git(workspace, ['rev-parse', '--is-inside-work-tree']);
    }
    catch {
        throw new Error('worktree isolation requires the workspace to be a git repository; run git init and commit first');
    }
    if (inside !== 'true')
        throw new Error('worktree isolation requires the workspace to be a git repository; run git init and commit first');
    const dirty = await git(workspace, ['status', '--porcelain']);
    if (dirty !== '')
        throw new Error('worktree isolation requires a clean git tree; commit or stash your changes first');
}
/** Idempotent: reuse an existing copy, recreate a missing one from the branch or HEAD. */
export async function ensureWorktree(workspace, stateRoot, teamId, memberName) {
    const path = worktreePath(stateRoot, teamId, memberName);
    const branch = worktreeBranch(teamId, memberName);
    try {
        await access(path);
        return path;
    }
    catch { /* create below */ }
    const branchExists = await git(workspace, ['branch', '--list', branch]) !== '';
    if (branchExists)
        await git(workspace, ['worktree', 'add', path, branch]);
    else
        await git(workspace, ['worktree', 'add', '-b', branch, path, 'HEAD']);
    return path;
}
/** Merge the member branch into the main workspace. Conflicts abort the merge and keep the branch. */
export async function landMemberBranch(workspace, teamId, memberName) {
    const branch = worktreeBranch(teamId, memberName);
    if (await git(workspace, ['branch', '--list', branch]) === '') {
        return { ok: false, reason: `no branch ${branch}: this member has no worktree work to land` };
    }
    await assertGitReady(workspace);
    try {
        await git(workspace, ['merge', '--no-ff', branch, '-m', `agent-teams: land ${memberName} of ${teamId}`]);
    }
    catch {
        const conflicts = (await git(workspace, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(line => line !== '');
        await git(workspace, ['merge', '--abort']).catch(() => undefined);
        return { ok: false, conflicts, reason: 'merge conflict; the merge was aborted, the branch is preserved, and the main workspace is untouched' };
    }
    return { ok: true, commit: await git(workspace, ['rev-parse', 'HEAD']) };
}
/** Undo a just-made land merge (main tree was verified clean before it). */
export async function rollbackLand(workspace) {
    await git(workspace, ['reset', '--hard', 'ORIG_HEAD']);
}
/** Archive-time cleanup: remove merged copies, keep unmerged branches. */
export async function cleanupTeamWorktrees(workspace, stateRoot, teamId) {
    const root = join(stateRoot, 'worktrees', teamId);
    let names;
    try {
        names = await readdir(root);
    }
    catch {
        return { removed: [], kept: [] };
    }
    const merged = (await git(workspace, ['branch', '--merged', 'HEAD']).catch(() => ''))
        // `*` marks the current branch, `+` a branch checked out in another worktree.
        .split('\n').map(line => line.replace(/^[*+]?\s+/, '').trim());
    const removed = [];
    const kept = [];
    for (const name of names) {
        const branch = worktreeBranch(teamId, name);
        if (merged.includes(branch)) {
            await git(workspace, ['worktree', 'remove', '--force', worktreePath(stateRoot, teamId, name)]).catch(() => undefined);
            await git(workspace, ['branch', '-d', branch]).catch(() => undefined);
            removed.push(name);
        }
        else {
            kept.push(branch);
        }
    }
    return { removed, kept };
}
