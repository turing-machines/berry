import {common, createLowlight} from './ink.mjs'

const lowlight = createLowlight(common)
const byName = Object.freeze({
  makefile: 'makefile',
  gnumakefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  '.bashrc': 'bash',
  '.zshrc': 'bash',
  '.profile': 'bash',
  '.env': 'ini',
})

const aliases = Object.freeze({
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript', typescript: 'typescript',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', javascript: 'javascript',
  py: 'python', pyi: 'python', python: 'python',
  rs: 'rust', rust: 'rust',
  go: 'go', golang: 'go',
  sh: 'bash', bash: 'bash', shell: 'bash', zsh: 'bash',
  json: 'json', jsonc: 'json',
  yml: 'yaml', yaml: 'yaml',
  toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'ini',
  sql: 'sql',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml',
  css: 'css', scss: 'scss', less: 'less',
  c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hxx: 'cpp', 'c++': 'cpp',
  java: 'java',
  kt: 'kotlin', kts: 'kotlin', kotlin: 'kotlin',
  rb: 'ruby', ruby: 'ruby',
  php: 'php',
  swift: 'swift',
  diff: 'diff', patch: 'diff',
  gql: 'graphql', graphql: 'graphql',
  lua: 'lua',
  r: 'r',
  pl: 'perl', pm: 'perl', perl: 'perl',
  cs: 'csharp', csharp: 'csharp', 'c#': 'csharp',
  wat: 'wasm', wasm: 'wasm',
  md: 'markdown', markdown: 'markdown',
  makefile: 'makefile', make: 'makefile',
})

const scopeStyles = Object.freeze({
  'hljs-comment': {dimColor: true, italic: true},
  'hljs-quote': {dimColor: true, italic: true},
  'hljs-keyword': {tone: 'accent'},
  'hljs-selector-tag': {tone: 'accent'},
  'hljs-doctag': {tone: 'accent'},
  'hljs-string': {tone: 'success'},
  'hljs-regexp': {tone: 'success'},
  'hljs-addition': {tone: 'success'},
  'hljs-attribute': {tone: 'success'},
  'hljs-template-tag': {tone: 'success'},
  'hljs-number': {tone: 'warning'},
  'hljs-literal': {tone: 'warning'},
  'hljs-symbol': {tone: 'warning'},
  'hljs-bullet': {tone: 'warning'},
  'hljs-link': {tone: 'warning', underline: true},
  'hljs-title': {tone: 'link', bold: true},
  'hljs-section': {tone: 'link', bold: true},
  'hljs-selector-id': {tone: 'link'},
  'hljs-selector-class': {tone: 'link'},
  'hljs-built_in': {tone: 'link'},
  'hljs-type': {tone: 'link'},
  'hljs-name': {tone: 'link'},
  'hljs-tag': {tone: 'link'},
  'hljs-variable': {tone: 'link'},
  'hljs-template-variable': {tone: 'link'},
  'hljs-attr': {tone: 'link'},
  'hljs-property': {tone: 'link'},
  'hljs-deletion': {tone: 'error'},
  'hljs-subst': {tone: 'error'},
  'hljs-meta': {dimColor: true},
})

export function resolveLanguage(tag) {
  if (!tag || typeof tag !== 'string') return null
  const key = tag.trim().split(/\s+/)[0].toLowerCase()
  const lang = aliases[key] ?? key
  return lowlight.registered(lang) ? lang : null
}

export function detectLanguage(filename) {
  if (!filename || typeof filename !== 'string') return null
  const base = filename.split('/').pop().toLowerCase()
  const named = byName[base]
  if (named && lowlight.registered(named)) return named
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return resolveLanguage(base.slice(dot + 1))
}

function resolveStyle(classes, inherited) {
  if (!Array.isArray(classes)) return inherited
  for (const name of classes) {
    if (Object.hasOwn(scopeStyles, name)) return scopeStyles[name]
    const dash = name.indexOf('_')
    if (dash > 0 && Object.hasOwn(scopeStyles, name.slice(0, dash))) return scopeStyles[name.slice(0, dash)]
  }
  return inherited
}

function collectLines(node, style, lines) {
  if (node.type === 'text') {
    const parts = node.value.split('\n')
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([])
      if (parts[i]) lines[lines.length - 1].push({text: parts[i], style})
    }
    return
  }
  const nextStyle = node.type === 'element' ? resolveStyle(node.properties?.className, style) : style
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectLines(child, nextStyle, lines)
  }
}

export function highlightLines(text, language) {
  const lines = [[]]
  if (language && lowlight.registered(language)) {
    const tree = lowlight.highlight(language, String(text || '').replace(/\r\n?/g, '\n'))
    collectLines(tree, undefined, lines)
  } else {
    for (const line of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
      lines.push(line ? [{text: line, style: undefined}] : [])
    }
    lines.shift()
  }
  if (lines.length > 1 && lines.at(-1).length === 0) lines.pop()
  return lines
}

export function guessLanguage(rows) {
  let sample = ''
  for (const row of rows) {
    sample += row.text.slice(0, 1600 - sample.length) + '\n'
    if (sample.length >= 1600) break
  }
  return sample && lowlight.highlightAuto(sample).data.language
}
