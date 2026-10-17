import {memo, useMemo, useState} from 'react'
import {ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {codeLines, displayCode} from '../rendering.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {setStringAsync} from './clipboard.ts'

export const Code = memo(function Code({text, language = '', title, embedded = false, fill = false}: {text: string; language?: string; title?: string; embedded?: boolean; fill?: boolean}) {
  const {color, scaled, radius, font} = useStyle(), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  const lines = useMemo(() => codeLines(displayCode(text)), [text]), folded = !embedded && !fill && (lines.length > 18 || text.length > 12000)
  const shown = expanded || !folded ? lines : lines.slice(0, 12).map(line => line.slice(0, 1000))
  return <View style={{minWidth: 0, backgroundColor: embedded ? undefined : color.panel, borderWidth: embedded ? 0 : 1, borderColor: color.border, borderRadius: radius(embedded ? 0 : 12), overflow: 'hidden', marginVertical: scaled(embedded ? 0 : 10)}}>
    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: scaled(12), gap: scaled(8)}}>
      <Text style={{color: color.secondary, fontSize: scaled(12), flex: 1}}>{embedded ? message : `${title || language || 'Plain text'} · ${lines.length} lines ${message}`}</Text>
      {folded && <Button label={expanded ? 'Collapse' : 'Expand'} accessibilityLabel={expanded ? 'Collapse code' : lines.length > 18 ? `Show all ${lines.length} lines` : 'Show full code'} onPress={() => setExpanded(value => !value)} />}
      <Button label="Copy code" onPress={() => {void setStringAsync(text).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))}} />
    </View>
    <ScrollView horizontal contentContainerStyle={{paddingVertical: scaled(12)}}>
      <Text accessible={false} style={{fontFamily: font.mono, fontSize: scaled(13), lineHeight: scaled(21), color: color.muted, paddingHorizontal: scaled(12), textAlign: 'right'}}>{shown.map((_, i) => i + 1).join('\n')}</Text>
      <Text selectable style={{fontFamily: font.mono, fontSize: scaled(13), lineHeight: scaled(21), color: color.ink, paddingHorizontal: scaled(12)}}>{shown.join('\n')}</Text>
    </ScrollView>
  </View>
})
