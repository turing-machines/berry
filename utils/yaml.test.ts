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

test('an unquoted colon in a plain value explains its repair', () => {
  const source = 'name: reply\ndescription: Write a reply beginning with BILLING: then the answer\n'
  assert.throws(() => parseYaml(source, 'Invalid declaration YAML'),
    /Nested mappings are not allowed[\s\S]*Put the whole value in quotes or write it as a block scalar/)
  // The repair the diagnostic names is accepted, and other errors keep their own message.
  assert.deepEqual(parseYaml('description: "Begin with BILLING: then the answer"', 'x'), {description: 'Begin with BILLING: then the answer'})
  assert.throws(() => parseYaml('a: [1, 2', 'x'), (error: Error) => !error.message.includes('block scalar'))
})
