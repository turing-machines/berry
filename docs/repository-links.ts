import {readFile} from 'node:fs/promises'
import {join, posix} from 'node:path'
import GithubSlugger from 'github-slugger'
import {fromMarkdown} from 'mdast-util-from-markdown'
import {toString} from 'mdast-util-to-string'
import {visit} from 'unist-util-visit'
import {publicCheckoutFiles} from '../scripts/source-files.ts'

export async function checkRepositoryLinks(root: string) {
  const files = publicCheckoutFiles(root)
  const site = new Set<string>()
  const targets = new Set(['.'])
  const headings = new Map<string, Set<string>>()
  const sections: {file: string; url: string; target: string; anchor: string}[] = []
  for (const file of files) {
    let path = file
    while (!targets.has(path)) {
      targets.add(path)
      path = posix.dirname(path)
    }
  }
  for (const file of files) {
    if (!file.endsWith('.md')) continue
    const document = fromMarkdown(await readFile(join(root, file), 'utf8'))
    const slugger = new GithubSlugger(), anchors = new Set<string>()
    headings.set(file, anchors)
    visit(document, node => {
      if (node.type === 'heading') anchors.add(slugger.slug(toString(node)))
      if (node.type !== 'link' && node.type !== 'image' && node.type !== 'definition') return
      const url = node.url
      if (/^(file:|[a-z]:[\\/]|\\\\)/i.test(url)) throw new Error(file + ': machine-local link ' + url)
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(url)) return
      if (url.startsWith('/')) {
        site.add(url)
        return
      }
      const [path, anchor] = url.split('#', 2)
      const name = path!.split('?', 1)[0]
      const target = name ? posix.join(posix.dirname(file), decodeURIComponent(name)).replace(/\/$/, '') : file
      if (!targets.has(target)) throw new Error(file + ': link outside the public checkout: ' + url)
      if (anchor && target.endsWith('.md')) sections.push({file, url, target, anchor: decodeURIComponent(anchor)})
    })
  }
  for (const {file, url, target, anchor} of sections) {
    if (!headings.get(target)?.has(anchor)) throw new Error(file + ': missing Markdown heading: ' + url)
  }
  return site
}
