import type {ThemeStylesProps} from '../ui/contracts.ts'

// The document's own styles, for what the platform draws outside React Native:
// focus, menus, prose, code and scrollbars, all from the active style.
export function ThemeStyles({style: {theme, color, font, radius, scaled}}: ThemeStylesProps) {
  return <style>{`
    :root { color-scheme: ${theme}; }
    :focus-visible { outline: 2px solid ${color.accent} !important; outline-offset: 3px; }
    [data-composer] textarea:focus-visible, [data-testid="selection-comment"] textarea:focus-visible { outline: none !important; }
    [data-composer]:has(textarea:focus-visible) { border-color: ${color.accent} !important; box-shadow: 0 0 0 1px ${color.accent} !important; }
    dialog::backdrop { background: rgb(0 0 0 / 35%); }
    .berry-action-menu::backdrop { background: transparent; }
    .berry-menu-trigger:hover, .berry-menu-item:hover, .berry-menu-item:focus { background: ${color.ground} !important; }
    .berry-menu-item:focus-visible { outline-offset: -2px; }
    .berry-menu-item { min-height: ${scaled(30)}px; }
    @media (pointer: coarse) { .berry-menu-item { min-height: ${scaled(40)}px; } }
    [data-testid="conversation-history"] { overflow-anchor: none; }
    ::highlight(berry-comment) { background-color: color-mix(in srgb, ${color.accent} 30%, transparent); }
    .berry-prose p { margin: ${scaled(8)}px 0; }
    .berry-prose ul, .berry-prose ol { margin: ${scaled(8)}px 0; padding-left: ${scaled(24)}px; }
    .berry-prose li { margin: ${scaled(4)}px 0; }
    .berry-prose > :first-child { margin-top: 0 !important; }
    .berry-prose > :last-child { margin-bottom: 0 !important; }
    .berry-prose code { font-family: ${font.mono}; }
    [data-code-theme] .hljs-comment, [data-code-theme] .hljs-quote { color: ${color.codeComment}; }
    [data-code-theme] .hljs-keyword, [data-code-theme] .hljs-literal { color: ${color.codeKeyword}; }
    [data-code-theme] .hljs-string, [data-code-theme] .hljs-attr { color: ${color.codeString}; }
    [data-code-theme] .hljs-number, [data-code-theme] .hljs-title { color: ${color.codeNumber}; }
    [data-code-theme] .hljs-addition { color: ${color.added}; background: ${color.addedSoft}; }
    [data-code-theme] .hljs-deletion { color: ${color.removed}; background: ${color.removedSoft}; }
    [data-code-theme] [data-frontmatter] .hljs-attr { color: ${color.accent}; }
    [data-code-theme] [data-frontmatter] .hljs-meta { color: ${color.muted}; }
    @supports not selector(::-webkit-scrollbar) { * { scrollbar-width: thin; scrollbar-color: ${color.muted} ${color.ground}; } }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: ${color.ground}; }
    ::-webkit-scrollbar-thumb { background: ${color.muted}; border: 2px solid ${color.ground}; border-radius: ${radius(8)}px; }
    ::-webkit-scrollbar-thumb:hover { background: ${color.secondary}; }
  `}</style>
}
