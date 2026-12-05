/**
 * agent_teams_preflight_discuss 工具：由 tools.ts 机械拆分而来（行为逐字保留）。
 * 闭包变量经 ToolEnv 传入；memberSelections 为晚绑定字段。
 */
import { withPreflightLedger } from "./state.js";
import { preflightStateRootOf } from "./tools-guards.js";
import { extractCleanPlan, loadPreflightDraft, wrapCleanPlan } from "./tools-preflight.js";
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
/**
 * Goal identity for the local preflight gate. Whitespace, case and trailing
 * punctuation differences describe the same goal; the plan text stays exact,
 * but a captain that rephrases a goal must not lose its own draft.
 */
function goalFingerprint(goal) {
    return goal.replace(/[\s\p{P}]+/gu, ' ').trim().toLocaleLowerCase('en-US');
}
export function registerPreflightDiscussTool(env) {
    const { config, ctx } = env;
    ctx.tools.register(defineTool({
        name: 'agent_teams_preflight_discuss',
        description: 'Prepare and review a team plan before creating any team. Use when the user explicitly requests pre-team discussion. For high-intensity work (3+ files, implementation plus independent review, repository audit, sourced research, or 15+ steps), only recommend preflight discussion and explicitly offer the user a choice; do not call this tool automatically without the user opt-in. This tool makes one or two independent planning model calls and creates no team, roster, task, child session, or dispatch. The user may proactively choose single-model mode. Passing an explicit route requires an exact confirmed route before running; when the deployment configures default preflight routes, omit every provider/model argument to reuse them without asking again. Dual-model mode needs two distinct confirmed routes. The returned plan is a draft only; after the user explicitly approves it, call agent_teams_create with approval="required" and the clean plan, then wait for normal Web approval. If discussion fails, retain the draft and let the user retry, choose single-model mode proactively, or abandon; never auto-create a team.',
        parameters: {
            goal: { type: 'string', required: true, description: 'The user goal to plan; include only task-relevant context.' },
            provider_a: { type: 'string', description: 'First exact provider route selected by the user after seeing available routes. Omit every provider/model argument to use the configured default preflight routes.' },
            model_a: { type: 'string', description: 'First exact model id selected or explicitly confirmed by the user.' },
            provider_b: { type: 'string', description: 'Second exact provider route selected by the user; choose a distinct model route for dual-model mode.' },
            model_b: { type: 'string', description: 'Second exact model id selected or explicitly confirmed by the user.' },
            confirmed: { type: 'boolean', description: 'Must be true after the user explicitly confirms the exact routes this call passes; not needed when every provider/model argument is omitted and configured defaults are used.' },
            single_model: { type: 'boolean', description: 'Set true only when the user proactively chooses single-model mode; it is available at any time (not just as a failure fallback), and when a route is passed still requires confirmed=true with an exact provider_a/model_a route; with no route passed it uses the first configured default route.' },
            approve_plan: { type: 'boolean', description: 'Set true only after the user explicitly approves the exact clean plan returned by this tool.' },
            abandon: { type: 'boolean', description: 'Set true only when the user explicitly abandons preflight; clears its local approval gate without creating a team.' },
            approved_plan: { type: 'string', description: 'Repeat the exact clean plan text after explicit user approval.' },
        },
        output: { schema: { type: 'object', additionalProperties: false, properties: {
                    status: { type: 'string', required: true },
                    suggested: { type: 'boolean', required: true },
                    plan: { type: 'string' },
                    proposals: { type: 'array', items: { type: 'string' } },
                    unresolved: { type: 'array', items: { type: 'string' } },
                    next_step: { type: 'string', required: true },
                    providers: { type: 'array', items: { type: 'string' } },
                    routes: { type: 'array', items: { type: 'string' } },
                } }, render: (_args, value) => [{ type: 'text', text: value.next_step + (value.routes === undefined ? '' : `\n\n路线：${value.routes.join(' + ')}`) + (value.plan === undefined ? '' : `\n\n${wrapCleanPlan(value.plan)}`) + (value.proposals === undefined ? '' : `\n\n保留的提案：\n${value.proposals.map(proposal => `\n${proposal}`).join('\n')}`) + (value.unresolved === undefined ? '' : `\n\n未决项：\n- ${value.unresolved.join('\n- ')}`) }] },
        async execute(args, exec) {
            const ownerId = String(exec.agent?.id ?? '');
            const stateRoot = preflightStateRootOf(exec, config);
            const goal = args.goal.trim();
            if (goal === '')
                throw new Error('preflight goal must not be empty');
            if (args.abandon === true) {
                // Abandon is an explicit destructive intent: it clears this owner's
                // outstanding draft even when the goal text is not repeated verbatim.
                // The old exact-match refusal left a failed draft blocking every new
                // goal, so the only way out was retrying the failing call.
                await withPreflightLedger(stateRoot, ownerId, ledger => {
                    delete ledger.drafts[ownerId];
                    delete ledger.approvals[ownerId];
                });
                return { status: 'abandoned', suggested: false, next_step: 'Preflight abandoned at the user request; no team was created.' };
            }
            if (args.approve_plan === true) {
                const approvedPlan = extractCleanPlan(args.approved_plan);
                await withPreflightLedger(stateRoot, ownerId, ledger => {
                    const draft = ledger.drafts[ownerId];
                    if (draft === undefined || draft.status !== 'draft' || draft.plan !== approvedPlan || goalFingerprint(draft.goal) !== goalFingerprint(goal))
                        throw new Error('approved plan must exactly match the latest clean preflight draft for this goal; failed discussions require a successful retry before approval');
                    ledger.approvals[ownerId] = { ownerId, goal, plan: draft.plan, attempt: draft.attempt };
                });
                const draft = (await loadPreflightDraft(stateRoot, ownerId));
                return { status: 'plan_approved', suggested: false, plan: draft.plan, next_step: 'Exact plan approval is bound to this captain. Call agent_teams_create with approval="required" and description set to the clean plan text that was wrapped between the BEGIN/END CLEAN PLAN markers (without the markers and without surrounding instructions).' };
            }
            const previousDraft = await loadPreflightDraft(stateRoot, ownerId);
            if (previousDraft !== undefined && goalFingerprint(previousDraft.goal) !== goalFingerprint(goal))
                throw new Error('resolve the outstanding preflight draft for this goal by successful retry or explicit abandon before starting a different goal');
            const attempt = (previousDraft?.attempt ?? 0) + 1;
            const highIntensity = /(?:audit|review|research|implementation|refactor|migration|跨.{0,8}文件|独立评审|仓库审计|外部取证|外部资料取证)/iu.test(goal)
                || /(?:3|[4-9]|[1-9][0-9]+)\s*(?:files|steps|个文件|步)/iu.test(goal)
                || /(?:至少|超过|跨)\s*(?:3|[4-9]|[1-9][0-9]+)\s*(?:个)?文件/iu.test(goal)
                || /(?:15|1[6-9]|[2-9][0-9]+)\s*(?:steps|步)/iu.test(goal);
            const availableProviders = ctx.llm.listProviders().map(provider => provider.id);
            const singleModel = args.single_model === true;
            const routeArgCount = [args.provider_a, args.model_a, args.provider_b, args.model_b].filter(value => value !== undefined).length;
            const awaitingModelConfirmation = async (extra) => {
                const catalogs = await Promise.all(availableProviders.map(async (provider) => ({
                    provider,
                    models: (await ctx.llm.listModels(provider)).map(model => model.id),
                })));
                const catalogText = catalogs.map(entry => `${entry.provider}: ${entry.models.join(', ')}`).join('; ');
                return { status: 'awaiting_model_confirmation', suggested: highIntensity, providers: availableProviders,
                    next_step: `请向用户展示可用模型目录：${catalogText}。队长可提出明确的两个 provider/model 选项，但必须由用户确认或自选；本工具不声称已读取/推荐队长当前路由。收到准确路由确认后设置 confirmed=true 再试。${extra}` };
            };
            const routeExists = async (provider, model) => (await ctx.llm.listModels(provider)).some(entry => entry.id === model);
            let routes;
            if (routeArgCount > 0) {
                // An explicitly passed route keeps the old contract: complete and confirmed.
                const explicitComplete = args.provider_a !== undefined && args.model_a !== undefined
                    && (singleModel || (args.provider_b !== undefined && args.model_b !== undefined));
                if (!explicitComplete || args.confirmed !== true)
                    return await awaitingModelConfirmation('');
                if (!availableProviders.includes(args.provider_a) || (!singleModel && !availableProviders.includes(args.provider_b)))
                    throw new Error('one or both preflight providers are unavailable');
                if (!singleModel && args.provider_a === args.provider_b && args.model_a === args.model_b)
                    throw new Error('dual-model discussion requires two distinct model routes');
                if (!(await routeExists(args.provider_a, args.model_a)) || (!singleModel && !(await routeExists(args.provider_b, args.model_b))))
                    throw new Error('one or both exact preflight models are unavailable on the selected providers');
                routes = singleModel
                    ? [{ provider: args.provider_a, model: args.model_a }]
                    : [{ provider: args.provider_a, model: args.model_a }, { provider: args.provider_b, model: args.model_b }];
            }
            else {
                // No route passed: reuse the owner-configured defaults that still resolve.
                const wanted = singleModel ? 1 : 2;
                const configured = (config.preflightDefaultRoutes ?? []).filter(route => typeof route?.provider === 'string' && route.provider.length > 0
                    && typeof route?.model === 'string' && route.model.length > 0);
                const usable = [];
                for (const route of configured) {
                    if (!availableProviders.includes(route.provider))
                        continue;
                    if (usable.some(existing => existing.provider === route.provider && existing.model === route.model))
                        continue;
                    if (!(await routeExists(route.provider, route.model)))
                        continue;
                    usable.push({ provider: route.provider, model: route.model });
                    if (usable.length === wanted)
                        break;
                }
                if (usable.length < wanted) {
                    const hint = configured.length === 0
                        ? ''
                        : '部署配置的默认 preflight 路线当前不可用，请说明这一点并请用户重新选择。';
                    return await awaitingModelConfirmation(hint);
                }
                routes = usable;
            }
            // A new discussion invalidates any prior approval for this owner.
            await withPreflightLedger(stateRoot, ownerId, ledger => { delete ledger.approvals[ownerId]; });
            const prompt = `You are an independent pre-team planning reviewer. Do not execute tasks or spawn agents. Propose a concise, clean staged team plan for this goal. Include a one-line goal, smallest useful roster with specific skills and model suggestions, task DAG with dependencies, verification, risks, and unresolved questions. Flag assumptions; do not invent decisions. Return plain text.\\n\\nGoal: ${goal}`;
            // Local budgets: one preflight call ends on caller cancellation, on an
            // idle stall, on a wall-clock ceiling, or when its output passes the
            // configured cap. A stalled or reasoning-heavy model used to end the whole
            // discussion at 60 s with nothing to show, so the idle budget now resets
            // on every chunk and a failed attempt is retried once with backoff.
            const timeoutMs = config.preflightTimeoutMs ?? 300000;
            const idleMs = config.preflightIdleMs ?? 150000;
            const maxChars = config.preflightMaxChars ?? 8000;
            const maxTokens = Math.max(1, config.preflightMaxTokens ?? 6000);
            const attempts = Math.max(1, config.preflightAttempts ?? 2);
            const effortId = (config.preflightReasoningEffort ?? 'low').trim();
            // Effort support is adapter metadata: query it when the runtime exposes the
            // exact-model resolver, and never fail a planning call over a missing effort.
            const resolveExact = ctx.llm.resolveModelInfo;
            const effortFor = async (route) => {
                if (effortId === '' || typeof resolveExact !== 'function')
                    return undefined;
                try {
                    const info = await resolveExact.call(ctx.llm, route.provider, route.model, exec.signal);
                    const offered = (info?.reasoning?.efforts ?? []).map(effort => String(effort.id));
                    return offered.includes(effortId) ? ReasoningEffortId(effortId) : undefined;
                }
                catch {
                    return undefined;
                }
            };
            const backoff = (ms) => new Promise(resolve => {
                if (exec.signal.aborted) {
                    resolve();
                    return;
                }
                const timer = setTimeout(() => { exec.signal.removeEventListener('abort', finish); resolve(); }, ms);
                function finish() { clearTimeout(timer); resolve(); }
                exec.signal.addEventListener('abort', finish, { once: true });
            });
            const callOnce = async (route, request, effort) => {
                const controller = new AbortController();
                const signal = AbortSignal.any([exec.signal, controller.signal]);
                const abortError = () => signal.reason instanceof Error ? signal.reason : new Error('preflight model call aborted');
                const stallError = () => new Error(`preflight model call stalled for ${idleMs} ms without output`);
                let idleTimer = setTimeout(() => controller.abort(stallError()), idleMs);
                const totalTimer = setTimeout(() => controller.abort(new Error(`preflight model call timed out after ${timeoutMs} ms`)), timeoutMs);
                const rearmIdle = () => {
                    clearTimeout(idleTimer);
                    idleTimer = setTimeout(() => controller.abort(stallError()), idleMs);
                };
                const aborted = new Promise(resolve => {
                    const onAbort = () => resolve({ error: abortError() });
                    if (signal.aborted)
                        onAbort();
                    else
                        signal.addEventListener('abort', onAbort, { once: true });
                });
                const iterator = ctx.llm.stream({
                    provider: route.provider,
                    model: route.model,
                    maxTokens,
                    ...effort === undefined ? {} : { reasoningEffort: effort },
                    signal,
                    messages: [{ role: 'user', content: [{ type: 'text', text: request }] }],
                })[Symbol.asyncIterator]();
                const chunks = [];
                let total = 0;
                try {
                    for (;;) {
                        // Race the next chunk against cancellation so the budget is enforced
                        // locally even if a provider ignores the forwarded signal.
                        const step = await Promise.race([
                            iterator.next().then(result => ({ result }), error => ({ error })),
                            aborted,
                        ]);
                        if ('error' in step)
                            throw step.error;
                        if (step.result.done)
                            break;
                        const chunk = step.result.value;
                        if (signal.aborted)
                            throw abortError();
                        rearmIdle();
                        if (chunk.type === 'text-delta') {
                            const remaining = maxChars - total;
                            if (remaining <= 0)
                                break;
                            const text = chunk.text.length > remaining ? chunk.text.slice(0, remaining) : chunk.text;
                            chunks.push(text);
                            total += text.length;
                            if (total >= maxChars)
                                break;
                        }
                        else if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
                            throw new Error(chunk.reason.failure.message);
                        }
                    }
                    return chunks.join('').trim();
                }
                finally {
                    clearTimeout(idleTimer);
                    clearTimeout(totalTimer);
                    // Cleanup is best effort: a provider that ignores cancellation must not
                    // hold the tool open after its budget already expired.
                    try {
                        await Promise.race([
                            Promise.resolve(iterator.return?.()).catch(() => undefined),
                            new Promise(resolve => setTimeout(resolve, 250)),
                        ]);
                    }
                    catch { /* stream already ended */ }
                }
            };
            const call = async (route, request) => {
                const effort = await effortFor(route);
                let failure;
                let lastAttemptWasEmpty = false;
                for (let attempt = 1; attempt <= attempts; attempt += 1) {
                    if (exec.signal.aborted)
                        throw exec.signal.reason instanceof Error ? exec.signal.reason : new Error('preflight model call aborted');
                    try {
                        const text = await callOnce(route, request, effort);
                        if (text !== '')
                            return text;
                        // An empty stream is a failure mode too: the observed 60 s timeout left
                        // both proposals empty, and one silent retry recovers a dropped response.
                        lastAttemptWasEmpty = true;
                        failure = new Error('preflight model call returned no content');
                    }
                    catch (error) {
                        lastAttemptWasEmpty = false;
                        failure = error;
                        // A caller cancellation ends the attempt loop; retrying a cancelled
                        // turn would bill another call the user already stopped.
                        if (exec.signal.aborted)
                            throw error;
                    }
                    if (attempt < attempts)
                        await backoff(Math.min(8000, 500 * 2 ** (attempt - 1)));
                }
                if (lastAttemptWasEmpty)
                    return '';
                throw failure instanceof Error ? failure : new Error(String(failure));
            };
            const results = await Promise.all(routes.map(async (route) => {
                try {
                    return { route, draft: await call(route, prompt), error: undefined };
                }
                catch (error) {
                    return { route, draft: '', error: String(error) };
                }
            }));
            const drafts = results.map(result => result.draft);
            const failures = results.filter(result => result.error !== undefined || result.draft === '');
            const failureText = failures
                .map(result => `${result.route.provider}/${result.route.model}: ${result.error ?? 'empty model response'}`)
                .join('；');
            if (failures.length === results.length) {
                await withPreflightLedger(stateRoot, ownerId, ledger => {
                    ledger.drafts[ownerId] = { goal, status: 'failed', attempt };
                });
                return {
                    status: 'discussion_failed', suggested: highIntensity,
                    plan: drafts.filter(Boolean).map((draft, index) => `## 未完成的讨论草稿 ${index + 1}\\n${draft}`).join('\\n\\n'),
                    unresolved: ['所有讨论模型都未完成；此处仅保留已收到内容，不是批准计划。'],
                    next_step: `讨论未完成，未创建正式团队。可在此基础上重试；用户也可主动选择单模型（按已确认的 provider_a/model_a 重试），或放弃。错误：${failureText}`,
                };
            }
            // One completed proposal is enough to synthesize a clean plan; the failed
            // route becomes an explicit unresolved item instead of discarding the draft
            // that did arrive.
            const secondView = drafts[1] ?? (routes.length > 1
                ? `(第二路提案未完成：${failureText}。请只基于 Proposal A 整合，并把缺失的第二视角列为未决项)`
                : '(single-model mode: synthesize Proposal A without inventing a second view)');
            let synthesis;
            try {
                synthesis = await call(routes[0], `Merge the two independent planning proposals below into one clean, concise plan. Keep only the smallest useful roster; include a goal, role-specific roster, task DAG/dependencies, verification, risks, assumptions, and unresolved questions. Preserve disagreements as unresolved items; do not invent decisions. Do not execute or spawn anything.\\n\\nGoal: ${goal}\\n\\nProposal A:\\n${drafts[0]}\\n\\nProposal B:\\n${secondView}`);
            }
            catch (error) {
                await withPreflightLedger(stateRoot, ownerId, ledger => {
                    ledger.drafts[ownerId] = { goal, status: 'failed', attempt };
                });
                return { status: 'discussion_failed', suggested: highIntensity, plan: `## Proposal A\n${drafts[0]}\n\n## Proposal B\n${drafts[1] ?? ''}`, unresolved: ['讨论观点已返回，但整合失败；此内容不是批准计划。'], next_step: `计划整合失败，未创建正式团队。可重试或放弃。错误：${String(error)}` };
            }
            if (synthesis === '') {
                await withPreflightLedger(stateRoot, ownerId, ledger => {
                    ledger.drafts[ownerId] = { goal, status: 'failed', attempt };
                });
                return { status: 'discussion_failed', suggested: highIntensity, plan: `## Proposal A\n${drafts[0]}\n\n## Proposal B\n${drafts[1] ?? ''}`, unresolved: ['整合未返回；请重试或放弃。'], next_step: '计划整合未返回内容。未创建正式团队；原始讨论仍为未批准草稿。' };
            }
            const unresolved = failures.length === 0
                ? ['模型提出的假设与分歧须向用户明确呈现；确认或补齐未决项后再请求批准。']
                : [
                    `只有部分讨论模型完成（${failureText}）；整合仅基于已收到的一路观点，缺失视角须由用户确认后再批准。`,
                    '模型提出的假设与分歧须向用户明确呈现；确认或补齐未决项后再请求批准。',
                ];
            await withPreflightLedger(stateRoot, ownerId, ledger => {
                ledger.drafts[ownerId] = { goal, status: 'draft', plan: synthesis, attempt };
            });
            return { status: 'awaiting_plan_approval', suggested: highIntensity,
                plan: synthesis,
                unresolved,
                providers: routes.map(route => route.provider),
                routes: routes.map(route => `${route.provider}/${route.model}`),
                next_step: '向用户展示整合后的干净计划及未决项。干净计划已被 BEGIN/END CLEAN PLAN 标记包裹在渲染文本中。得到明确批准后，调用本工具 approve_plan=true，并把 approved_plan 设为标记之间的纯计划文本（不含标记与外层指令），或原样传入整段带标记文本亦可；随后仅可用 agent_teams_create(approval="required", description=<同一份纯计划文本>) 创建。任何更改需重新讨论和批准。' };
        },
    }));
}
