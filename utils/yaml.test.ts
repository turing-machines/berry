import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseYaml } from './yaml.ts'

test('authoring YAML has one strict policy for ambiguous and executable-looking syntax', () => {
  const message = 'Invalid declaration YAML'
  for (const source of ['a: 1\na: 2', 'a: !unknown value', '? [a, b]\n: value', 'a: &source [1]\nb: *source',
    '---\na: 1\n---\nb: 2', '%YAML 1.1\n---\nflag: yes']) {
    assert.throws(() => parseYaml(source, message), Error, source)
  }
  assert.deepEqual(parseYaml('1: value', message), { '1': 'value' })
  assert.deepEqual(parseYaml('enabled: true\nword: yes\n<<: literal\nbody: |\n  text', message), {
    enabled: true, word: 'yes', '<<': 'literal', body: 'text\n',
  })
})
