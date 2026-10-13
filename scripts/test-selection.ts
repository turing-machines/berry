import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {suite} from '../evals/suite.ts'
import {testFiles} from './test-files.ts'

// A missing selection must never turn a quick check into a platform regression.
// Suites remain the reviewed owner of behavioral coverage; --all is deliberate.
export function selectTests(root: string, args: readonly string[]): string[] {
  const options: string[] = [], selection: string[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--experimental-test-coverage' || /^--test-(name-pattern|skip-pattern|timeout)=.+$/.test(arg)) options.push(arg)
    else if (/^--test-(name-pattern|skip-pattern|timeout)$/.test(arg)) {
      const value = args[++index]
      if (!value || value.startsWith('--')) throw new Error('Missing test option value: ' + arg)
      options.push(arg + '=' + value)
    } else selection.push(arg)
  }
  if (options.length) return [...options, ...selectTests(root, selection)]
  const inventory = testFiles(root)
  if (args.length === 1 && args[0] === '--all') return inventory
  if (args[0] === '--suite') {
    if (args.length !== 2) throw new Error('Expected --suite <suite.json>')
    const selected = suite(JSON.parse(readFileSync(resolve(root, args[1]!), 'utf8'))).tests
    if (!selected?.length) throw new Error('The selected suite must declare its test files')
    return selectTests(root, selected)
  }
  if (!args.length) throw new Error('Select affected test files or --suite <suite.json>. Use --all only for an intentional full regression.')
  if (args.some(path => !inventory.includes(path))) throw new Error('Expected repository test files, --suite <suite.json>, or --all')
  return [...new Set(args)]
}
