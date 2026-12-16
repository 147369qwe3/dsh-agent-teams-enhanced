#!/usr/bin/env node
/**
 * Compile the member-facing briefs under `briefs/` into `src/persona-briefs.ts`.
 *
 * Why compile instead of referencing paths: a member subagent never sees the
 * skill directory, so "read briefs/review-checklist.md" is a dead link. The
 * checklist has to ship inside the persona, which is a build-time artifact —
 * `briefs/` itself is never read at runtime and is not in the package `files`
 * whitelist.
 *
 * The compression is deliberately mechanical (headings, bullets, numbered
 * rules; fenced examples, blockquotes, and the document title are dropped) so
 * the output is reproducible and reviewable in a diff. Each brief must fit the
 * per-brief budget; a source edit that overflows it fails the build instead of
 * silently truncating a judgment item in the middle.
 *
 * The generated file carries a digest of the exact sources it came from, so
 * editing `briefs/*.md` without re-running this script turns a test red.
 *
 * Usage:
 *   node scripts/build-persona-briefs.mjs           # writes src/persona-briefs.ts
 *   node scripts/build-persona-briefs.mjs --check   # exits 1 when the file is stale
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Hard cap per brief: a member prompt is not the place for a long document. */
export const MAX_BRIEF_CHARS = 900

/** Output path, relative to the package root. */
export const PERSONA_BRIEFS_PATH = 'src/persona-briefs.ts'

/**
 * One compiled brief per source. `kind` is the task kind that receives it;
 * every kind not listed here gets no brief at all (documented, not silent).
 */
export const PERSONA_BRIEF_SOURCES = [
  {
    kind: 'review',
    exportName: 'REVIEW_BRIEF',
    file: 'briefs/review-checklist.md',
    label: '评审清单',
    summary: 'kind=review：审查五轴判定项，以及"只报能指到行的问题"的证据要求。',
  },
  {
    kind: 'verification',
    exportName: 'VERIFICATION_BRIEF',
    file: 'briefs/verification.md',
    label: '验证纪律',
    summary: 'kind=verification：命令 + 退出码 + 关键输出的证据要求，以及不许删断言/改检查的红线。',
  },
  {
    kind: 'requirements',
    exportName: 'ACCEPTANCE_BRIEF',
    file: 'briefs/acceptance-templates.md',
    label: '验收条款模板',
    summary: 'kind=requirements：把每条验收写成"打开某处看到某个结果"的检查，并写清出错与不该发生什么。',
  },
]

/**
 * Drop a clause that only introduces something the compiler removed (a fenced
 * template, a blockquote example): "写成：" left alone invites an invented
 * example inside the persona.
 * @param text - one normalized line.
 * @returns the line without its trailing introducer clause, or '' when nothing remains.
 */
function dropDanglingIntroducer(text) {
  if (!/[：:]$/u.test(text)) return text
  const cut = Math.max(text.lastIndexOf('。'), text.lastIndexOf('；'), text.lastIndexOf(';'))
  return cut === -1 ? '' : text.slice(0, cut + 1)
}

/** Collapse markdown emphasis/code links to plain text, keep wording intact. */
function plainInline(value) {
  return value
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/\*\*([^*]+)\*\*/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
}

/**
 * Turn one brief markdown file into an ordered list of judgment items.
 * Drops the document title, fenced blocks (examples/output templates),
 * blockquotes (user-facing wording templates), and empty sections.
 * @param markdown - raw file content.
 * @param fallbackLabel - section name used when items precede any heading.
 * @returns {{ text: string, droppedSections: string[] }} the compressed brief.
 */
export function compressBrief(markdown, fallbackLabel = '清单') {
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n')
  const groups = []
  let current
  let inFence = false
  const openGroup = (heading) => {
    current = { heading, entries: [] }
    groups.push(current)
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence || line === '') continue
    // The document title restates the file name; the persona already says why
    // the brief is there.
    if (/^#\s/u.test(line)) continue
    const heading = /^#{2,6}\s+(.*)$/u.exec(line)
    if (heading !== null) {
      openGroup(plainInline(heading[1]))
      continue
    }
    // User-facing templates are examples, not judgment items.
    if (/^>\s?/u.test(line)) continue
    const label = /^\*\*([^*]+)\*\*$/u.exec(line)
    if (label !== null) {
      openGroup(plainInline(label[1]))
      continue
    }
    const item = /^(?:[-*]|\d+\.)\s+(.*)$/u.exec(line)
    if (item !== null) {
      if (current === undefined) openGroup(fallbackLabel)
      const entry = dropDanglingIntroducer(plainInline(item[1]))
      if (entry !== '') current.entries.push(`- ${entry}`)
      continue
    }
    if (current === undefined) openGroup(fallbackLabel)
    const entry = dropDanglingIntroducer(plainInline(line))
    if (entry !== '') current.entries.push(entry)
  }
  const rendered = groups.filter(group => group.entries.length > 0)
  const text = rendered.map(group => [`## ${group.heading}`, ...group.entries].join('\n')).join('\n')
  return { text, droppedSections: groups.filter(group => group.entries.length === 0).map(group => group.heading) }
}

/** Escape text for a single TS template literal that must survive tsc as-is. */
function templateLiteral(text) {
  return `\`${text.replace(/\\/gu, '\\\\').replace(/`/gu, '\\`').replace(/\$\{/gu, '\\${')}\``
}

function readSources() {
  return PERSONA_BRIEF_SOURCES.map((source) => ({
    ...source,
    content: readFileSync(join(ROOT, source.file), 'utf8'),
  }))
}

/**
 * Compile every brief from the current `briefs/` bytes.
 * @returns {{ digest: string, briefs: Array<{kind: string, exportName: string, file: string, text: string, summary: string, chars: number, droppedSections: string[]}> }}
 */
export function buildPersonaBriefs() {
  const sources = readSources()
  const hash = createHash('sha256')
  const briefs = []
  for (const source of sources) {
    hash.update(`${source.file}\u0000${source.content}\u0000`)
    const { text, droppedSections } = compressBrief(source.content, source.label)
    if (text === '') throw new Error(`persona-briefs: ${source.file} produced no judgment items`)
    if (text.length > MAX_BRIEF_CHARS) {
      throw new Error(
        `persona-briefs: ${source.file} compresses to ${text.length} chars, over the ${MAX_BRIEF_CHARS}-char budget; `
        + 'trim the source (examples and padding first) so every judgment item survives',
      )
    }
    briefs.push({
      kind: source.kind,
      exportName: source.exportName,
      file: source.file,
      summary: source.summary,
      text,
      chars: text.length,
      droppedSections,
    })
  }
  return { digest: `sha256:${hash.digest('hex')}`, briefs }
}

/**
 * Render the checked-in module. Deterministic: same briefs bytes in, same file
 * out, so a diff only ever means the sources changed.
 * @param built - the result of {@link buildPersonaBriefs}.
 * @returns the file content.
 */
export function renderPersonaBriefsSource(built) {
  const exports = built.briefs.map((brief) => {
    return `/** ${brief.summary} （源：${brief.file}，${brief.chars} 字符） */\nexport const ${brief.exportName} = ${templateLiteral(brief.text)}\n`
  }).join('\n')
  const mapEntries = built.briefs.map(brief => `  ${brief.kind}: ${brief.exportName},`).join('\n')
  const kindEntries = built.briefs.map(brief => `'${brief.kind}'`).join(', ')
  return `// 由脚本生成，勿手改。重新生成：node scripts/build-persona-briefs.mjs
/**
 * briefs/*.md 的编译产物：成员 persona 的运行时真源。
 *
 * 生成规则：保留每份清单的判定项与证据要求，丢掉标题、示例代码块与客套；
 * 每份硬上限 ${MAX_BRIEF_CHARS} 字符，超出时脚本报错而不是静默截断。
 * 成员看不到技能目录，所以清单必须内联进系统提示，不能靠 read 路径。
 * 源文件摘要参与同步校验：改了 briefs/ 却没重新生成，测试会红。
 */
export const PERSONA_BRIEFS_SOURCE_DIGEST = '${built.digest}'

${exports}
/**
 * 每个 task kind 内联哪份清单。未列出的 kind（implementation、repair、
 * integration、work）明确不注入：它们只按任务合同走，不套用别人的清单。
 */
export const BRIEFS_BY_KIND: Readonly<Record<string, string>> = {
${mapEntries}
}

/** 有内联清单的 kind；members.ts 用它给出"这次注入了哪些"的说明。 */
export const BRIEF_KINDS: readonly string[] = [${kindEntries}]

/**
 * 按任务 kind 取内联清单。
 * @param kind - the task kind from the assignment contract.
 * @returns the compiled brief, or undefined for kinds that deliberately carry none.
 * Only own keys explicitly emitted above are eligible. In particular, names
 * inherited from Object.prototype must never turn into accidental brief entries.
 */
export function briefForKind(kind: string | undefined): string | undefined {
  if (kind === undefined || kind === '') return undefined
  return Object.hasOwn(BRIEFS_BY_KIND, kind) ? BRIEFS_BY_KIND[kind] : undefined
}
`
}

/** Read the checked-in module, or undefined when it does not exist yet. */
export function readCheckedInPersonaBriefs() {
  try {
    return readFileSync(join(ROOT, PERSONA_BRIEFS_PATH), 'utf8')
  } catch {
    return undefined
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  const built = buildPersonaBriefs()
  const source = renderPersonaBriefsSource(built)
  if (process.argv.includes('--check')) {
    const checkedIn = readCheckedInPersonaBriefs()
    if (checkedIn !== source) {
      console.error(`${PERSONA_BRIEFS_PATH} is stale: re-run node scripts/build-persona-briefs.mjs`)
      process.exitCode = 1
    }
  } else {
    writeFileSync(join(ROOT, PERSONA_BRIEFS_PATH), source, 'utf8')
  }
  for (const brief of built.briefs) {
    console.log(`${brief.exportName.padEnd(18)} ${String(brief.chars).padStart(4)} chars  ${brief.kind.padEnd(13)} ${brief.file}`)
    if (brief.droppedSections.length > 0) {
      console.log(`  dropped empty sections: ${brief.droppedSections.join(', ')}`)
    }
  }
}
