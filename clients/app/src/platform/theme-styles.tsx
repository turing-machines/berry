export type ThemeStylesProps = { dark: boolean; thumb: string; hover: string; track: string }

export function ThemeStyles({ dark, thumb, hover, track }: ThemeStylesProps) {
  return <style>{`
    :root { color-scheme: ${dark ? 'dark' : 'light'}; }
    * { scrollbar-width: thin; scrollbar-color: ${thumb} ${track}; }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: ${track}; }
    ::-webkit-scrollbar-thumb { background: ${thumb}; border: 2px solid ${track}; border-radius: 8px; }
    ::-webkit-scrollbar-thumb:hover { background: ${hover}; }
  `}</style>
}
