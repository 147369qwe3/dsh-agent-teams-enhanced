// Bump the enhanced-fork version across the files that carry it, preserving
// package.json's exact byte-level encoding (no BOM, non-ASCII kept as \uXXXX).
import fs from 'node:fs'
import path from 'node:path'

const repo = process.cwd()
const OLD = '0.1.30-enhanced.15'
const NEW = '0.1.30-enhanced.16'

const targets = [
  ['package.json', 1],
  ['README.md', null],
  ['README_ZH.md', null],
  ['ENHANCED.md', null],
  ['scripts/distribution-identity.test.mjs', null],
  ['scripts/release-metadata.test.mjs', null],
]

let total = 0
for (const [file] of targets) {
  const full = path.join(repo, file)
  if (!fs.existsSync(full)) { console.log(`skip (absent): ${file}`); continue }
  const before = fs.readFileSync(full, 'utf8')
  const count = before.split(OLD).length - 1
  if (count === 0) { console.log(`${file}: no occurrences`); continue }
  const after = before.split(OLD).join(NEW)
  fs.writeFileSync(full, after, 'utf8')
  total += count
  console.log(`${file}: ${count}`)
}
console.log(`TOTAL_REPLACED=${total}`)

const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
const raw = fs.readFileSync(path.join(repo, 'package.json'))
console.log(`package.version=${pkg.version}`)
console.log(`first bytes=${raw[0]},${raw[1]},${raw[2]} non_ascii=${[...raw.toString('utf8')].filter(c => c.charCodeAt(0) > 127).length} u_escapes=${(raw.toString('utf8').match(/\\u[0-9a-fA-F]{4}/g) || []).length}`)