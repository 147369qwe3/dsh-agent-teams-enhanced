// 真实数据回归基准：拿本机历史团队记录跑质量门禁的只读函数，
// 把结果落成基准快照；此后每次改动跑同一命令比对，任何行为变化都会被点名。
//
//   node scripts/real-data-baseline.mjs --write   首次生成基准（需人工确认）
//   node scripts/real-data-baseline.mjs           比对基准，差异即非零退出
//
// 只读：不写任何团队目录，不修改任何团队状态。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const LIB = path.join(PKG, 'lib', 'quality-gates.js');
const BASELINE = path.join(PKG, 'scripts', 'real-data-baseline.json');
const STATE_DIR = process.env.AGENT_TEAMS_STATE_DIR
  ?? 'C:/Users/WMQ/Documents/deepseek-harness/default-workspace/.agent-teams';

const WRITE = process.argv.includes('--write');

function fail(msg) {
  console.error(`real-data-baseline: ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(LIB)) fail(`未找到构建产物 ${LIB}；先跑 pnpm build`);
if (!fs.existsSync(STATE_DIR)) fail(`未找到团队状态目录 ${STATE_DIR}（可用 AGENT_TEAMS_STATE_DIR 覆盖）`);

const qg = await import(pathToFileURL(LIB).href);

function findTeams(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) findTeams(p, out);
    else if (e.name === 'team.json') out.push(p);
  }
  return out;
}

// 只读探针：每个函数都单独 try，抛错也记进基准（错误本身就是行为的一部分）。
function probe(label, fn) {
  try {
    const v = fn();
    return { ok: true, value: v === undefined ? '(undefined)' : v };
  } catch (e) {
    return { ok: false, error: `${e?.name ?? 'Error'}: ${e?.message ?? String(e)}` };
  }
}

function snapshotTeam(file) {
  const rel = path.relative(STATE_DIR, file).replace(/\\/g, '/');
  const raw = fs.readFileSync(file, 'utf8');
  const team = JSON.parse(raw);
  const tasks = Array.isArray(team.tasks) ? team.tasks : [];
  const id = team.id ?? rel;

  const kinds = {};
  for (const t of tasks) {
    const k = qg.taskKindOf(t);
    kinds[k] = (kinds[k] ?? 0) + 1;
  }

  const perTask = tasks.map((t) => ({
    id: t.id,
    kind: qg.taskKindOf(t),
    quality: qg.isQualityKind(qg.taskKindOf(t)),
    verdictKind: qg.isVerdictKind(qg.taskKindOf(t)),
    reviewEligibility: probe('reviewEligibilityError', () => qg.reviewEligibilityError(team, t)),
    reviewChainDead: probe('reviewChainDead', () => qg.reviewChainDead(team, t)),
    reviewBlocker: probe('reviewBlocker', () => qg.reviewBlocker(team, t)),
    taskEvidenceError: probe('taskEvidenceError', () => qg.taskEvidenceError(t)),
    evaluateQualityCompletion: probe('evaluateQualityCompletion', () => qg.evaluateQualityCompletion(t, {}, team)),
    reviewedTarget: probe('reviewedTargetOf', () => {
      const target = qg.reviewedTargetOf(team, t);
      return target ? { id: target.id, kind: qg.taskKindOf(target) } : '(none)';
    }),
    verdictScopePatterns: probe('verdictScopePatterns', () => qg.verdictScopePatterns(team, t)),
    pendingWriteDependencies: probe('pendingWriteDependencies', () => qg.pendingWriteDependencies(tasks, t)),
    contractStaleness: probe('contractStaleness', () => qg.contractStaleness(t, undefined)),
    repairCoversDependency: probe('repairCoversDependency', () =>
      (t.dependencies ?? []).map((d) => ({ dep: d, covered: qg.repairCoversDependency(tasks, t, d) }))),
  }));

  const delivery = probe('canDeclareDelivery', () => qg.canDeclareDelivery(team, {}));

  return {
    team: id,
    rel,
    sha256: createHash('sha256').update(raw).digest('hex'),
    phase: team.phase ?? null,
    halted: team.halted ?? false,
    members: (team.members ?? []).length,
    taskCount: tasks.length,
    kinds,
    qualityGateSummary: probe('qualityGateSummary', () => qg.qualityGateSummary(team)),
    deliveryScopePatterns: probe('deliveryScopePatterns', () => qg.deliveryScopePatterns(team)),
    deliveryArtifactPaths: probe('deliveryArtifactPaths', () => qg.deliveryArtifactPaths(team)),
    verdictAuditNotes: probe('verdictAuditNotes', () => qg.verdictAuditNotes(team, {})),
    workOrderWarnings: probe('workOrderWarnings', () => qg.workOrderWarnings(team, undefined)),
    planQualityFollowUp: probe('planQualityFollowUp', () => qg.planQualityFollowUp(team, undefined, {})),
    coverageMatrix: probe('buildCoverageMatrix', () => qg.buildCoverageMatrix([], tasks)),
    canDeclareDelivery: delivery,
    tasks: perTask,
  };
}

const files = findTeams(STATE_DIR);
if (files.length === 0) fail(`${STATE_DIR} 下没有 team.json`);

const teams = [];
const failures = [];
for (const f of files) {
  try { teams.push(snapshotTeam(f)); }
  catch (e) { failures.push({ file: path.relative(STATE_DIR, f), error: e.message }); }
}

teams.sort((a, b) => a.rel.localeCompare(b.rel));

const gated = teams.filter((t) => {
  const s = t.qualityGateSummary;
  return s.ok && s.value?.gates === 'on';
});

const snapshot = {
  generator: 'scripts/real-data-baseline.mjs',
  source: STATE_DIR,
  teamFiles: files.length,
  teamsCaptured: teams.length,
  captureFailures: failures,
  totals: {
    tasks: teams.reduce((s, t) => s + t.taskCount, 0),
    gatedTeams: gated.length,
    ungatedTeams: teams.length - gated.length,
  },
  gatedTeamIds: gated.map((t) => t.team),
  teams,
};

if (WRITE) {
  fs.writeFileSync(BASELINE, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
  console.log(`基准已写入 ${path.relative(PKG, BASELINE)}`);
  console.log(`团队 ${snapshot.teamsCaptured} 个，任务 ${snapshot.totals.tasks} 个，启用门禁 ${snapshot.totals.gatedTeams} 个`);
  if (failures.length) console.log(`采集失败 ${failures.length} 个: ${JSON.stringify(failures)}`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) fail(`基准不存在；先跑 node scripts/real-data-baseline.mjs --write`);
const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));

// 逐字段比对，指出第一处差异的具体位置，而不是只报"不一致"。
function diff(a, b, trail, out, limit = 20) {
  if (out.length >= limit) return;
  if (a === b) return;
  const ta = a === null ? 'null' : Array.isArray(a) ? 'array' : typeof a;
  const tb = b === null ? 'null' : Array.isArray(b) ? 'array' : typeof b;
  if (ta !== tb) { out.push(`${trail}: 类型 ${ta} → ${tb}`); return; }
  if (ta === 'object' || ta === 'array') {
    const ka = Object.keys(a), kb = Object.keys(b);
    for (const k of new Set([...ka, ...kb])) {
      if (out.length >= limit) return;
      if (!(k in a)) { out.push(`${trail}.${k}: 新增`); continue; }
      if (!(k in b)) { out.push(`${trail}.${k}: 消失`); continue; }
      diff(a[k], b[k], `${trail}.${k}`, out, limit);
    }
    return;
  }
  out.push(`${trail}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
}

const diffs = [];
diff(base, snapshot, 'root', diffs, 40);

if (diffs.length === 0) {
  console.log('基准一致：行为与原始版本完全相同。');
  console.log(`团队 ${snapshot.teamsCaptured} 个，任务 ${snapshot.totals.tasks} 个，启用门禁 ${snapshot.totals.gatedTeams} 个`);
  process.exit(0);
}

console.error(`基准不一致：发现 ${diffs.length} 处差异（最多列 40 处）`);
for (const d of diffs) console.error(`  ${d}`);
console.error('\n若差异是预期改动，人工确认后重跑 --write 更新基准；否则说明拆分改变了行为。');
process.exit(2);
