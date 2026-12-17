import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {isDeepStrictEqual, promisify} from 'node:util'
import {packageTarget, targetPlatform} from '../adapters/distribution/release.ts'
import {manifestSubtree, scan} from '../adapters/distribution/package.ts'
import {cliArtifact} from './cli-artifact.ts'
import {installCLI, serveCLI} from './cli-installer-fixture.ts'
import {guardWorkload, workloadWorkers} from './workload.ts'
import {joinChecks, runTests} from './test-run.ts'
import {verifyCLIRestart} from './cli-restart.ts'
import {verifyRuntimeContract} from './sdk-compatibility.ts'
import {commands} from '../cli/help.ts'
import {cliInvocation, runCli} from '../tests/fixtures/cli-process.ts'
import {RepositoryFixture} from '../evals/fixtures/repository.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const execute = promisify(execFile)

async function qualifyCLIInstallers(files: string, directory: string, repository: Awaited<ReturnType<typeof serveCLI>>) {
  const {executable, node, entry, install, launch} = await installCLI(files, directory, repository.origin)
  // An updater already installed on a user's machine launches this exact bin.
  assert.equal(entry, join(dirname(node), 'node_modules/@berry/cli/berry.js'))
  // An empty cache and an offline download host distinguish discovery from
  // the first actual use, even on a runner with Playwright already installed.
  const cache = join(directory, 'browser-cache')
  await mkdir(cache)
  const client = new Client({name: 'cli-qualification', version: '1'})
  try {
    await client.connect(new StdioClientTransport({command: node, args: [join(dirname(entry), 'adapters/browser/server.mjs')],
      cwd: directory, env: {PLAYWRIGHT_BROWSERS_PATH: cache, PLAYWRIGHT_DOWNLOAD_HOST: repository.origin}}))
    const {tools} = await client.listTools()
    assert.ok(tools.some(tool => tool.name === 'browser_tabs'))
    assert.deepEqual(await readdir(cache), [])
    await assert.rejects(client.callTool({name: 'browser_tabs', arguments: {action: 'list'}}), /Chromium installation failed/)
  } finally {await client.close()}
  await install(false)
  repository.corruptNextArchive()
  await assert.rejects(install(true), /checksum mismatch/)
  assert.match((await launch()).stdout, /^Usage: berry /)
  return {executable, node, entry}
}

// The same shipped installer is exercised with an isolated HTTP repository and
// home.
export async function qualifyCLI(output: string, directory: string, tests: readonly string[] = []) {
  const {target, files, release} = await cliArtifact(resolve(output))
  const repositoryServer = await serveCLI(files, release.build, target, true)
  try {
    const installed = await qualifyCLIInstallers(files, directory, repositoryServer)
    assert.ok(repositoryServer.resumed, 'The bootstrap installer must resume an interrupted archive')
    const tree = dirname(installed.node)
    if (process.platform === 'linux') {
      // A developer's system copy can hide a missing library from every CLI command.
      const linked = await execute(installed.node, [], {env: {LD_TRACE_LOADED_OBJECTS: '1'}, timeout: 10000})
      assert.ok(linked.stdout.includes('libatomic.so.1 => ' + join(tree, 'lib', 'libatomic.so.1') + ' ('),
        'The packaged Node must resolve its own libatomic from an empty environment')
    }
    const {node, entry} = installed
    const coverage = join(directory, 'commands')
    await mkdir(coverage)
    // Share Node's compilation cache across qualification workers and CLI children,
    // never test results. Skip when V8 coverage or explicit opt-out is active.
    const previousCompileCache = process.env.NODE_COMPILE_CACHE
    const ownCompileCache = !previousCompileCache && !process.env.NODE_V8_COVERAGE && process.env.NODE_DISABLE_COMPILE_CACHE !== '1'
      ? join(directory, 'compile-cache') : undefined
    if (ownCompileCache) {
      await mkdir(ownCompileCache)
      process.env.NODE_COMPILE_CACHE = ownCompileCache
    }
    const env: NodeJS.ProcessEnv = {...process.env, TMPDIR: directory, TMP: directory, TEMP: directory, BERRY_AUTO_UPDATE: '0',
      BERRY_CLI_ENTRY: entry, BERRY_CLI_NODE: node}
    env.BERRY_CLI_COVERAGE = JSON.stringify({directory: coverage, subject: cliInvocation(env, [])})
    try {
      // Exercise the actual installed update command against a signed, unchanged
      // feed before parallel stages read the tree, since this step swaps repository.json.
      const stable = new RepositoryFixture(join(directory, 'update-repository'))
      await stable.open()
      const selection = join(dirname(tree), 'repository.json')
      const original = await readFile(selection)
      try {
        await writeFile(selection, JSON.stringify(stable.source))
        const update = await runCli(['update', '--json'], {...env, BERRY_CONFIG_DIR: join(directory, 'update-profile')})
        assert.equal(update.code, 0, update.errors)
        assert.deepEqual(JSON.parse(update.output).installed, {build: release.build, revision: release.revision})
      } finally {
        try {await writeFile(selection, original)} finally {await stable.close()}
      }
      const journeys = ['tests/cli-source.test.ts', 'tests/cli-quickstart.test.ts', 'tests/cli-session-lifecycle.test.ts', 'tests/tui-chat.test.ts',
        'tests/shell-agent.test.ts']
      const platform = targetPlatform(target)
      const [, , terminal, result, candidate, bootstrap] = await joinChecks(workloadWorkers(), [
        () => verifyCLIRestart(installed, join(directory, 'restart'), AbortSignal.timeout(300000)),
        workers => verifyRuntimeContract(AbortSignal.timeout(300000), installed, workers),
        () => execute(installed.node, ['-e', `
          const {spawn} = require('node:module').createRequire(process.argv[1])('node-pty')
          const terminal = spawn(process.execPath, ['-e', 'console.log("CLI terminal ready")'], {env: process.env, useConptyDll: true})
          terminal.onData(data => process.stdout.write(data))
          terminal.onExit(({exitCode}) => {
            if (process.platform === 'win32') terminal.kill()
            process.exitCode = exitCode
          })
        `, installed.entry], {windowsHide: true, timeout: 10000}),
        workers => runTests(['--test', `--test-concurrency=${workers}`, '--test-timeout=180000', ...journeys.map(path => join(root, path)), ...tests], env),
        () => scan(files, platform),
        () => scan(tree, platform),
      ])
      assert.match(terminal.stdout, /CLI terminal ready/)
      await cp(join(result.directory, 'tests.tap'), join(directory, 'cli.log'))
      assert.equal(result.code, 0, 'The installed CLI must complete the local runtime journey')
      assert.equal(result.signal, null)
      const exercised = new Set((await readdir(coverage)).map(decodeURIComponent))
      assert.deepEqual(Object.keys(commands).filter(command => !exercised.has(command)), [], 'CLI commands missing a successful scenario')
      console.log('Verified ' + exercised.size + ' CLI commands through installed-package scenarios')
      // The native receipt covers the same package manifest used by the updater.
      assert.ok(!bootstrap.manifest.entries.some(file => file.path.startsWith('browsers/')), 'Chromium must stay outside the CLI archive')
      assert.ok(isDeepStrictEqual(bootstrap.manifest, manifestSubtree(candidate.manifest, 'runtime')),
        'Bootstrap and incremental updates must install the same runtime tree')
      await writeFile(join(output, 'qualified.json'), JSON.stringify({revision: release.revision, host: target, packages: {[target]: candidate.identity}}) + '\n')
    } finally {
      if (ownCompileCache) {
        if (previousCompileCache === undefined) delete process.env.NODE_COMPILE_CACHE
        else process.env.NODE_COMPILE_CACHE = previousCompileCache
      }
    }
  } finally {
    await repositoryServer.close()
  }
}

if (import.meta.main) {
  await guardWorkload()
  const [output, ...tests] = process.argv.slice(2)
  if (!output) throw new Error('Usage: npm run cli:qualify -- RELEASE_DIRECTORY [product-test ...]')
  // Keep Unix socket paths short even when the runner's checkout is deeply nested.
  const directory = await mkdtemp(join(process.platform === 'linux' ? '/tmp' : tmpdir(), 'berry-cli-qualify-'))
  const evidence = resolve('ci-evidence/cli')
  try {
    await qualifyCLI(output, directory, tests.map(path => resolve(path)))
    console.log(JSON.stringify({qualified: packageTarget(process.platform, process.arch), evidence}))
  } finally {
    await mkdir(evidence, {recursive: true})
    await cp(join(directory, 'cli.log'), join(evidence, 'cli.log')).catch(error => {if (error.code !== 'ENOENT') throw error})
    await rm(directory, {recursive: true, force: true})
  }
}
