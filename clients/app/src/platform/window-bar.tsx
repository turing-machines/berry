import type {PaneBarProps, WindowBarProps} from '../ui/contracts.ts'
import {useEffect, type CSSProperties, type ReactNode} from 'react'
import {useStyle} from '../ui/style.tsx'
import {ActionMenu} from './action-menu'
import {ToolbarControls} from '../ui/control-density.tsx'
import {Button} from '../ui/button.tsx'

// The bar floats over the window's content with its controls standing free,
// as compact as a toolbar's. A gradient style fades it from the window ground
// to clear at its lower edge; a floating style draws no band at all. A pane
// beside the main work has a bar of its own over it, and this one ends where
// the pane begins; a pane covering the main work takes its place.
export const windowBarInset = 48
export function WindowBar({title, status, problem, actions, menu, pane}: WindowBarProps & {pane?: Readonly<{left: number; covers: boolean}> | undefined}) {
  const {color, scaled} = useStyle(), band = useBand(), chrome = window.berry?.chrome, area = titlebarArea()
  useEffect(() => {
    void chrome?.colors({background: color.ground, foreground: color.ink}).catch(error => console.error('Window appearance:', error))
  }, [chrome, color.ground, color.ink])
  return <header id="window-bar" data-window-bar style={{...band, position: 'absolute', top: 0, left: 0, right: pane ? `calc(100% - ${pane.left}px)` : 0,
    display: pane?.covers ? 'none' : undefined}}>
    <div style={{display: 'flex', alignItems: 'center', height: '100%', gap: scaled(8), boxSizing: 'border-box', paddingInline: scaled(6),
      marginLeft: area.start, maxWidth: `calc(100% - ${area.start})`, minWidth: 0,
      width: chrome ? `env(titlebar-area-width, calc(100% - ${area.buttons}))` : '100%'}}>
      <Title title={title} menu={menu} testID="window-title" />
      <Status status={status} problem={problem} />
      <div style={{flex: 1, minWidth: scaled(24)}} />
      <Trailing buttons={!pane && !!actions && !!chrome && chrome.platform !== 'darwin'}>{actions}</Trailing>
    </div>
  </header>
}

// A pane's bar lies over the top of the pane, as the window bar over the main
// work. Where the pane reaches the system's window buttons, or the macOS
// traffic lights, its controls keep clear of them.
export function PaneBar({title, status, problem, actions, menu, icon, back, close, place}: PaneBarProps) {
  const {scaled} = useStyle(), band = useBand(), area = titlebarArea()
  const left = place?.left ?? 0, right = left + (place?.width ?? 0)
  const buttons = !!window.berry?.chrome && window.berry.chrome.platform !== 'darwin' && right >= window.innerWidth - 1
  return <div data-testid="pane-bar" data-window-bar style={{...band, position: 'absolute', top: 0, left: 0, right: 0, display: 'flex', alignItems: 'center', gap: scaled(8),
    paddingLeft: `max(${scaled(6)}px, calc(${area.start} - ${left}px))`, paddingRight: `max(${scaled(6)}px, calc(${right}px - ${area.end}))`}}>
    {back && <div style={noDrag}><ToolbarControls><Button label={back.label} icon="back" compact onPress={back.onPress} /></ToolbarControls></div>}
    {icon}
    <Title title={title} menu={menu} testID="pane-title" />
    <Status status={status} problem={problem} />
    <div style={{flex: 1}} />
    <Trailing buttons={buttons}>{actions}{close && <Button label={close.label} icon="close" compact onPress={close.onPress} />}</Trailing>
  </div>
}

const noDrag = {WebkitAppRegion: 'no-drag'} as CSSProperties

// The part of the window's top edge the system leaves to the app, in window
// coordinates: after the macOS traffic lights, before the Windows buttons.
function titlebarArea() {
  const chrome = window.berry?.chrome, darwin = chrome?.platform === 'darwin', buttons = darwin ? '78px' : '140px'
  const start = chrome ? `env(titlebar-area-x, ${darwin ? '78px' : '0px'})` : '0px'
  return {start, buttons, end: chrome ? `calc(${start} + env(titlebar-area-width, calc(100vw - ${buttons})))` : '100vw'}
}

// Content that scrolls under a bar, the window's or a pane's, fades out beneath
// it whatever the bar draws: a gradient band alone, or a floating style's none,
// left scrolled text crossing the bar's title and controls. Below the bar the
// content is whole.
export function fadeUnderBar(inset: number): CSSProperties {
  return inset ? {maskImage: `linear-gradient(to bottom, transparent ${inset - 12}px, #000 ${inset + 4}px)`} : {}
}

function useBand(): CSSProperties {
  const {color, font, windowBar} = useStyle()
  return {zIndex: 10, height: windowBarInset, color: color.ink, fontFamily: font.sans, boxSizing: 'border-box', userSelect: 'none',
    background: windowBar === 'gradient' ? `linear-gradient(to bottom, ${color.ground}, color-mix(in srgb, ${color.ground} 80%, transparent) 55%, transparent)` : 'transparent',
    WebkitAppRegion: window.berry?.chrome ? 'drag' : undefined} as CSSProperties
}

// A window's own options open from its title, as in a title menu. Where the
// bar is short, as a narrow pane beside the window buttons, the state gives
// way before the name, and the name ends in an ellipsis.
function Title({title, menu, testID}: Pick<WindowBarProps, 'title' | 'menu'> & {testID: string}) {
  const {scaled, font} = useStyle()
  const name = <span data-testid={testID} style={{paddingInlineStart: scaled(menu ? 2 : 10), fontSize: scaled(13), fontWeight: font.weight.medium, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{title}</span>
  return menu ? <div style={{minWidth: 0, ...noDrag}}><ActionMenu {...menu} trigger={name} /></div> : name
}

function Status({status, problem}: Pick<WindowBarProps, 'status' | 'problem'>) {
  const {color, scaled} = useStyle()
  return !!status && <span role="status" style={{fontSize: scaled(12), color: problem ? color.danger : color.secondary, minWidth: 0, flexShrink: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{status}</span>
}

// The app's own controls keep clear of the system's window buttons beside them.
function Trailing({buttons, children}: {buttons: boolean; children: ReactNode}) {
  const {color, scaled} = useStyle()
  return <>
    <div style={{display: 'flex', alignItems: 'center', flexShrink: 0, paddingInlineEnd: scaled(buttons ? 12 : 0), ...noDrag}}><ToolbarControls>{children}</ToolbarControls></div>
    {buttons && <div aria-hidden="true" style={{width: scaled(1), height: scaled(20), flexShrink: 0, background: color.border}} />}
  </>
}
