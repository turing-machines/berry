import {useEffect, useState, type ReactNode} from 'react'
import {View} from 'react-native'

type Pane = {id: string; render(active: boolean): ReactNode}

// Views owns which work is open. This component only keeps already visited
// renderers mounted while another screen is selected. It owns no machine state,
// Client, conversation or second resource cache. Closing releases the renderer.
export function RetainedWork({selected, opened}: {selected: Pane | undefined; opened: readonly string[]}) {
  const [held, setHeld] = useState<ReadonlyMap<string, Pane>>(new Map())
  const panes = new Map([...held].filter(([id]) => opened.includes(id)))
  if (selected) panes.set(selected.id, selected)
  useEffect(() => {
    setHeld(previous => {
      const next = new Map([...previous].filter(([id]) => opened.includes(id)))
      if (selected) next.set(selected.id, selected)
      return next.size === previous.size && [...next].every(([id, pane]) => previous.get(id) === pane) ? previous : next
    })
  }, [selected, opened])
  return <>{[...panes].map(([id, pane]) => <View key={id} style={{flex: 1, minHeight: 0, display: id === selected?.id ? 'flex' : 'none'}}
    accessibilityElementsHidden={id !== selected?.id} importantForAccessibility={id === selected?.id ? 'auto' : 'no-hide-descendants'}>
    {pane.render(id === selected?.id)}
  </View>)}</>
}
