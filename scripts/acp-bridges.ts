import {createHash, randomUUID} from 'node:crypto'
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {build} from 'esbuild'
import {bridgeDirectory, bridgeEntry} from '../adapters/acp/bridges/release.ts'
import {harnessProfiles} from '../adapters/acp/profiles.ts'
import {guardWorkload} from './workload.ts'

// The pinned Claude release can refresh credentials in a short-lived helper
// and exit before persistence. Its long-lived native session owns refresh.
export function correctedSource(source: string): string {
  const probe = '        void this.probeCliAuthStatus();'
  const digest = createHash('sha256').update(source).digest('hex')
  if (digest !== '790992f7c7387d78a5324fcfcbf9eb79a811ebd68eb3d6161a93de34b28327a0' || source.split(probe).length !== 3)
    throw new Error('The native auth correction requires its exact reviewed upstream source')
  return source.replaceAll(probe, '        // The live native session owns authentication.')
}

// npm supplies the locked upstream packages, including their native SDKs.
// Materialize only the two executable modules. The installed runtime has no
// compiler and never searches a build tree.
export async function buildBridges(source = bridgeDirectory, destination = source): Promise<void> {
  for (const profile of harnessProfiles) {
    const output = bridgeEntry(profile, destination)
    if (!profile.bridge || !output) continue
    const pkg = join(resolve(source), 'node_modules', profile.bridge.package)
    const manifest = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'))
    if (manifest.name !== profile.bridge.package || manifest.version !== profile.bridge.version)
      throw new Error('The ACP connector differs from its selected upstream version')
    const entry = join(pkg, 'dist', 'index.js')
    const correction = profile.id === 'claude' ? correctedSource(await readFile(join(pkg, 'dist/acp-agent.js'), 'utf8')) : undefined
    let corrected = false
    const artifact = await build({absWorkingDir: resolve(source), entryPoints: [entry], outfile: output, write: false, preserveSymlinks: true,
      bundle: true, format: 'esm', platform: 'node', target: 'node24', legalComments: 'none', logLevel: 'warning',
      banner: {js: "import {createRequire as berryRequire} from 'node:module'; const require = berryRequire(import.meta.url)"},
      plugins: correction ? [{name: 'claude-session-auth', setup(builder) {
        builder.onLoad({filter: /[\\/]claude-agent-acp[\\/]dist[\\/]acp-agent\.js$/}, args => {
          if (args.path !== join(pkg, 'dist/acp-agent.js')) throw new Error('Unexpected ACP correction source')
          corrected = true
          return {contents: correction, loader: 'js', resolveDir: dirname(args.path)}
        })
      }}] : []})
    if (correction && !corrected) throw new Error('The packaged ACP module did not consume the reviewed correction')
    const bytes = artifact.outputFiles[0]!.contents, temporary = output + '.' + randomUUID()
    await mkdir(dirname(output), {recursive: true})
    try {
      await writeFile(temporary, bytes, {flag: 'wx'})
      await rename(temporary, output)
    } finally {await rm(temporary, {force: true})}
  }
}

if (import.meta.main) {await guardWorkload(); await buildBridges()}
