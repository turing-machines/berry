import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {promisify} from 'node:util'
import {isolation} from '../evals/isolation.ts'

test('a custom TMPDIR cannot expose host /tmp while explicit read fixtures remain visible',
  {skip: !isolation({read: [], write: []}), timeout: 20000}, async t => {
    const temporary = await mkdtemp('/tmp/berry-isolation-host-')
    t.after(() => rm(temporary, {recursive: true, force: true}))
    const custom = await mkdtemp(join(homedir(), '.berry-isolation-temporary-'))
    t.after(() => rm(custom, {recursive: true, force: true}))
    const hostFile = join(temporary, 'host-only.txt'), customFile = join(custom, 'host-only.txt'), visibleFile = join(custom, 'explicit-read.txt')
    await Promise.all([writeFile(hostFile, 'host-tmp-value'), writeFile(customFile, 'host-custom-value'), writeFile(visibleFile, 'explicit-read-value')])
    const probe = `
      import {readFileSync} from 'node:fs';
      const read = path => {try {return readFileSync(path, 'utf8')} catch (error) {return error.code}};
      process.stdout.write(JSON.stringify(process.argv.slice(1).map(read)));
    `
    // Select TMPDIR in a separate host process: concurrent tests retain their
    // own environment, and the real isolation owner observes the custom path.
    const launch = `
      import {spawnSync} from 'node:child_process';
      import {tmpdir} from 'node:os';
      import {isolation} from ${JSON.stringify(new URL('../evals/isolation.ts', import.meta.url).href)};
      const paths = process.argv.slice(1), boundary = isolation({read: [paths[2]], write: []});
      if (!boundary) throw new Error('Required isolation is unavailable');
      const result = spawnSync(boundary.command, [...boundary.args, '--input-type=module', '--eval', ${JSON.stringify(probe)}, ...paths],
        {encoding: 'utf8', timeout: 10000, maxBuffer: 65536});
      process.stdout.write(JSON.stringify({temporary: tmpdir(), status: result.status, signal: result.signal,
        error: result.error?.message, stdout: result.stdout, stderr: result.stderr}));
    `
    const result = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', launch, hostFile, customFile, visibleFile],
      {env: {...process.env, TMPDIR: custom}, timeout: 15000, maxBuffer: 65536})
    const observed = JSON.parse(result.stdout)
    assert.equal(observed.temporary, custom)
    assert.equal(observed.status, 0, JSON.stringify(observed))
    assert.equal(observed.signal, null)
    assert.deepEqual(JSON.parse(observed.stdout), ['ENOENT', 'ENOENT', 'explicit-read-value'])
    assert.equal(await readFile(hostFile, 'utf8'), 'host-tmp-value', 'Isolation hides the host file without modifying it')
    assert.equal(await readFile(customFile, 'utf8'), 'host-custom-value')
  })
