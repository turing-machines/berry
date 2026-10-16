import {memo, useEffect, useMemo, useState} from 'react'
import hljs from 'highlight.js/lib/common'
import {codeLines, codeParts, displayCode} from '../rendering.ts'
import {metrics} from '../ui/tokens.ts'
import {useTheme} from '../ui/theme.tsx'
import {setStringAsync} from './clipboard.ts'

// A filled block is a whole file in its viewer: unfolded, unframed, scrolling
// within the height it is given.
export const Code = memo(function Code({text, language = '', title, embedded = false, fill = false}: {text: string; language?: string; title?: string; embedded?: boolean; fill?: boolean}) {
  const {color, scheme} = useTheme(), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  // The copy button reports its own outcome briefly, then offers copying again.
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => setMessage(''), 2000)
    return () => clearTimeout(timer)
  }, [message])
  const lines = useMemo(() => codeLines(displayCode(text)), [text]), framed = !embedded && !fill, folded = framed && (lines.length > 18 || text.length > 12000)
  const preview = !expanded && folded ? lines.slice(0, 12).map(line => line.slice(0, 1000)).join('\n') : displayCode(text)
  // A frontmatter block ends its own line, so it carries no final line break.
  const parts = useMemo(() => codeParts(preview, language).map(part => part.frontmatter ? {...part, text: part.text.replace(/\r?\n$/, '')} : part), [preview, language])
  const highlighted = useMemo(() => parts.map(part => {
    if (preview.length > 32768 || !part.language || !hljs.getLanguage(part.language)) return undefined
    try {return hljs.highlight(part.text, {language: part.language, ignoreIllegals: true}).value} catch {return undefined}
  }), [parts, preview.length])
  const button = {minHeight: 36, padding: '0 10px', color: color.secondary, background: 'none', border: 0, cursor: 'pointer', font: 'inherit'}
  // A file's path names the source of text dragged or quoted from it.
  return <figure data-code-block="" data-source={fill ? title : undefined} style={{margin: framed ? '10px 0' : 0, minWidth: 0, maxWidth: '100%', borderRadius: framed ? 12 : 0, overflow: 'hidden', border: framed ? `1px solid ${color.border}` : undefined, background: embedded ? undefined : color.panel, color: color.ink,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', ...(fill ? {display: 'flex', flexDirection: 'column', height: '100%'} : {})}}>
    <figcaption style={{display: 'flex', alignItems: 'center', justifyContent: embedded ? 'flex-end' : 'space-between', gap: 8, padding: embedded ? 0 : '2px 8px 2px 14px', color: color.secondary, fontSize: 12, borderBottom: embedded ? undefined : `1px solid ${color.border}`}}>
      {!embedded && <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{title || language || 'Plain text'}</span>}
      <span style={{display: 'flex', alignItems: 'center', flexShrink: 0}}>
        {folded && <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Collapse code' : lines.length > 18 ? `Show all ${lines.length} lines` : 'Show full code'}
          onClick={() => setExpanded(value => !value)} style={{...button, width: 74, color: color.accent}}>{expanded ? 'Collapse' : 'Expand'}</button>}
        <button type="button" aria-label="Copy code" aria-live="polite" onClick={() => {
        void setStringAsync(text).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))
      }} style={button}>{message || 'Copy'}</button></span>
    </figcaption>
    <div tabIndex={0} role="region" aria-label={`${language || 'Plain text'} code`} data-code-theme={scheme}
      style={{display: 'flex', overflow: 'auto', maxHeight: embedded ? 480 : undefined, padding: embedded ? '4px 0' : '12px 0', fontFamily: 'monospace', fontSize: metrics.codeSize, lineHeight: '21px',
        ...(fill ? {flex: 1, minHeight: 0} : {})}}>
      <div aria-hidden="true" style={{position: 'sticky', left: 0, flexShrink: 0, padding: '0 12px', textAlign: 'right', color: color.muted, background: color.panel, userSelect: 'none', borderRight: `1px solid ${color.border}`}}>
        {(expanded || !folded ? lines : lines.slice(0, 12)).map((_, i) => <div key={i}>{i + 1}</div>)}
      </div>
      <pre style={{margin: 0, padding: '0 14px', flexGrow: 1, flexShrink: 0, font: 'inherit', lineHeight: 'inherit', tabSize: 2}}>
        {parts.map((part, index) => {
          const html = highlighted[index], frontmatter = part.frontmatter ? {'data-frontmatter': '',
            style: {display: 'block', margin: '0 -14px', padding: '0 14px', background: color.fill}} : {}
          return html === undefined ? <code key={index} {...frontmatter}>{part.text}</code>
            : <code key={index} {...frontmatter} dangerouslySetInnerHTML={{__html: html}} />
        })}
      </pre>
    </div>
  </figure>
})
