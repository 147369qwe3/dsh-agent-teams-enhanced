import { pendingWriteDependencies } from "./qg-review-chain.js";
/**
 * Compute the stall report for a team.
 *
 * A task only qualifies once its dependencies are satisfied *by the rule the
 * dispatcher uses*: `pendingWriteDependencies` ignores a failed prerequisite
 * only when a completed repair replaced it. Treating every terminal status as
 * satisfied made a task whose dependency failed without a repair look ready,
 * and it was then reported as stalled for the wrong reason.
 * @param team - the persisted team state (read-only).
 * @param captainKey - the assignee value that means "the captain itself".
 * @returns the report; `stalled` is false for a team with no ready pending work.
 */
export function describeStalls(team, captainKey = 'captain') {
    const memberOf = (name) => team.members.find(member => member.name === name);
    const diagnostics = [];
    for (const task of team.tasks) {
        if (task.status !== 'pending')
            continue;
        const unfinished = pendingWriteDependencies(team.tasks, task);
        // A dependency that has not finished is an honest reason to wait, and it is
        // visible in the dependency list already; it is not a stall.
        if (unfinished.length > 0)
            continue;
        const assignee = task.assignee ?? '';
        if (assignee === '') {
            // The dispatcher has an unassigned fallback: with any available member the
            // next kick claims this task. Reporting that as a stall sent the captain
            // hunting for a fault that is only the next dispatch.
            diagnostics.push({ task: task.id, reason: 'no assignee: the next dispatch claims it for an available member', kind: 'waiting' });
            continue;
        }
        if (assignee === captainKey) {
            // Whether the captain is mid-turn is not readable from the task list, so
            // this is a wait with the action spelled out, not a broken member.
            diagnostics.push({
                task: task.id,
                reason: 'assigned to the captain: it starts when the captain claims it and does the work in the same turn',
                kind: 'waiting',
            });
            continue;
        }
        const member = memberOf(assignee);
        if (member === undefined || member.status === 'removed') {
            diagnostics.push({ task: task.id, reason: `assignee "${assignee}" is not an active member`, kind: 'stalled' });
            continue;
        }
        // A recorded refusal outranks "no session yet". A member can have no session
        // (`id === ''`, never spawned) and still carry a dispatch that was refused —
        // for example a ticket-build/scope rejection recorded by the scheduler, or a
        // member's own refused claim. Testing `id === ''` first reported that as a
        // healthy "the next dispatch spawns one" wait and silently dropped the real
        // reason. The reason may be a wake refusal *or* a claim/ticket refusal, so the
        // wording stays neutral instead of claiming the member "could not be woken".
        if (member.lastDispatchFailure !== undefined) {
            diagnostics.push({
                task: task.id,
                reason: `member "${assignee}" could not be dispatched: ${member.lastDispatchFailure.reason}`,
                kind: 'stalled',
            });
            continue;
        }
        if (member.id === '') {
            // Never spawned and no recorded failure: the next dispatch creates the
            // session, so this is a scheduling gap rather than a broken member.
            diagnostics.push({ task: task.id, reason: `member "${assignee}" has no session yet; the next dispatch spawns one`, kind: 'waiting' });
            continue;
        }
        diagnostics.push({ task: task.id, reason: `ready, not dispatched to "${assignee}" yet`, kind: 'waiting' });
    }
    const stalled = diagnostics.some(diagnostic => diagnostic.kind === 'stalled');
    const firstStalled = diagnostics.find(diagnostic => diagnostic.kind === 'stalled');
    return {
        stalled,
        diagnostics,
        ...firstStalled === undefined
            ? {}
            : { hint: `task ${firstStalled.task}: ${firstStalled.reason} — resolve that, then agent_teams_status again; do not report it as work in progress` },
    };
}
