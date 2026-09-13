import { useEffect, useMemo, useState } from "react"
import { Pressable, Text, View } from "react-native"
import { errorMessage } from "../../../utils/errors.cjs"
import { Api } from "./api.ts"
import { CastPane } from "./cast-pane"
import { ScreenPane } from "./screen-pane"
import { color, themedStyles } from "./theme"
import { useActive } from "./use-active.ts"

type Entry = Readonly<{ id: string; kind: "screen" | "cast"; title: string }>

export const ScreensPane = ({ server, head }: Readonly<{ server: string; head: string }>) => {
  const active = useActive()
  const api = useMemo(() => new Api(server), [server])
  const [entries, setEntries] = useState<readonly Entry[]>([])
  const [selected, setSelected] = useState<string>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const refresh = async (): Promise<void> => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])
        const [screens, casts] = await Promise.all([api.screens(signal), api.casts(signal)])
        if (controller.signal.aborted) return
        const next: readonly Entry[] = [...screens.map(screen => ({ id: screen.address, title: screen.title, kind: "screen" as const })), ...casts.map(cast => ({ id: cast.view, title: cast.title, kind: "cast" as const }))]
        setEntries(next)
        setSelected(previous => next.some(entry => entry.id === previous) ? previous : next[0]?.id)
        setError(undefined)
      } catch (error) { if (!controller.signal.aborted) setError(errorMessage(error)) }
      if (!controller.signal.aborted) timer = setTimeout(() => void refresh(), 3000)
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [api, head, active])
  const selectedEntry = entries.find(entry => entry.id === selected)
  return <View style={styles.pane}>
    <View style={styles.tabs}>{entries.map(entry => <Pressable key={entry.id} onPress={() => setSelected(entry.id)}><Text style={[styles.tab, entry.id === selected && styles.active]}>{entry.title}</Text></Pressable>)}</View>
    {error !== undefined && <Text style={styles.error}>{error}</Text>}
    {entries.length === 0 && <Text style={styles.note}>Screens appear here when Berry publishes them.</Text>}
    {selectedEntry?.kind === "screen" && <ScreenPane key={selectedEntry.id} server={server} address={selectedEntry.id} />}
    {selectedEntry?.kind === "cast" && <CastPane key={selectedEntry.id} server={server} token={selectedEntry.id} />}
  </View>
}
const styles = themedStyles(() => ({ pane: { flex: 1, minHeight: 0 }, tabs: { flexDirection: "row", flexWrap: "wrap", padding: 8, gap: 12 }, tab: { color: color.inkSecondary, fontSize: 12 }, active: { color: color.accent }, error: { color: color.danger, padding: 12 }, note: { color: color.inkMuted, padding: 16 } }))
