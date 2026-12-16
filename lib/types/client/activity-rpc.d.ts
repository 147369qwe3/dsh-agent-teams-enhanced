import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client';
import { type ActivityPollingRuntime } from './activity-monitor.ts';
/** Adapt authenticated Connection RPC responses to the poller's Fetch-shaped boundary. */
export declare function createActivityRpcFetch(rpc: Pick<ClientConnectionRpc, 'call'>): NonNullable<ActivityPollingRuntime['fetchState']>;
/** Submit the staged-plan approval through the authenticated owner channel. */
export declare function createApproveStagedPlan(rpc: Pick<ClientConnectionRpc, 'call'>): (sessionId: string, teamId: string) => Promise<void>;
