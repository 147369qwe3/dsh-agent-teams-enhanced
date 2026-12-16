import { defineTool } from '@deepseek-ai/dsh-tools';
import { MODEL_DIRECTORY_BOUNDARY, checkModelAbort, inspectExactModel, readModelDirectory } from "./model-directory.js";
/** Read-only, captain-facing discovery. Never creates a team or dispatches work. */
export function registerListModelsTool({ ctx }) {
    ctx.tools.register(defineTool({
        name: 'agent_teams_list_models',
        description: 'Discover Teams host model routes before selecting a member or preflight model. No arguments lists registered providers; provider lists advertised exact IDs and display names; provider + model resolves that exact ID, reasoning efforts/default and input modalities. Catalogs are advisory. Native list_subagent_models Session authorization has a different scope. Does not grant authorization or test a real model request. Use exact provider/model pairs; never infer IDs from display names or split slashes in model IDs.',
        isConcurrencySafe: () => true,
        parameters: {
            provider: { type: 'string', description: 'Exact registered provider ID. Required with model.' },
            model: { type: 'string', description: 'Exact model ID (including any slashes), with provider.' },
        },
        output: { schema: { type: 'object', additionalProperties: false, properties: {
                    boundary: { type: 'string', required: true },
                    native_subagent_authorization: { type: 'string', required: true },
                    request_status: { type: 'string', required: true },
                    providers: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                provider: { type: 'string', required: true }, name: { type: 'string', required: true },
                                registered: { type: 'string', required: true }, catalog: { type: 'string', required: true }, error: { type: 'string' },
                                models: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                            provider: { type: 'string', required: true }, model: { type: 'string', required: true }, name: { type: 'string', required: true },
                                            input_modalities: { type: 'array', required: true, items: { type: 'string' } }, modalities_status: { type: 'string', required: true },
                                        } } },
                            } } },
                    exact: { type: 'object', additionalProperties: false, properties: {
                            provider: { type: 'string', required: true }, model: { type: 'string', required: true }, name: { type: 'string' },
                            catalog_membership: { type: 'string', required: true }, resolution: { type: 'string', required: true }, error: { type: 'string' },
                            validation: { type: 'string' }, capability_status: { type: 'string' }, reasoning_status: { type: 'string' },
                            input_modalities: { type: 'array', items: { type: 'string' } }, modalities_status: { type: 'string' },
                            efforts: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', required: true }, name: { type: 'string', required: true } } } },
                            default_effort: { type: 'string' }, resolved_effort: { type: 'string' },
                        } },
                } }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute(args, exec) {
            const provider = args.provider?.trim();
            const model = args.model?.trim();
            if (args.provider !== undefined && !provider)
                throw new Error('provider must not be empty');
            if (args.model !== undefined && !model)
                throw new Error('model must not be empty');
            if (model !== undefined && provider === undefined)
                throw new Error('model requires an exact provider; display names and slash prefixes are not route selectors');
            const providers = await readModelDirectory(ctx, provider, exec.signal);
            const base = { boundary: MODEL_DIRECTORY_BOUNDARY, native_subagent_authorization: 'unknown; applies to native tool only', request_status: 'not_tested', providers };
            if (provider === undefined || model === undefined)
                return base;
            const catalog = providers[0];
            const catalog_membership = catalog.catalog !== 'available' ? 'unknown' : catalog.models.some(m => m.model === model) ? 'listed' : 'not_listed';
            try {
                return { ...base, exact: { ...await inspectExactModel(ctx, { provider, model }, exec.signal), catalog_membership } };
            }
            catch (error) {
                checkModelAbort(exec.signal);
                return { ...base, exact: { provider, model, catalog_membership, resolution: 'error', error: error instanceof Error ? error.message : String(error) } };
            }
        },
    }));
}
