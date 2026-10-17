import {scriptValue, scrollbars} from '../../../utils/html.ts'

// The original Mermaid source remains in History. This disposable document owns
// rendering only, with no machine capability, credential or external service.
export const diagramLimit = 32768
export type DiagramPalette = Readonly<{surface: string; ink: string; secondary: string; muted: string; ground: string; border: string; accent: string; accentSoft: string; panel: string}>
export function diagramDocument(source: string, dark: boolean, channel: string, color: DiagramPalette, script: Readonly<{url: string} | {code: string}>): string {
  if (source.length > diagramLimit) throw new Error('This diagram is too large to preview. Its complete source is available.')
  const runtime = 'url' in script
    ? `<script nonce="berry-diagram" src="${script.url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}"></script>`
    : `<script nonce="berry-diagram">${script.code.replace(/<\/script/gi, '<\\/script')}</script>`
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-berry-diagram'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>:root{--ink:${color.ink};--surface:${color.surface};--border:${color.border};--accent:${color.accent};--panel:${color.panel};--berry-scrollbar-thumb:${color.muted};--berry-scrollbar-track:${color.ground};--berry-scrollbar-hover:${color.secondary}}${scrollbars}html,body{margin:0;height:100%;color:var(--ink);background:var(--surface);font:14px system-ui,sans-serif}body{display:flex;flex-direction:column}#diagram{overflow:auto;flex:1;min-height:0;padding:12px;box-sizing:border-box}svg{display:block;margin:auto}#controls{flex-shrink:0;display:flex;align-items:center;justify-content:center;gap:8px;border-top:1px solid var(--border)}[hidden]{display:none!important}button{min-width:44px;min-height:44px;color:inherit;background:transparent;border:0;border-radius:8px;font:inherit;cursor:pointer}button:focus-visible{outline:2px solid var(--accent);outline-offset:-3px}button:hover{background:var(--panel)}#status{padding:16px;line-height:1.5}#zoom{min-width:52px;text-align:center}</style>
<div id="status" role="status">Drawing diagram…</div><div id="diagram" role="region" aria-label="Diagram" tabindex="0"></div>
<div id="controls" hidden><button id="out" aria-label="Zoom out">−</button><span id="zoom" aria-live="polite"></span><button id="in" aria-label="Zoom in">+</button><button id="fit">Fit</button></div>
<script id="input" type="application/json">${scriptValue({source, dark, channel, color})}</script>
${runtime}</html>`
}
