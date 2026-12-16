import {createMDX} from 'fumadocs-mdx/next'
import {fileURLToPath} from 'node:url'
import navigation from './content/meta.json' with {type: 'json'}

const root = fileURLToPath(new URL('./', import.meta.url))

export default createMDX()({
  output: 'standalone',
  agentRules: false,
  outputFileTracingRoot: root,
  turbopack: {root},
  poweredByHeader: false,
  async redirects() {
    const firstPage = '/' + navigation.pages.find(page => !page.startsWith('---'))
    return [
      {source: '/', destination: firstPage, permanent: false},
      {source: '/markdown', destination: '/markdown' + firstPage, permanent: false},
    ]
  },
  ...(process.env.BERRY_WORKLOAD_WORKERS ? {experimental: {cpus: Number(process.env.BERRY_WORKLOAD_WORKERS)}} : {}),
})
