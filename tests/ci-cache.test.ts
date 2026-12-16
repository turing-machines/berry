import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('persistent runner inputs survive disposable workspaces without a remote cache transfer', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-ci-cache-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const action = await readFile(new URL('../.gitea/actions/ci-cache/action.yml', import.meta.url), 'utf8')
  const script = action.match(/node --input-type=module <<'JS'\n([\s\S]*?)\n        JS/)?.[1]
  assert.ok(script)
  const cache = join(root, 'cache')
  async function select(name: string) {
    const workspace = join(root, name), output = join(root, name + '.env')
    await mkdir(workspace)
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BERRY_CI_')))
    execFileSync(process.execPath, ['--input-type=module', '-e', script!], {env: {
      ...env, GITHUB_WORKSPACE: workspace, GITHUB_ENV: output,
      BERRY_CI_CACHE_ROOT: cache,
    }})
    return {workspace, env: await readFile(output, 'utf8')}
  }
  const first = await select('first')
  assert.doesNotMatch(first.env, /BERRY_CI_CACHE_KEY=/)
  assert.ok(first.env.includes('BERRY_BUILD_CACHE=' + join(cache, 'build') + '\n'))
  assert.ok(first.env.includes('NPM_CONFIG_CACHE=' + join(cache, 'npm') + '\n'))
  await mkdir(join(cache, 'npm'), {recursive: true})
  await writeFile(join(cache, 'npm/input'), 'retained dependency')
  await rm(first.workspace, {recursive: true})
  const second = await select('second')
  assert.equal(second.env, first.env)
  assert.equal(await readFile(join(cache, 'npm/input'), 'utf8'), 'retained dependency')
})
