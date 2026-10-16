import type {ThemeStylesProps} from '../ui/contracts.ts'
import {dark as darkColors, light} from '../ui/tokens.ts'

export function ThemeStyles({ dark, thumb, hover, track, focus }: ThemeStylesProps) {
  const color = dark ? darkColors : light
  return <style>{`
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    :focus-visible { outline: 2px solid ${focus} !important; outline-offset: 3px; }
    [data-composer] textarea:focus-visible, [data-testid="selection-comment"] textarea:focus-visible { outline: none !important; }
    [data-composer]:has(textarea:focus-visible) { border-color: ${focus} !important; box-shadow: 0 0 0 1px ${focus} !important; }
    dialog::backdrop { background: rgb(0 0 0 / 35%); }
    .berry-action-menu::backdrop { background: transparent; }
    .berry-menu-trigger:hover, .berry-menu-item:hover, .berry-menu-item:focus { background: ${track} !important; }
    .berry-menu-item:focus-visible { outline-offset: -2px; }
    .berry-menu-item { min-height: 30px; }
    @media (pointer: coarse) { .berry-menu-item { min-height: 40px; } }
    [data-testid="conversation-history"] { overflow-anchor: none; }
    ::highlight(berry-comment) { background-color: color-mix(in srgb, ${color.accent} 30%, transparent); }
    .berry-prose p { margin: 8px 0; }
    .berry-prose ul, .berry-prose ol { margin: 8px 0; padding-left: 24px; }
    .berry-prose li { margin: 4px 0; }
    .berry-prose > :first-child { margin-top: 0 !important; }
    .berry-prose > :last-child { margin-bottom: 0 !important; }
    .berry-prose code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
    [data-code-theme] .hljs-comment, [data-code-theme] .hljs-quote { color: ${dark ? '#a4aab6' : '#606975'}; }
    [data-code-theme] .hljs-keyword, [data-code-theme] .hljs-literal { color: ${dark ? '#e8a5de' : '#8b246f'}; }
    [data-code-theme] .hljs-string, [data-code-theme] .hljs-attr { color: ${dark ? '#a9dbaa' : '#22622c'}; }
    [data-code-theme] .hljs-number, [data-code-theme] .hljs-title { color: ${dark ? '#aac9f6' : '#215ea2'}; }
    [data-code-theme] .hljs-addition { color: ${color.added}; background: ${color.addedSoft}; }
    [data-code-theme] .hljs-deletion { color: ${color.removed}; background: ${color.removedSoft}; }
    [data-code-theme] [data-frontmatter] .hljs-attr { color: ${color.accent}; }
    [data-code-theme] [data-frontmatter] .hljs-meta { color: ${color.muted}; }
    @supports not selector(::-webkit-scrollbar) { * { scrollbar-width: thin; scrollbar-color: ${thumb} ${track}; } }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: ${track}; }
    ::-webkit-scrollbar-thumb { background: ${thumb}; border: 2px solid ${track}; border-radius: 8px; }
    ::-webkit-scrollbar-thumb:hover { background: ${hover}; }
  `}</style>
}
