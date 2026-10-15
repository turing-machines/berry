import {metrics} from '../ui/tokens.ts'
import {memo, useMemo, useState, type CSSProperties, type ReactNode} from 'react'
import {parseProse, proseLink, type ProseNode} from '../markdown.ts'
import {useTheme} from '../ui/theme.tsx'
import {Diagram} from './diagram'
import {Code} from './code'
import {prosePreview} from '../rendering.ts'
import {openExternalLink} from './external-link'
import {useLinkDestination} from '../links.ts'

export const Prose = memo(function Prose({text, embedded = false}: {text: string; embedded?: boolean}) {
  const {color, scheme} = useTheme(), tree = useMemo(() => parseProse(text), [text])
  const [linkError, setLinkError] = useState(''), [expanded, setExpanded] = useState(false)
  const preview = useMemo(() => prosePreview(tree), [tree]), destination = useLinkDestination()
  const measure = {maxWidth: metrics.textMeasure}
  const openLink = (url: string) => {
    setLinkError('')
    const target = destination(url)
    if (target) return target.open()
    const failed = () => setLinkError('The link could not be opened. Copy its address and try again.')
    try {void Promise.resolve(openExternalLink(url)).catch(failed)} catch {failed()}
  }
  const render = (items: readonly ProseNode[]): ReactNode => items.map((node, index) => {
    const children = render(node.children), key = index
    switch (node.type) {
      case 'text': return node.content
      case 'inline': return <span key={key}>{children}</span>
      case 'softbreak': case 'hardbreak': return <br key={key} />
      case 'paragraph': return node.hidden ? <span key={key}>{children}</span> : <p key={key} style={measure}>{children}</p>
      case 'heading': return <div key={key} role="heading" aria-level={Number(node.tag.slice(1))} style={{...measure, fontSize: node.tag === 'h1' ? 24 : node.tag === 'h2' ? 20 : 17, fontWeight: 650, lineHeight: 1.35, margin: '18px 0 8px'}}>{children}</div>
      case 'strong': return <strong key={key}>{children}</strong>
      case 'em': return <em key={key}>{children}</em>
      case 's': return <s key={key}>{children}</s>
      case 'code_inline': return <code key={key} style={{background: color.fill, padding: '2px 5px', borderRadius: 4, fontSize: '.9em'}}>{node.content}</code>
      case 'fence': case 'code_block': return node.type === 'fence' && node.info.trim().split(/\s/)[0]?.toLowerCase() === 'mermaid'
        ? <Diagram key={key} source={node.content} complete={!!node.closed} /> : <Code key={key} text={node.content} language={node.info.trim().split(/\s/)[0] ?? ''} embedded={embedded} />
      case 'bullet_list': return <ul key={key} style={measure}>{children}</ul>
      case 'ordered_list': return <ol key={key} style={measure} start={Number(node.attrs.start ?? 1)}>{children}</ol>
      case 'list_item': return <li key={key}>{children}</li>
      case 'blockquote': return <blockquote key={key} style={{...measure, margin: '12px 0', paddingLeft: 14, borderLeft: `3px solid ${color.border}`, color: color.secondary}}>{children}</blockquote>
      case 'hr': return <hr key={key} style={{border: 0, borderTop: `1px solid ${color.border}`, margin: '18px 0'}} />
      case 'link': case 'image': {const href = proseLink(node.attrs.href ?? node.attrs.src ?? ''), target = href && node.type === 'link' && node.info === 'auto' ? destination(href) : undefined
        return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer"
        onClick={event => {event.preventDefault(); openLink(href)}} style={{color: color.accent}}>{node.type === 'image' ? node.content || 'Open image' : target ? target.title : children}</a> : <span key={key}>{node.type === 'image' ? node.content : children}</span>}
      case 'table': return <div key={key} tabIndex={0} role="region" aria-label="Table" style={{overflowX: 'auto', margin: '12px 0'}}><table style={{borderCollapse: 'collapse', minWidth: '100%'}}>{children}</table></div>
      case 'thead': return <thead key={key}>{children}</thead>
      case 'tbody': return <tbody key={key}>{children}</tbody>
      case 'tr': return <tr key={key}>{children}</tr>
      case 'th': case 'td': {const style: CSSProperties = {padding: '8px 12px', border: `1px solid ${color.border}`, textAlign: node.attrs.style?.includes('right') ? 'right' : node.attrs.style?.includes('center') ? 'center' : 'left'}
        return node.type === 'th' ? <th key={key} scope="col" style={{...style, background: color.fill}}>{children}</th> : <td key={key} style={style}>{children}</td>}
      default: return <span key={key} style={{whiteSpace: 'pre-wrap'}}>{node.children.length ? children : node.content}</span>
    }
  })
  return <div className="berry-prose" data-prose-theme={scheme} style={{fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', fontSize: metrics.textSize, lineHeight: `${metrics.textLine}px`, color: color.ink, minWidth: 0, overflowWrap: 'anywhere', userSelect: 'text'}}>
    {!embedded && preview.folded && <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8, borderBottom: `1px solid ${color.border}`, color: color.muted, fontSize: 12}}>
      <span>Long answer</span><button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
      style={{minHeight: 36, padding: '0 4px', color: color.accent, background: 'none', border: 0, cursor: 'pointer', font: 'inherit', fontSize: 12}}>
      {expanded ? 'Collapse answer' : 'Show full answer'}
    </button></div>}
    {render(embedded || expanded ? tree : preview.nodes)}
    {!!linkError && <p role="alert" style={{color: color.danger}}>{linkError}</p>}
  </div>
})
