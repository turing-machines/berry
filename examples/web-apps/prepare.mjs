import {copyFile, mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {publicSourceImports} from '../../scripts/public-package.ts'

// Refresh the distributions shipped with the examples after editing their
// framework sources. Normal berry run and berry build consume these files.
const base = fileURLToPath(new URL('.', import.meta.url))
function packageRoots(metafile) {
  return Object.keys(metafile.inputs).flatMap(file => {
    const match = resolve(base, file).match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)
    return match ? [match[1]] : []
  })
}
async function writeNotices(target, roots) {
  const notices = new Set()
  for (const root of new Set(roots)) {
    const {name, version} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    const license = (await readdir(root)).find(file => /^(license|licence|copying)([._-]|$)/i.test(file))
      ?? (name.startsWith('@react-native/') ? '../../react-native/LICENSE' : undefined)
    if (!license) throw new Error('Missing license for ' + name)
    notices.add(name + ' ' + version + '\n' + (await readFile(join(root, license), 'utf8')).trim())
  }
  await writeFile(join(target, 'NOTICES.txt'), [...notices].sort().join('\n\n') + '\n')
}
for (const entry of await readdir(base, {withFileTypes: true})) {
  const source = join(base, entry.name)
  if (!entry.isDirectory() || !existsSync(join(source, 'berry.json'))) continue
  const manifest = JSON.parse(await readFile(join(source, 'berry.json'), 'utf8'))
  const target = join(source, manifest.ui)
  await mkdir(target, {recursive: true})
  await copyFile(join(base, 'form.mjs'), join(target, 'form.mjs'))
  const dependencies = new Set()
  async function bundle(options) {
    const result = await build({...options, alias: publicSourceImports('sdk', resolve(base, '../..')), absWorkingDir: base, bundle: true, minify: true, metafile: true})
    for (const root of packageRoots(result.metafile)) dependencies.add(root)
  }
  const browser = ['app.jsx', 'app.js'].find(file => existsSync(join(source, file)))
  if (browser) {
    await bundle({entryPoints: [join(source, browser)], outfile: join(target, 'app.js'),
      define: {'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false'}})
  } else await bundle({entryPoints: [join(base, 'action.js')], outfile: join(target, 'action.js'), format: 'esm'})
  for (const [file, command] of [['render.py', 'python3'], ['render.rb', 'ruby']]) {
    if (existsSync(join(source, file))) execFileSync(command, [join(source, file), join(target, 'index.html')], {timeout: 30000})
  }
  const node = ['server.cjs', 'server.ts'].find(file => existsSync(join(source, file)))
  if (node) await bundle({entryPoints: [join(source, node)], outfile: join(target, 'server.cjs'), platform: 'node', format: 'cjs',
    supported: {'template-literal': false}})
  await writeNotices(target, dependencies)
}
