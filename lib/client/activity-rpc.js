import { ACTIVITY_STATE_URL } from "./activity-monitor.js";
/** Adapt authenticated Connection RPC responses to the poller's Fetch-shaped boundary. */
export function createActivityRpcFetch(rpc) {
    return async (input, init) => {
        const url = new URL(input, typeof location === 'undefined' ? 'http://localhost' : location.origin);
        if (url.pathname !== ACTIVITY_STATE_URL)
            throw new Error('Unsupported activity URL');
        const result = await rpc.call('/agent-teams', 'activity', {
            session: url.searchParams.get('session') ?? undefined,
            summary: url.searchParams.get('summary') === '1',
            archived: url.searchParams.get('archived') === '1',
            generation: url.searchParams.get('generation') ?? undefined,
            ifNoneMatch: init.headers?.['if-none-match'],
        }, init.signal);
        if (!result.ok)
            throw new Error(`Activity RPC failed: ${result.error.code}`);
        const value = result.value;
        const headers = value !== null && typeof value === 'object'
            ? value
            : null;
        const notModified = headers?.notModified === true;
        return {
            ok: true,
            status: notModified ? 304 : 200,
            headers: { get: (name) => name.toLowerCase() === 'etag' && typeof headers?.etag === 'string' ? headers.etag : null },
            async json() { return { teams: headers?.teams }; },
        };
    };
}
/** Submit the staged-plan approval through the authenticated owner channel. */
export function createApproveStagedPlan(rpc) {
    return async (sessionId, teamId) => {
        const result = await rpc.call('/agent-teams', 'approve', { sessionId, teamId });
        if (!result.ok)
            throw new Error(`${result.error.code}: ${result.error.message}`);
    };
}
