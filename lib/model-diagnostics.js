/** Public diagnostics entry: retains the historic module name without duplicating policy. */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { probeModel, cancelModelProbe, configureProbeAccounting } from "./model-probe.js";
export { probeModel, cancelModelProbe, safeModelError } from "./model-probe.js";
export function registerModelDiagnostics({ ctx, config }) {
    if (config)
        configureProbeAccounting(ctx, config);
    ctx.tools.register(defineTool({ name: 'agent_teams_probe_model', description: 'Run one short diagnostic on an exact provider/model only after the user explicitly requests it. This can consume quota. Discovery never runs a probe. Success is limited to this short text request at this moment; it proves no tool/image/context capability or future availability.', parameters: { requestId: { type: 'string', required: true }, provider: { type: 'string', required: true }, model: { type: 'string', required: true }, reasoningEffort: { type: 'string' }, confirmed: { type: 'boolean' }, cancel: { type: 'boolean' } }, output: { schema: { type: 'object', additionalProperties: false, properties: { requestId: { type: 'string', required: true }, requestStatus: { type: 'string', required: true }, result: { type: 'string', required: true } } }, render: (_a, v) => [{ type: 'text', text: v.result }] }, async execute(args, exec) { const sessionId = String(exec.agent?.id ?? ''); if (!sessionId)
            throw new Error('Probe requires an owner session.'); const result = args.cancel === true ? cancelModelProbe(ctx, { sessionId }, args.requestId) : await probeModel(ctx, { sessionId }, { ...args, confirmed: args.confirmed === true ? true : undefined }, exec.signal); return { requestId: result.requestId, requestStatus: result.requestStatus, result: JSON.stringify(result) }; } }));
}
