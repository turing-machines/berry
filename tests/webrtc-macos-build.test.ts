import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const recipe = fileURLToPath(new URL('../components/webrtc/native-build/build-macos.py', import.meta.url))
const preparation = fileURLToPath(new URL('../components/webrtc/native-build/prepare-macos.py', import.meta.url))
const python = spawnSync('python3', ['--version'], {encoding: 'utf8', timeout: 10000}).status === 0
const gn = process.env.BERRY_WEBRTC_GN
const prelude = `import importlib.util, pathlib, sys
sys.dont_write_bytecode = True
path = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(path.parent))
spec = importlib.util.spec_from_file_location('macos_candidate', path)
recipe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(recipe)
`

test('an explicit native GN preserves SDK path bytes and rejects JSON escaping as an exact-path control',
  {skip: !python || gn === undefined ? 'Supply BERRY_WEBRTC_GN for the actual GN parser witness' : false}, async t => {
    assert.ok(gn)
    const root = await mkdtemp(join(tmpdir(), 'berry-macos-gn-'))
    t.after(() => rm(root, {recursive: true, force: true}))
    const result = spawnSync('python3', ['-c', prelude + `
import json, subprocess
root = pathlib.Path(sys.argv[2])
gn = pathlib.Path(sys.argv[3]).resolve(strict=True)
(root / '.gn').write_text('buildconfig = "//BUILDCONFIG.gn"\\n')
(root / 'BUILDCONFIG.gn').write_text('set_default_toolchain("//:default")\\ndeclare_args() { sdk_path = "" }\\n')
(root / 'BUILD.gn').write_text('if (current_toolchain == default_toolchain) { write_file("$root_build_dir/sdk.txt", sdk_path) }\\ngroup("witness") {}\\ntoolchain("default") { tool("stamp") { command = "true {{output}}" } }\\n')
values = ['/Applications/SDK', '/Applications/Résumé 🍓/$Xcode "beta"', 'literal$0x41', chr(92) + '$Xcode', 'one' + chr(10) + 'two' + chr(9) + chr(127)]
for index, value in enumerate(values):
    literal = recipe.gn_string(value)
    assert literal.isascii(), 'Command-line locale must not change SDK bytes'
    out = 'out-' + str(index)
    result = subprocess.run([gn, 'gen', out, '--args=sdk_path=' + literal, '--fail-on-unused-args'], cwd=root, capture_output=True, text=True, timeout=10)
    assert result.returncode == 0, result.stdout + result.stderr
    assert (root / out / 'sdk.txt').read_bytes() == value.encode('utf-8')
control = subprocess.run([gn, 'gen', 'out-json', '--args=sdk_path=' + json.dumps(values[1]), '--fail-on-unused-args'], cwd=root, capture_output=True, text=True, timeout=10)
assert control.returncode != 0 or (root / 'out-json/sdk.txt').read_bytes() != values[1].encode('utf-8')
`, recipe, root, gn], {encoding: 'utf8', timeout: 20000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  })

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

test('preparation refuses archive traversal, links and duplicate entries before creating a destination',
  {skip: !python}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-macos-archives-'))
    t.after(() => rm(root, {recursive: true, force: true}))
    const result = spawnSync('python3', ['-c', prelude + `
import io, runpy, tarfile
prepare = runpy.run_path(sys.argv[3])
root = pathlib.Path(sys.argv[2])
for index, entries in enumerate([
    [('package/../outside', tarfile.REGTYPE)],
    [('package/link', tarfile.SYMTYPE)],
    [('package/file', tarfile.REGTYPE), ('package/file', tarfile.REGTYPE)],
    [('one/file', tarfile.REGTYPE), ('two/file', tarfile.REGTYPE)],
]):
    archive = root / (str(index) + '.tgz')
    with tarfile.open(archive, 'w:gz') as source:
        for name, kind in entries:
            item = tarfile.TarInfo(name)
            item.type = kind
            item.linkname = '../outside'
            source.addfile(item, io.BytesIO())
    destination = root / ('out-' + str(index))
    try:
        prepare['extract'](archive, destination)
    except RuntimeError:
        pass
    else:
        raise AssertionError('Unbounded source extraction was accepted')
    assert not destination.exists(), 'Invalid archive created a partial extracted source'
archive = root / 'valid.tgz'
with tarfile.open(archive, 'w:gz') as source:
    item = tarfile.TarInfo('package/header.h')
    item.size = 6
    source.addfile(item, io.BytesIO(b'header'))
prepare['extract'](archive, root / 'valid')
assert (root / 'valid/header.h').read_bytes() == b'header'
`, recipe, root, preparation], {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  })

test('native capture admits only the exact patched bytes and refuses other tracked source changes',
  {skip: !python}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-macos-patch-'))
    t.after(() => rm(root, {recursive: true, force: true}))
    const result = spawnSync('python3', ['-c', prelude + `
import hashlib, subprocess
root = pathlib.Path(sys.argv[2])
def git(*args, cwd=root):
    return subprocess.run(['git', '-c', 'user.name=Berry Test', '-c', 'user.email=test@example.invalid', *args], cwd=cwd, check=True, capture_output=True)
git('init')
(root / 'audio.cc').write_text('Original controlled audio source')
(root / 'other.cc').write_text('Unchanged source')
git('add', '.')
git('commit', '-m', 'Controlled source')
patched = b'Controlled patched audio source'
(root / 'audio.cc').write_bytes(patched)
recipe.INPUTS['macos']['sdkFiles'] = {'audio.cc': hashlib.sha256(patched).hexdigest()}
recipe.clean_checkout(root, patched_src=root)
(root / 'audio.cc').write_text('An unreviewed change in the patched file')
try:
    recipe.clean_checkout(root, patched_src=root)
except RuntimeError:
    pass
else:
    raise AssertionError('Additional changes inside a patched source were admitted')
(root / 'audio.cc').write_bytes(patched)
(root / 'other.cc').write_text('An unreviewed change outside the patch')
try:
    recipe.clean_checkout(root, patched_src=root)
except subprocess.CalledProcessError:
    pass
else:
    raise AssertionError('An unrelated tracked source change was admitted')
(root / 'other.cc').write_text('Unchanged source')
dependency = root / 'build'
dependency.mkdir()
git('init', cwd=dependency)
(dependency / 'config.gn').write_text('Original controlled compiler configuration')
(dependency / 'other.gn').write_text('Unchanged dependency configuration')
git('add', '.', cwd=dependency)
git('commit', '-m', 'Controlled dependency', cwd=dependency)
compiler = b'Controlled patched compiler configuration'
(dependency / 'config.gn').write_bytes(compiler)
recipe.INPUTS['macos']['sdkFiles']['build/config.gn'] = hashlib.sha256(compiler).hexdigest()
recipe.clean_checkout(dependency, patched_src=root)
(dependency / 'other.gn').write_text('An unreviewed dependency change')
try:
    recipe.clean_checkout(dependency, patched_src=root)
except subprocess.CalledProcessError:
    pass
else:
    raise AssertionError('An unrelated dependency change was admitted')
`, recipe, root], {encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  })
