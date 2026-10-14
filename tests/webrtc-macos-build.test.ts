import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const recipe = fileURLToPath(new URL('../components/webrtc/native-build/build-macos.py', import.meta.url))
const python = spawnSync('python3', ['--version'], {encoding: 'utf8', timeout: 10000}).status === 0
const prelude = `import importlib.util, pathlib, sys
sys.dont_write_bytecode = True
path = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(path.parent))
spec = importlib.util.spec_from_file_location('macos_candidate', path)
recipe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recipe)
`

test('native input capture distinguishes SDK content, executable modes and links, refusing external source links',
  {skip: !python || process.platform === 'win32'}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-macos-sdk-'))
    t.after(() => rm(root, {recursive: true, force: true}))
    const result = spawnSync('python3', ['-c', prelude + `
root = pathlib.Path(sys.argv[2])
sdk = root / 'sdk'
sdk.mkdir()
header = sdk / 'header.h'
header.write_text('Controlled native header')
first = recipe.inventory(sdk)
header.write_text('Changed native header')
second = recipe.inventory(sdk)
assert first != second
header.chmod(0o755)
third = recipe.inventory(sdk)
assert second != third
(sdk / 'alias.h').symlink_to('header.h')
assert third != recipe.inventory(sdk)
outside = root / 'outside.h'
outside.write_text('An uncaptured source')
(sdk / 'external.h').symlink_to('../outside.h')
try:
    recipe.inventory(sdk)
except RuntimeError as error:
    assert 'leaves its captured tree' in str(error)
else:
    raise AssertionError('External SDK source was accepted')
`, recipe, root], {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  })

test('candidate build deadlines terminate the original compiler group and retain its log',
  {skip: !python || process.platform === 'win32'}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-macos-compiler-'))
    t.after(() => rm(root, {recursive: true, force: true}))
    const result = spawnSync('python3', ['-c', prelude + `
import os, subprocess
root = pathlib.Path(sys.argv[2])
pidfile = root / 'compiler.pid'
program = "import os, pathlib, sys, time; pathlib.Path(sys.argv[1]).write_text(str(os.getpid())); print('Controlled compiler started', flush=True); time.sleep(30)"
with (root / 'compiler.log').open('w') as log:
    try:
        recipe.run_owned([sys.executable, '-c', program, str(pidfile)], root, dict(os.environ), log, 0.5)
    except subprocess.TimeoutExpired:
        pass
    else:
        raise AssertionError('A compiler exceeded its deadline')
pid = int(pidfile.read_text())
try:
    os.kill(pid, 0)
except ProcessLookupError:
    pass
else:
    raise AssertionError('The original compiler still exists')
assert 'Controlled compiler started' in (root / 'compiler.log').read_text()
`, recipe, root], {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  })

test('a non-Mac host refuses the native candidate before touching prepared inputs',
  {skip: !python || process.platform === 'darwin'}, () => {
    const result = spawnSync('python3', [recipe, '/nonexistent-native-inputs', '--cmake', '/not-a-cmake',
      '--ninja', '/not-a-ninja', '--capture-inputs', '/not-a-capture'],
    {encoding: 'utf8', timeout: 10000, maxBuffer: 65536, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}})
    assert.equal(result.status, 1)
    assert.match(result.stderr, /requires a native macOS arm64 or x64 host/)
  })
