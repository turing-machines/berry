import type {WindowBarProps} from '../ui/contracts.ts'
import {useEffect, type CSSProperties} from 'react'
import {useStyle} from '../ui/style.tsx'
import {ActionMenu} from './action-menu'
import {ToolbarControls} from '../ui/control-density.tsx'


// The bar floats over the window's content with its controls standing free,
// as compact as a toolbar's. A gradient style fades it from the window ground
// to clear at its lower edge; a floating style draws no band at all.
export const windowBarInset = 48
export function WindowBar({title, status, problem, actions, menu}: WindowBarProps) {
  const {color, scaled, font, windowBar} = useStyle(), chrome = window.berry?.chrome
  useEffect(() => {
    void chrome?.colors({background: color.ground, foreground: color.ink}).catch(error => console.error('Window appearance:', error))
  }, [chrome, color.ground, color.ink])
  const native = !!chrome
  const inset = native ? `env(titlebar-area-x, ${chrome.platform === 'darwin' ? '78px' : '0px'})` : '0px'
  return <header id="window-bar" style={{position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10, height: windowBarInset, color: color.ink,
    background: windowBar === 'gradient' ? `linear-gradient(to bottom, ${color.ground}, color-mix(in srgb, ${color.ground} 80%, transparent) 55%, transparent)` : 'transparent',
    fontFamily: font.sans,
    boxSizing: 'border-box', userSelect: 'none',
    WebkitAppRegion: native ? 'drag' : undefined} as CSSProperties}>
    <div style={{display: 'flex', alignItems: 'center', height: '100%', gap: scaled(8), boxSizing: 'border-box', paddingInline: scaled(6),
      marginLeft: inset, maxWidth: `calc(100% - ${inset})`, minWidth: 0,
      width: native ? `env(titlebar-area-width, calc(100% - ${chrome.platform === 'darwin' ? '78px' : '140px'}))` : '100%'}}>
      {/* A window's own options open from its title, as in a title menu. */}
      {(() => {
        const name = <span data-testid="window-title" style={{paddingInlineStart: scaled(menu ? 2 : 10), fontSize: scaled(13), fontWeight: font.weight.medium, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{title}</span>
        return menu ? <div style={{minWidth: 0, WebkitAppRegion: 'no-drag'} as CSSProperties}><ActionMenu {...menu} trigger={name} /></div> : name
      })()}
      {!!status && <span role="status" style={{fontSize: scaled(12), color: problem ? color.danger : color.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{status}</span>}
      <div style={{flex: 1, minWidth: scaled(24)}} />
      {/* The app's own menu keeps clear of the system's window buttons. */}
      <div style={{display: 'flex', alignItems: 'center', flexShrink: 0, paddingInlineEnd: scaled(native && chrome.platform !== 'darwin' ? 12 : 0), WebkitAppRegion: 'no-drag'} as CSSProperties}><ToolbarControls>{actions}</ToolbarControls></div>
      {native && chrome.platform !== 'darwin' && !!actions && <div aria-hidden="true" style={{width: scaled(1), height: scaled(20), flexShrink: 0, background: color.border}} />}
    </div>
  </header>
}
