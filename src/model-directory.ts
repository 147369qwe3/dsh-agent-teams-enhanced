/** Teams model directory and exact-route validation. Catalogs are advisory. */
import type { Context } from '@deepseek-ai/cordis'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'

export interface ExactRoute { provider: string; model: string; reasoningEffort?: string }
interface ModelInfo {
  provider?: string
  id: string
  name?: string
  inputModalities?: readonly string[]
  reasoning?: { efforts: readonly { id: unknown; name?: string }[]; defaultEffort?: unknown }
}
interface ModelService {
  listProviders?: () => readonly { id: string; name?: string }[]
  listModels?: (provider: string) => Promise<readonly ModelInfo[]>
  resolveModelInfo?: (provider: string, model: string, signal?: AbortSignal) => Promise<ModelInfo>
  resolveCallConfig?: (config: ExactRoute, signal?: AbortSignal) => Promise<ExactRoute>
}
const service = (ctx: Context): ModelService => ctx.llm as unknown as ModelService
export const MODEL_DIRECTORY_BOUNDARY = 'Teams uses host-owned member configuration subject to user choice, staged Web approval and owner tool policies. Native list_subagent_models authorization applies only to that native tool/session; it does not filter this directory. Catalogs are advisory; resolution is not a network, credential or quota test. No authorization is granted and no model request is made.'
export function checkModelAbort(signal?: AbortSignal): void { signal?.throwIfAborted() }
function failureCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'UNKNOWN'
}
export function routeFailure(route: ExactRoute, phase: string, error: unknown): Error {
  const code = failureCode(error)
  const message = (error instanceof Error ? error.message : String(error))
    .replace(/\bBearer\s+[^\s,;]+/giu, 'Bearer [redacted]')
    .replace(/\b(api[_-]?key|access[_-]?token|authorization|password)\s*[:=]\s*[^\s,;&]+/giu, '$1=[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]+/gu, '[redacted]')
  const next = code === 'NO_ADAPTER' ? 'Check that this exact provider is enabled in the running host.'
    : code === 'UNKNOWN_MODEL' ? 'Check the exact model ID with agent_teams_list_models; display names are not IDs.'
      : code.includes('REASONING') ? 'Query this exact route and select an advertised effort or default.'
        : /AUTH|CREDENTIAL|QUOTA|RATE_LIMIT/u.test(code) ? 'Check this provider account, credentials or quota; do not substitute another route without user choice.'
          : 'Inspect agent_teams_list_models for this exact provider/model and retry after correcting the reported cause.'
  return new Error(`Teams route ${JSON.stringify(route.provider)}/${JSON.stringify(route.model)} failed during ${phase} (code ${code}): ${message}. ${next} Native subagent Session authorization is a separate scope.`, { cause: error })
}

export interface ProviderCatalog {
  provider: string
  name: string
  registered: 'yes' | 'no' | 'unknown'
  catalog: 'not_requested' | 'available' | 'error' | 'unavailable'
  models: Array<{ provider: string; model: string; name: string; input_modalities: string[]; modalities_status: string }>
  error?: string
}
export async function readModelDirectory(ctx: Context, provider?: string, signal?: AbortSignal): Promise<ProviderCatalog[]> {
  checkModelAbort(signal)
  const llm = service(ctx)
  const providers = llm.listProviders?.call(ctx.llm)
  const selected = provider === undefined ? providers ?? [] : [{ id: provider, name: providers?.find(p => p.id === provider)?.name }]
  return Promise.all(selected.map(async entry => {
    const result: ProviderCatalog = { provider: entry.id, name: entry.name ?? entry.id,
      registered: providers === undefined ? 'unknown' : providers.some(p => p.id === entry.id) ? 'yes' : 'no',
      catalog: provider === undefined ? 'not_requested' : 'unavailable', models: [] }
    if (provider === undefined || typeof llm.listModels !== 'function') return result
    try {
      const models = await llm.listModels.call(ctx.llm, entry.id)
      checkModelAbort(signal)
      result.catalog = 'available'
      result.models = models.map(model => ({ provider: entry.id, model: model.id, name: model.name ?? model.id,
        input_modalities: [...model.inputModalities ?? []], modalities_status: model.inputModalities === undefined ? 'unknown' : 'known' }))
    } catch (error) {
      checkModelAbort(signal)
      result.catalog = 'error'
      result.error = routeFailure({ provider: entry.id, model: '*' }, 'catalog', error).message
    }
    return result
  }))
}

/** Keep exact identities; capability APIs are optional on older supported hosts. */
export async function resolveExactRoute(ctx: Context, route: ExactRoute, signal?: AbortSignal): Promise<{
  route: ExactRoute; validation: 'resolved' | 'catalog_only'; info?: ModelInfo
}> {
  checkModelAbort(signal)
  if (!route.provider.trim() || !route.model.trim()) throw new Error('Teams exact route requires non-empty provider and model IDs')
  const llm = service(ctx)
  try {
    let resolved = { ...route }
    let info: ModelInfo | undefined
    if (typeof llm.resolveCallConfig === 'function') {
      resolved = await llm.resolveCallConfig.call(ctx.llm, {
        ...route, ...route.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(route.reasoningEffort) },
      }, signal)
      checkModelAbort(signal)
    } else if (typeof llm.resolveModelInfo === 'function') {
      info = await llm.resolveModelInfo.call(ctx.llm, route.provider, route.model, signal)
      checkModelAbort(signal)
      if (route.reasoningEffort !== undefined && !info.reasoning?.efforts.some(e => String(e.id) === route.reasoningEffort)) {
        throw Object.assign(new Error(`Unsupported reasoning effort ${JSON.stringify(route.reasoningEffort)}`), { code: 'UNSUPPORTED_REASONING_EFFORT' })
      }
      if (route.reasoningEffort === undefined && info.reasoning?.defaultEffort !== undefined) resolved.reasoningEffort = String(info.reasoning.defaultEffort)
    } else {
      const catalog = (await readModelDirectory(ctx, route.provider, signal))[0]!
      if (catalog.registered === 'no') throw Object.assign(new Error('Provider has no registered adapter'), { code: 'NO_ADAPTER' })
      if (catalog.catalog !== 'available' || !catalog.models.some(m => m.model === route.model) || route.reasoningEffort !== undefined) {
        throw Object.assign(new Error('Exact route validation unavailable on this host; select an advertised model without an explicit effort, or use a tested host exposing an exact resolver'), { code: 'VALIDATION_UNAVAILABLE' })
      }
      return { route: resolved, validation: 'catalog_only' }
    }
    if (resolved.provider !== route.provider || resolved.model !== route.model || (info !== undefined && (info.id !== route.model || (info.provider !== undefined && info.provider !== route.provider)))) {
      throw Object.assign(new Error('Exact resolver changed the requested route; refusing substitution'), { code: 'ROUTE_CHANGED' })
    }
    return { route: resolved, validation: 'resolved', ...info === undefined ? {} : { info } }
  } catch (error) {
    checkModelAbort(signal)
    throw routeFailure(route, 'exact resolution', error)
  }
}

export async function inspectExactModel(ctx: Context, route: ExactRoute, signal?: AbortSignal) {
  const llm = service(ctx)
  const validated = await resolveExactRoute(ctx, route, signal)
  let info = validated.info
  if (info === undefined && typeof llm.resolveModelInfo === 'function') {
    try { info = await llm.resolveModelInfo.call(ctx.llm, route.provider, route.model, signal); checkModelAbort(signal) }
    catch (error) { checkModelAbort(signal); throw routeFailure(route, 'capability resolution', error) }
  }
  if (info !== undefined && (info.id !== route.model || (info.provider !== undefined && info.provider !== route.provider))) throw routeFailure(route, 'capability resolution', new Error('Exact resolver changed the requested identity'))
  return { provider: route.provider, model: route.model, name: info?.name ?? route.model,
    validation: validated.validation, resolution: validated.validation === 'resolved' ? 'resolved' : 'unavailable', capability_status: info === undefined ? 'unknown' : 'known',
    input_modalities: [...info?.inputModalities ?? []], modalities_status: info?.inputModalities === undefined ? 'unknown' : 'known',
    reasoning_status: info === undefined ? 'unknown' : info.reasoning === undefined ? 'unsupported' : 'known',
    efforts: (info?.reasoning?.efforts ?? []).map(e => ({ id: String(e.id), name: e.name ?? String(e.id) })),
    ...info?.reasoning?.defaultEffort === undefined ? {} : { default_effort: String(info.reasoning.defaultEffort) },
    ...validated.route.reasoningEffort === undefined ? {} : { resolved_effort: validated.route.reasoningEffort } }
}

/** Only model-only deployment defaults use catalog owner discovery. */
export async function resolveConfiguredModelOwner(ctx: Context, captainProvider: string, model: string, signal?: AbortSignal): Promise<string> {
  const providers = service(ctx).listProviders?.call(ctx.llm)
  if (providers === undefined) return captainProvider
  const catalogs = await Promise.all(providers.map(p => readModelDirectory(ctx, p.id, signal).then(rows => rows[0]!)))
  checkModelAbort(signal)
  const owners = catalogs.filter(c => c.models.some(m => m.model === model)).map(c => c.provider)
  if (owners.includes(captainProvider)) return captainProvider
  const incomplete = catalogs.filter(c => c.catalog !== 'available')
  if (owners.length === 1 && incomplete.length === 0) return owners[0]!
  const detail = incomplete.length ? `catalog incomplete (${incomplete.map(c => `${c.provider}: ${c.error ?? c.catalog}`).join('; ')})`
    : owners.length ? `owner is ambiguous (${owners.join(', ')})` : 'no configured provider advertises this exact model ID'
  throw new Error(`Cannot infer provider for configured member model ${JSON.stringify(model)}: ${detail}. Name memberLlmProvider explicitly, or pass provider + model; a catalog is not exhaustive.`)
}
