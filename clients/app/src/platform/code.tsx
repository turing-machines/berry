import {memo, useMemo, useState} from 'react'
import hljs from 'highlight.js/lib/common'
import {codeLines, displayCode} from '../rendering.ts'
import {metrics} from '../ui/tokens.ts'
import {useTheme} from '../ui/theme.tsx'
import {setStringAsync} from './clipboard.ts'

export const Code = memo(function Code({text, language = '', title}: {text: string; language?: string; title?: string}) {
  const {color, scheme} = useTheme(), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  const lines = useMemo(() => codeLines(displayCode(text)), [text]), folded = lines.length > 18 || text.length > 12000
  const preview = !expanded && folded ? lines.slice(0, 12).map(line => line.slice(0, 1000)).join('\n') : displayCode(text)
  const highlighted = useMemo(() => {
    if (preview.length > 32768 || !language || !hljs.getLanguage(language)) return undefined
    try {return hljs.highlight(preview, {language, ignoreIllegals: true}).value} catch {return undefined}
  }, [preview, language])
  const button = {minHeight: 36, padding: '0 10px', color: color.secondary, background: 'none', border: 0, cursor: 'pointer', font: 'inherit'}
  return <figure data-code-block="" style={{margin: '10px 0', minWidth: 0, maxWidth: '100%', borderRadius: 12, overflow: 'hidden', border: `1px solid ${color.border}`, background: color.panel, color: color.ink,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'}}>
    <figcaption style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '2px 8px 2px 14px', color: color.secondary, fontSize: 12, borderBottom: `1px solid ${color.border}`}}>
      <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{title || language || 'Plain text'} <span style={{color: color.muted}}>· {lines.length} {lines.length === 1 ? 'line' : 'lines'}</span></span>
      <span style={{display: 'flex', alignItems: 'center', flexShrink: 0}}>
        {folded && <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Collapse code' : lines.length > 18 ? `Show all ${lines.length} lines` : 'Show full code'}
          onClick={() => setExpanded(value => !value)} style={{...button, width: 74, color: color.accent}}>{expanded ? 'Collapse' : 'Expand'}</button>}
        <span role="status">{message}</span><button type="button" aria-label="Copy code" onClick={() => {
        void setStringAsync(text).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))
      }} style={button}>Copy</button></span>
    </figcaption>
    <div tabIndex={0} role="region" aria-label={`${language || 'Plain text'} code`} data-code-theme={scheme}
      style={{display: 'flex', overflowX: 'auto', padding: '12px 0', fontFamily: 'monospace', fontSize: metrics.codeSize, lineHeight: '21px'}}>
      <div aria-hidden="true" style={{position: 'sticky', left: 0, flexShrink: 0, padding: '0 12px', textAlign: 'right', color: color.muted, background: color.panel, userSelect: 'none', borderRight: `1px solid ${color.border}`}}>
        {(expanded || !folded ? lines : lines.slice(0, 12)).map((_, i) => <div key={i}>{i + 1}</div>)}
      </div>
      <pre style={{margin: 0, padding: '0 14px', flexShrink: 0, font: 'inherit', lineHeight: 'inherit', tabSize: 2}}>
        {highlighted ? <code dangerouslySetInnerHTML={{__html: highlighted}} /> : <code>{preview}</code>}
      </pre>
    </div>
  </figure>
})
