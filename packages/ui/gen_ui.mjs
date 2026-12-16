import {readFile} from 'node:fs/promises'

export const gen_ui = {
  description: 'Return the packaged UI guide for the requested interaction.',
  input: {type: 'string'},
  output: {type: 'string'},
  async run(input, ctx) {
    const selected = await (await ctx.call('./select_ui.md', input)).wait()
    if (selected.status !== 'completed') throw new Error(JSON.stringify(selected))
    if (!/^[a-z0-9-]+\.md$/.test(selected.value)) throw new Error('Invalid guide filename')
    return readFile(new URL('./' + selected.value, import.meta.url), 'utf8')
  },
}
