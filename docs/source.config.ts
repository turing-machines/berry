import {pageSchema} from 'fumadocs-core/source/schema'
import {z} from 'zod'
import {defineConfig, defineDocs} from 'fumadocs-mdx/config'
import {rehypeCodeDefaultOptions} from 'fumadocs-core/mdx-plugins'
import {shikiTheme} from '../berry-ui/shared/ui/styles.ts'

export const docs = defineDocs({
  dir: 'content',
  docs: {schema: pageSchema.extend({updated: z.iso.date().optional()}), postprocess: {includeProcessedMarkdown: {
    filterElement(node) {
      if (node.type === 'mdxJsxFlowElement') {
        if (node.name === 'TabsList') return false
        if (node.name === 'Tabs' || node.name === 'TabsContent') return 'children-only'
      }
      return true
    },
  }}},
})

export default defineConfig({
  mdxOptions: {rehypeCodeOptions: {...rehypeCodeDefaultOptions,
    themes: {light: shikiTheme('minimalism', 'light'), dark: shikiTheme('minimalism', 'dark')},
    langs: ['markdown', 'yaml', 'javascript', 'typescript', 'python']}},
})
