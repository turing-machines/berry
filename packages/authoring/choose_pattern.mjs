import {readFile} from 'node:fs/promises'

export const choose_pattern = {
  description: 'Return the packaged design guide for the requested composition pattern or workflow.',
  input: {type: 'string'},
  output: {type: 'string'},
  async run(input, ctx) {
    const selected = await (await ctx.call('./select_pattern.md', input)).wait()
    if (selected.status !== 'completed') throw new Error(JSON.stringify(selected))
    if (!/^patterns\/[a-z0-9_]+\.md$/.test(selected.value)) throw new Error('Invalid guide filename')
    return readFile(new URL('./' + selected.value, import.meta.url), 'utf8')
  },
}
