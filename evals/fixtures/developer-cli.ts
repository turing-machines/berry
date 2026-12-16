import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {cliArtifact} from '../../scripts/cli-artifact.ts'
import {installCLI, serveCLI} from '../../scripts/cli-installer-fixture.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {runCli} from '../../tests/fixtures/cli-process.ts'
import type {TrialContext} from '../scenario.ts'

export async function developerCLI(context: TrialContext) {
  const {signal, workspace} = context
  const profile = await mkdtemp(join(context.profile, 'developer-'))
  context.defer('developer installation and credentials', () => rm(profile, {recursive: true, force: true}))
  const env: NodeJS.ProcessEnv = {BERRY_CONFIG_DIR: profile, BERRY_AUTO_UPDATE: '0', BERRY_LOG: '',
    OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', GOOGLE_API_KEY: '',
    BERRY_MCP_CONFIG: '', BERRY_ACP_CONFIG: '', BERRY_MODEL: '', BERRY_MODEL_PROVIDER: ''}
  const {target, release, files, archive} = await cliArtifact(context.input.artifact)
  const repository = await serveCLI(files, release.build, target)
  try {
    const installed = await installCLI(files, profile, repository.origin, signal)
    env.BERRY_CLI_EXECUTABLE = installed.executable
    env.BERRY_CLI_NODE = installed.node
    env.BERRY_CLI_ENTRY = installed.entry
    await context.evidence.json('cli-installation', {target, revision: release.revision, archive})
  } finally {await repository.close()}
  const cli = async (args: string[], input?: string, extra: NodeJS.ProcessEnv = {}) => {
    const result = await runCli([...args, '--json'], {...env, ...extra}, {cwd: workspace, signal, ...(input === undefined ? {} : {input})})
    assert.equal(result.code, 0, args[0] + ': ' + (result.errors || result.output))
    return JSON.parse(result.output)
  }
  const project = join(workspace, 'agent')
  await mkdir(project)
  await cli(['init', project])
  await cli(['runtime', 'use', 'local'])
  const manifest = join(project, 'berry.json'), bundle = join(workspace, 'agent.tgz')
  const declaration = JSON.parse(await readFile(manifest, 'utf8'))
  const entrypoint = join(project, declaration.main)
  let starts = 0
  return {cli, env, project, manifest, entrypoint, bundle, async byok() {
    const key = process.env.OPENROUTER_API_KEY
    assert.ok(key, 'Supply OPENROUTER_API_KEY for the live CLI journey')
    const model = context.input.model
    assert.ok(model === undefined || typeof model === 'string')
    const {models} = await cli(['runtime', 'models', ...(model ? ['generation', model] : []), '--provider', 'openrouter', '--key-stdin'], key + '\n')
    assert.ok(models.some((row: {provider: string; selected: boolean}) => row.provider === 'openrouter' && row.selected))
    await context.evidence.json('byok-selection', models)
  }, async build() {
    const checked = await cli(['check', manifest])
    assert.match(checked.sha256, /^sha256:[a-f0-9]{64}$/)
    assert.equal((await cli(['build', manifest, '--output', bundle])).sha256, checked.sha256)
  }, async open() {
    const number = ++starts
    const host = await launch({signal, after: close => context.defer('cli host', async () => {await close()})},
      profile, bundle, join(context.directory, 'sessions.sqlite'), {...env, BERRY_LOG: 'warn'})
    context.collect('host-' + number, () => context.evidence.save('host/' + number, Buffer.from(host.diagnostics()), 'application/x-ndjson').then(() => {}))
    return host
  }}
}
