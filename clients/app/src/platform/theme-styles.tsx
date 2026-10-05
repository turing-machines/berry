export type ThemeStylesProps = { dark: boolean; thumb: string; hover: string; track: string; focus: string }

export function ThemeStyles({ dark, thumb, hover, track, focus }: ThemeStylesProps) {
  return <style>{`
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    :focus-visible { outline: 2px solid ${focus} !important; outline-offset: 3px; }
    dialog::backdrop { background: rgb(0 0 0 / 35%); }
    * { scrollbar-width: thin; scrollbar-color: ${thumb} ${track}; }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: ${track}; }
    ::-webkit-scrollbar-thumb { background: ${thumb}; border: 2px solid ${track}; border-radius: 8px; }
    ::-webkit-scrollbar-thumb:hover { background: ${hover}; }
  `}</style>
}
