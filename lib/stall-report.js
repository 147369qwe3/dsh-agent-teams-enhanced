const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
/**
 * Compute the stall report for a team.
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
        const unfinished = task.dependencies.filter(dependency => {
            const prerequisite = team.tasks.find(candidate => candidate.id === dependency);
            return prerequisite === undefined || !TERMINAL.has(prerequisite.status);
        });
        // A dependency that has not finished is an honest reason to wait, and it is
        // visible in the dependency list already; it is not a stall.
        if (unfinished.length > 0)
            continue;
        const assignee = task.assignee ?? '';
        if (assignee === '') {
            diagnostics.push({ task: task.id, reason: 'no assignee: nothing will dispatch it', kind: 'stalled' });
            continue;
        }
        if (assignee === captainKey) {
            diagnostics.push({
                task: task.id,
                reason: 'assigned to the captain: it starts only when the captain claims it and does the work in the same turn',
                kind: 'stalled',
            });
            continue;
        }
        const member = memberOf(assignee);
        if (member === undefined || member.status === 'removed') {
            diagnostics.push({ task: task.id, reason: `assignee "${assignee}" is not an active member`, kind: 'stalled' });
            continue;
        }
        if (member.id === '') {
            // Never spawned: the next dispatch creates the session, so this is a
            // scheduling gap rather than a broken member.
            diagnostics.push({ task: task.id, reason: `member "${assignee}" has no session yet; the next dispatch spawns one`, kind: 'waiting' });
            continue;
        }
        if (member.lastDispatchFailure !== undefined) {
            diagnostics.push({
                task: task.id,
                reason: `member "${assignee}" could not be woken: ${member.lastDispatchFailure.reason}`,
                kind: 'stalled',
            });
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
