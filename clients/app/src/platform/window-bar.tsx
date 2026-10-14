import type {WindowBarProps} from '../ui/contracts.ts'
import {useEffect, type CSSProperties} from 'react'
import {useTheme} from '../ui/theme.tsx'


export function WindowBar({title, status, problem, menu, actions}: WindowBarProps) {
  const {color} = useTheme(), chrome = window.berry?.chrome
  useEffect(() => {
    void chrome?.colors({background: color.ground, foreground: color.ink}).catch(error => console.error('Window appearance:', error))
  }, [chrome, color.ground, color.ink])
  const native = !!chrome
  const inset = native ? `env(titlebar-area-x, ${chrome.platform === 'darwin' ? '78px' : '0px'})` : '0px'
  return <header id="window-bar" style={{height: 48, flexShrink: 0, background: color.ground, color: color.ink,
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    boxSizing: 'border-box', userSelect: 'none',
    WebkitAppRegion: native ? 'drag' : undefined} as CSSProperties}>
    <div style={{display: 'flex', alignItems: 'center', height: '100%', gap: 8, boxSizing: 'border-box', paddingInline: 6,
      marginLeft: inset, maxWidth: `calc(100% - ${inset})`, minWidth: 0,
      width: native ? `env(titlebar-area-width, calc(100% - ${chrome.platform === 'darwin' ? '78px' : '140px'}))` : '100%'}}>
      <div style={{flexShrink: 0, WebkitAppRegion: 'no-drag'} as CSSProperties}>{menu}</div>
      <span data-testid="window-title" style={{fontSize: 13, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{title}</span>
      {!!status && <span role="status" style={{fontSize: 12, color: problem ? color.danger : color.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{status}</span>}
      <div style={{flex: 1, minWidth: 24}} />
      <div style={{display: 'flex', flexShrink: 0, WebkitAppRegion: 'no-drag'} as CSSProperties}>{actions}</div>
    </div>
  </header>
}
