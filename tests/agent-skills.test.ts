import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import test from 'node:test'
import {skill_check, skill_list, skill_read} from '../packages/skills/skills.ts'

test('Workspace skill reads return a whole document from one version and skip files_read_text for built-in skills', async () => {
  const header = '---\nname: example\ndescription: Example skill\n---\n'
  const lines = [...header.trimEnd().split('\n'), ...Array(996).fill('line'), 'last line']
  let version = 'one'
  const reads: number[][] = []
  const listings: string[] = []
  const dirEntries: Record<string, Array<{name: string; type: string}>> = {
    '.': [{name: '.agents', type: 'directory'}],
    '.agents': [{name: 'skills', type: 'directory'}],
    '.agents/skills': [{name: 'example', type: 'directory'}],
    '.agents/skills/example': [{name: 'SKILL.md', type: 'file'}],
  }
  const ctx = {async call(tool: string, args: {path: string; offset: number; limit: number}) {
    if (tool === 'files_list') {
      listings.push(args.path)
      return {wait: async () => ({status: 'completed', value: {entries: dirEntries[args.path] ?? [], next: null}})}
    }
    assert.equal(tool, 'files_read_text')
    assert.equal(args.path, '.agents/skills/example/SKILL.md')
    reads.push([args.offset, args.limit])
    const next = args.offset + args.limit < lines.length ? args.offset + args.limit : null
    const content = lines.slice(args.offset, args.offset + args.limit).join('\n') + (next === null ? '' : '\n')
    const value = {content, next, version: args.offset ? version : 'one'}
    return {wait: async () => ({status: 'completed', value})}
  }}
  assert.equal((await skill_read({name: 'example'}, ctx)).content, lines.join('\n'))
  assert.deepEqual(reads, [[0, 1000], [1000, 1000]])
  reads.length = 0
  assert.equal((await skill_check({path: '.agents/skills/example/SKILL.md'}, ctx)).valid, true)
  assert.deepEqual(reads, [[0, 25]])
  reads.length = 0
  const builtin = await skill_read({name: 'berry-agent-authoring'}, ctx)
  assert.equal(builtin.source, 'builtin')
  assert.deepEqual(reads, [], 'Built-in skill read must not issue failing files_read_text probes')
  listings.length = 0
  await assert.rejects(skill_read({name: 'missing'}, ctx), /Available skills: .*example/)
  assert.equal(listings.length, new Set(listings).size, 'suggestions must reuse the lookup within the same call')
  version = 'two'
  await assert.rejects(skill_read({name: 'example'}, ctx), /changed while reading/)
})

test('Built-in skills are all valid, discoverable via skill_list, and readable with companion references', async () => {
  const emptyWorkspaceCtx = {async call(tool: string) {
    assert.equal(tool, 'files_list', 'Built-in skill discovery must not read workspace files when no skill directories exist')
    return {wait: async () => ({status: 'completed', value: {entries: [], next: null}})}
  }}
  const skillsDir = join(process.cwd(), 'packages', 'skills', 'skills')
  const expectedDirs = (await readdir(skillsDir, {withFileTypes: true}))
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort()

  const {skills} = await skill_list({}, emptyWorkspaceCtx)
  const listedNames = skills.map(s => String(s.name)).sort()
  assert.deepEqual(listedNames, expectedDirs, 'Every built-in skill directory must pass frontmatter validation and appear in skill_list')

  const sw = skills.find(s => s.name === 'software-engineering') as {name: string; description: string; source: string; files: string[]} | undefined
  assert.ok(sw, 'software-engineering built-in skill must be bundled')
  assert.equal(sw.source, 'builtin')
  assert.deepEqual(sw.files, ['references/debugging-verification-review.md', 'references/design-and-refactoring.md'])

  for (const topic of [undefined, 'design-and-refactoring', 'debugging-verification-review']) {
    const read = await skill_read({name: 'software-engineering', ...(topic && {topic})}, emptyWorkspaceCtx)
    assert.equal(read.source, 'builtin')
    assert.ok(read.content.length > 200)
  }

  for (const name of expectedDirs) {
    const raw = await readFile(join(skillsDir, name, 'SKILL.md'), 'utf8')
    const checkCtx = {async call(tool: string) {
      assert.equal(tool, 'files_read_text')
      return {wait: async () => ({status: 'completed', value: {content: raw, next: null, version: 'sha256:' + '0'.repeat(64)}})}
    }}
    const checked = await skill_check({path: `.agents/skills/${name}/SKILL.md`}, checkCtx)
    assert.equal(checked.valid, true, `Built-in skill ${name} failed validation: ${checked.issues.join('; ')}`)
  }
})
