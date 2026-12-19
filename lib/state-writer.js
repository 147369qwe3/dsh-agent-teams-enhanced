/** Process-lifetime, fail-closed ownership of one local state directory. */
import { mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
export const WRITER_FILE = '.writer-owner.json';
const CONTROL = '.writer-control';
const key = Symbol.for('dsh-agent-teams.state-writers.v1');
const shared = globalThis;
const priorOwners = shared[key];
const owners = shared[key] ??= new Map();
export function inspectStateWriter(root) {
    let raw;
    try {
        raw = readFileSync(join(root, WRITER_FILE), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return undefined;
        throw error;
    }
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch (error) {
        throw new Error(`Unreadable writer ownership record in ${root}; stop all hosts before investigating`, { cause: error });
    }
    if (value?.version !== 1 || typeof value.token !== 'string' || value.token === ''
        || !Number.isSafeInteger(value.pid) || value.pid <= 0 || typeof value.hostname !== 'string'
        || typeof value.startedAt !== 'string')
        throw new Error(`Invalid writer ownership record in ${root}; stop all hosts before investigating`);
    return value;
}
function occupied(root, owner) {
    return new Error(`AgentTeams state directory is occupied: ${root}${owner ? ` (host ${owner.hostname}, PID ${owner.pid}, since ${owner.startedAt}, token ${owner.token})` : ''}. Only one host may write. Stop the other host; after a crash inspect with scripts/state-writer.mjs. Never remove ownership just because it is old.`);
}
function controlled(root, fn) {
    try {
        mkdirSync(join(root, CONTROL));
    }
    catch (error) {
        if (error.code === 'EEXIST')
            throw new Error(`Writer ownership operation in progress or interrupted at ${join(root, CONTROL)}; stop all hosts before manual recovery`);
        throw error;
    }
    try {
        return fn();
    }
    finally {
        rmdirSync(join(root, CONTROL));
    }
}
/** Acquire before reading mutable state, and check again at direct write entrypoints. */
export function assertStateWriter(stateRoot) {
    mkdirSync(stateRoot, { recursive: true });
    const root = realpathSync(stateRoot);
    const prior = owners.get(root);
    if (prior !== undefined) {
        if (inspectStateWriter(root)?.token !== prior.token)
            throw occupied(root);
        return;
    }
    controlled(root, () => {
        const existing = inspectStateWriter(root);
        if (existing !== undefined)
            throw occupied(root, existing);
        const owner = { version: 1, token: randomUUID(), pid: process.pid, hostname: hostname(), startedAt: new Date().toISOString() };
        // wx and a synchronous write leave an interrupted/partial claim blocked,
        // rather than allowing another host to take over an unknown writer.
        writeFileSync(join(root, WRITER_FILE), JSON.stringify(owner) + '\n', { flag: 'wx' });
        owners.set(root, owner);
    });
}
/** Explicit offline recovery; no timeout, automatic stealing, or remote-PID guess. */
export function recoverStateWriter(stateRoot, expectedToken, confirmedStopped) {
    const root = realpathSync(stateRoot);
    return controlled(root, () => {
        const owner = inspectStateWriter(root);
        if (!confirmedStopped || owner === undefined || owner.token !== expectedToken)
            throw new Error('Recovery requires the current owner token and explicit confirmation that the old host stopped');
        if (owner.hostname !== hostname())
            throw new Error('Owner is on another host; local PID checks cannot prove it stopped. Keep the record and investigate offline.');
        try {
            process.kill(owner.pid, 0);
        }
        catch (error) {
            if (error.code !== 'ESRCH')
                throw new Error('Cannot prove the old process stopped; ownership retained', { cause: error });
            const saved = join(root, `.writer-recovered-${owner.token}.json`);
            renameSync(join(root, WRITER_FILE), saved);
            return saved;
        }
        throw new Error('The recorded PID is still alive (or reused); ownership retained. Stop it and investigate before recovery.');
    });
}
// Keep ownership through plugin reload/disposal: pending callbacks may still
// run. Release only at process exit, when no asynchronous writer can resume.
if (priorOwners === undefined)
    process.once('exit', () => {
        for (const [root, owner] of owners) {
            try {
                controlled(root, () => { if (inspectStateWriter(root)?.token === owner.token)
                    unlinkSync(join(root, WRITER_FILE)); });
            }
            catch { /* retain for explicit recovery */ }
        }
    });
