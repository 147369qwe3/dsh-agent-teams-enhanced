/**
 * agent_teams_find_expert 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { loadExpertIndex, searchExperts } from "./experts.js";
import { trimmedOptional } from "./tools-guards.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
export function registerFindExpertTool(env) {
    const { ctx } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_find_expert',
        description: 'Search the deployment\'s Agency expert index for a persona to brief a member with. Read-only: it scores index entries by keyword and never calls a model. Pass the returned slug as plan.members[].expert on create or as expert on add_member; the member then runs with that expert\'s identity and core mission folded into its persona.',
        parameters: {
            query: { type: 'string', required: true, description: 'What the member needs to be good at, e.g. "代码审查" or "release engineering".' },
            limit: { type: 'number', description: 'How many matches to return (1-20, default 8).' },
            division: { type: 'string', description: 'Optional division filter, e.g. engineering, research, testing.' },
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    index_path: { type: 'string', required: true },
                    problem: { type: 'string' },
                    matches: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
                                slug: { type: 'string', required: true },
                                name: { type: 'string', required: true },
                                division: { type: 'string', required: true },
                                description: { type: 'string' },
                                score: { type: 'number', required: true },
                            } } },
                },
            },
            render: (args, value) => [{
                    type: 'text',
                    text: (value.problem === undefined ? '' : `Expert index unavailable: ${value.problem}\n`)
                        + (value.matches.length === 0
                            ? `No expert matched "${args.query}". Omit expert and let the member run on its role and execution prompt.`
                            : value.matches.map(match => `${match.slug} [${match.division}] ${match.name}${match.description === '' ? '' : ` — ${match.description}`}`).join('\n')
                                + '\nSet one of these slugs as expert when creating the member. Members without a resolvable slug are rejected.'),
                }],
        },
        async execute(args) {
            const index = loadExpertIndex();
            const matches = searchExperts(args.query, {
                limit: args.limit,
                division: trimmedOptional(args.division),
                index,
            });
            return {
                index_path: index.path,
                ...index.problem === undefined ? {} : { problem: index.problem },
                matches: matches.map(match => ({
                    slug: match.slug,
                    name: match.name,
                    division: match.division,
                    ...match.description === '' ? {} : { description: match.description },
                    score: match.score,
                })),
            };
        },
    }));
}
