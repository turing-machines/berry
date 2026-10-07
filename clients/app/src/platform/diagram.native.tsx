import {useEffect, useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {WebView} from 'react-native-webview'
import {diagramDocument} from '../diagram.ts'
import {useTheme} from '../theme.tsx'
import {Button} from '../components/button.tsx'
import {setStringAsync} from './clipboard.ts'
import {Dialog} from './dialog'

function Preview({source, dismiss}: {source: string; dismiss?: () => void}) {
  const {scheme, color} = useTheme(), [html, setHTML] = useState(''), [height, setHeight] = useState(280), [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setHTML(''); setError('')
    void import('../generated/diagram-runtime.ts').then(({default: code}) => {
      const value = diagramDocument(source, scheme === 'dark', 'diagram', color, {code})
      if (active) setHTML(value)
    }).catch(() => {if (active) setError('This diagram cannot be previewed. Its complete source is available.')})
    return () => {active = false}
  }, [source, scheme, color])
  if (error) return <Text accessibilityRole="alert">{error}</Text>
  return html ? <WebView originWhitelist={['*']} source={{html}} style={{height}} javaScriptEnabled domStorageEnabled={false}
    allowFileAccess={false} allowUniversalAccessFromFileURLs={false} mixedContentMode="never" setSupportMultipleWindows={false}
    onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url === 'about:srcdoc'}
    onMessage={event => {try {
      const value = JSON.parse(event.nativeEvent.data)
      if (value.channel === 'diagram' && value.status === 'dismiss') {dismiss?.(); return}
      if (value.channel === 'diagram' && (value.status === 'ready' || value.status === 'error') && Number.isFinite(value.height)) setHeight(Math.max(160, Math.min(560, value.height)))
    } catch { /* Ignore messages outside the rendering protocol. */ }}}
    onError={() => setError('This diagram cannot be previewed. Its complete source is available.')} /> : <Text>Drawing diagram…</Text>
}

export function Diagram({source, complete}: {source: string; complete: boolean}) {
  const {color} = useTheme(), [showSource, setShowSource] = useState(false), [expanded, setExpanded] = useState(false), [message, setMessage] = useState('')
  return <View style={{borderWidth: 1, borderColor: color.border, borderRadius: 12, overflow: 'hidden', marginVertical: 12}}>
    <View style={{flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 8}}>
      <Text style={{flex: 1, color: color.secondary}}>{message || 'Diagram'}</Text>
      <Button label={showSource ? 'Diagram' : 'Source'} onPress={() => setShowSource(!showSource)} />
      <Button label="Copy diagram source" compact icon="copy-outline" onPress={() => {void setStringAsync(source).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))}} />
      {complete && <Button label="Expand diagram" compact icon="expand-outline" onPress={() => setExpanded(true)} />}
    </View>
    {showSource || !complete ? <ScrollView horizontal contentContainerStyle={{padding: 14}}><Text selectable style={{fontFamily: 'monospace', color: color.ink}}>{source}</Text></ScrollView> : <Preview source={source} />}
    {!complete && <Text style={{padding: 14, color: color.secondary}}>The diagram will appear when its code block is complete.</Text>}
    {expanded && <Dialog title="Diagram" wide close={() => setExpanded(false)}><Preview source={source} dismiss={() => setExpanded(false)} /></Dialog>}
  </View>
}
