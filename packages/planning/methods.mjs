import {readdirSync, readFileSync} from 'node:fs'

const directory = new URL('./skills/', import.meta.url)
const names = readdirSync(directory, {withFileTypes: true})
  .filter(entry => entry.isDirectory() && /^[a-z][a-z-]+$/.test(entry.name))
  .map(entry => entry.name).sort()

export const plan_method = {
  description: 'Read an optional planning skill with questions and working examples. Choose, combine or adapt methods as useful.',
  input: {type: 'object', additionalProperties: false, required: ['name'], properties: {name: {type: 'string', enum: names}}},
  run({name}) {
    if (!names.includes(name)) throw new Error('Unknown planning method')
    return readFileSync(new URL(name + '/SKILL.md', directory), 'utf8')
  },
}
