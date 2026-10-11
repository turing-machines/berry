import {metrics} from '../ui/tokens.ts'
import {memo, useMemo, useState, type CSSProperties, type ReactNode} from 'react'
import hljs from 'highlight.js/lib/common'
import {parseProse, proseLink, type ProseNode} from '../markdown.ts'
import {useTheme} from '../ui/theme.tsx'
import {setStringAsync} from './clipboard.ts'
import {Diagram} from './diagram'
import {openExternalLink} from './external-link'

function Code({node}: {node: ProseNode}) {
  const {color, scheme} = useTheme(), [message, setMessage] = useState('')
  const language = node.info.trim().split(/\s/)[0] ?? ''
  const highlighted = useMemo(() => {
    if (node.content.length > 32768 || !language || !hljs.getLanguage(language)) return undefined
    try {return hljs.highlight(node.content, {language, ignoreIllegals: true}).value} catch {return undefined}
  }, [node.content, language])
  return <figure style={{margin: '12px 0', borderRadius: 12, overflow: 'hidden', border: `1px solid ${color.border}`, background: color.fill}}>
    <figcaption style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 10px', color: color.secondary, fontSize: 12}}>
      <span>{language || 'Plain text'}</span><span style={{display: 'flex', alignItems: 'center', gap: 8}}>
        <span role="status">{message}</span><button type="button" aria-label="Copy code" onClick={() => {
          void setStringAsync(node.content).then(ok => setMessage(ok ? 'Copied' : 'Select the code to copy it.')).catch(() => setMessage('Select the code to copy it.'))
        }} style={{minHeight: 44, padding: '0 10px', color: color.secondary, background: 'none', border: 0, cursor: 'pointer'}}>Copy</button>
      </span>
    </figcaption>
    <pre tabIndex={0} aria-label={`${language || 'Plain text'} code`} data-code-theme={scheme} style={{margin: 0, padding: 14, overflowX: 'auto', fontSize: metrics.codeSize, lineHeight: 1.6}}>
      {highlighted ? <code dangerouslySetInnerHTML={{__html: highlighted}} /> : <code>{node.content}</code>}
    </pre>
  </figure>
}

export const Prose = memo(function Prose({text}: {text: string}) {
  const {color, scheme} = useTheme(), tree = useMemo(() => parseProse(text), [text])
  const [linkError, setLinkError] = useState('')
  const openLink = (url: string) => {
    setLinkError('')
    const failed = () => setLinkError('The link could not be opened. Copy its address and try again.')
    try {void Promise.resolve(openExternalLink(url)).catch(failed)} catch {failed()}
  }
  const render = (items: readonly ProseNode[]): ReactNode => items.map((node, index) => {
    const children = render(node.children), key = index
    switch (node.type) {
      case 'text': return node.content
      case 'inline': return <span key={key}>{children}</span>
      case 'softbreak': case 'hardbreak': return <br key={key} />
      case 'paragraph': return node.hidden ? <span key={key}>{children}</span> : <p key={key}>{children}</p>
      case 'heading': return <div key={key} role="heading" aria-level={Number(node.tag.slice(1))} style={{fontSize: node.tag === 'h1' ? 24 : node.tag === 'h2' ? 20 : 17, fontWeight: 650, lineHeight: 1.35, margin: '18px 0 8px'}}>{children}</div>
      case 'strong': return <strong key={key}>{children}</strong>
      case 'em': return <em key={key}>{children}</em>
      case 's': return <s key={key}>{children}</s>
      case 'code_inline': return <code key={key} style={{background: color.fill, padding: '2px 5px', borderRadius: 4, fontSize: '.9em'}}>{node.content}</code>
      case 'fence': case 'code_block': return node.type === 'fence' && node.info.trim().split(/\s/)[0]?.toLowerCase() === 'mermaid'
        ? <Diagram key={key} source={node.content} complete={!!node.closed} /> : <Code key={key} node={node} />
      case 'bullet_list': return <ul key={key}>{children}</ul>
      case 'ordered_list': return <ol key={key} start={Number(node.attrs.start ?? 1)}>{children}</ol>
      case 'list_item': return <li key={key}>{children}</li>
      case 'blockquote': return <blockquote key={key} style={{margin: '12px 0', paddingLeft: 14, borderLeft: `3px solid ${color.border}`, color: color.secondary}}>{children}</blockquote>
      case 'hr': return <hr key={key} style={{border: 0, borderTop: `1px solid ${color.border}`, margin: '18px 0'}} />
      case 'link': case 'image': {const href = proseLink(node.attrs.href ?? node.attrs.src ?? ''); return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer"
        onClick={event => {event.preventDefault(); openLink(href)}} style={{color: color.accent}}>{node.type === 'image' ? node.content || 'Open image' : children}</a> : <span key={key}>{node.type === 'image' ? node.content : children}</span>}
      case 'table': return <div key={key} tabIndex={0} role="region" aria-label="Table" style={{overflowX: 'auto', margin: '12px 0'}}><table style={{borderCollapse: 'collapse', minWidth: '100%'}}>{children}</table></div>
      case 'thead': return <thead key={key}>{children}</thead>
      case 'tbody': return <tbody key={key}>{children}</tbody>
      case 'tr': return <tr key={key}>{children}</tr>
      case 'th': case 'td': {const style: CSSProperties = {padding: '8px 12px', border: `1px solid ${color.border}`, textAlign: node.attrs.style?.includes('right') ? 'right' : node.attrs.style?.includes('center') ? 'center' : 'left'}
        return node.type === 'th' ? <th key={key} scope="col" style={{...style, background: color.fill}}>{children}</th> : <td key={key} style={style}>{children}</td>}
      default: return <span key={key} style={{whiteSpace: 'pre-wrap'}}>{node.children.length ? children : node.content}</span>
    }
  })
  return <div className="berry-prose" data-prose-theme={scheme} style={{fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', fontSize: metrics.textSize, lineHeight: `${metrics.textLine}px`, color: color.ink, minWidth: 0, overflowWrap: 'anywhere', userSelect: 'text'}}>{render(tree)}
    {!!linkError && <p role="alert" style={{color: color.danger}}>{linkError}</p>}
  </div>
})
