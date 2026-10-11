import {metrics} from '../ui/tokens.ts'
import {memo, useMemo, useState, type ReactNode} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {parseProse, proseLink, type ProseNode} from '../markdown.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {setStringAsync} from './clipboard.ts'
import {Diagram} from './diagram'
import {openExternalLink} from './external-link'

function Code({node}: {node: ProseNode}) {
  const {color} = useTheme(), [message, setMessage] = useState('')
  return <View style={{backgroundColor: color.fill, borderRadius: metrics.radius.control, overflow: 'hidden', marginVertical: 8}}>
    <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12}}>
      <Text style={{color: color.secondary, fontSize: 12}}>{message || node.info || 'Plain text'}</Text>
      <Button label="Copy code" onPress={() => {void setStringAsync(node.content).then(ok => setMessage(ok ? 'Copied' : 'Could not copy')).catch(() => setMessage('Could not copy'))}} />
    </View>
    <ScrollView horizontal contentContainerStyle={{padding: 14}}><Text selectable style={{fontFamily: 'monospace', fontSize: metrics.codeSize, lineHeight: 21, color: color.ink}}>{node.content}</Text></ScrollView>
  </View>
}

export const Prose = memo(function Prose({text}: {text: string}) {
  const {color} = useTheme(), tree = useMemo(() => parseProse(text), [text])
  const [linkError, setLinkError] = useState('')
  const style = {fontSize: metrics.textSize, lineHeight: metrics.textLine, color: color.ink}
  const render = (items: readonly ProseNode[]): ReactNode => items.map((node, index) => {
    const children = render(node.children), key = index
    switch (node.type) {
      case 'text': return node.content
      case 'softbreak': case 'hardbreak': return '\n'
      case 'inline': return <Text key={key} selectable style={style}>{children}</Text>
      case 'paragraph': return <Text key={key} selectable style={[style, {marginVertical: node.hidden ? 0 : 5}]}>{children}</Text>
      case 'heading': return <Text key={key} accessibilityRole="header" selectable style={[style, {fontSize: node.tag === 'h1' ? 24 : node.tag === 'h2' ? 20 : 17, fontWeight: '600', marginTop: 16, marginBottom: 8}]}>{children}</Text>
      case 'strong': case 'em': case 's': return <Text key={key} style={{fontWeight: node.type === 'strong' ? '700' : 'normal', fontStyle: node.type === 'em' ? 'italic' : 'normal', textDecorationLine: node.type === 's' ? 'line-through' : 'none'}}>{children}</Text>
      case 'code_inline': return <Text key={key} style={{fontFamily: 'monospace', backgroundColor: color.fill}}>{node.content}</Text>
      case 'fence': case 'code_block': return node.type === 'fence' && node.info.trim().split(/\s/)[0]?.toLowerCase() === 'mermaid'
        ? <Diagram key={key} source={node.content} complete={!!node.closed} /> : <Code key={key} node={node} />
      case 'bullet_list': case 'ordered_list': return <View key={key} style={{gap: 6, marginVertical: 6}}>{node.children.map((item, at) => <View key={at} style={{flexDirection: 'row', gap: 10, paddingLeft: 6}}>
        <Text style={style}>{node.type === 'bullet_list' ? '•' : `${Number(node.attrs.start ?? 1) + at}.`}</Text><View style={{flex: 1, minWidth: 0}}>{render(item.children)}</View>
      </View>)}</View>
      case 'blockquote': return <View key={key} style={{paddingLeft: 12, borderLeftWidth: 3, borderColor: color.border, marginVertical: 8}}>{children}</View>
      case 'hr': return <View key={key} style={{borderTopWidth: 1, borderColor: color.border, marginVertical: 12}} />
      case 'link': case 'image': {const href = proseLink(node.attrs.href ?? node.attrs.src ?? ''); return <Text key={key} accessibilityRole={href ? 'link' : 'text'} style={{color: href ? color.accent : color.ink}}
        {...(href ? {onPress: () => {setLinkError(''); void Promise.resolve(openExternalLink(href)).catch(() => setLinkError('The link could not be opened. Copy its address and try again.'))}} : {})}>{node.type === 'image' ? node.content || 'Open image' : children}</Text>}
      case 'table': return <ScrollView key={key} horizontal accessibilityLabel="Table" style={{marginVertical: 10}}><View>{children}</View></ScrollView>
      case 'thead': case 'tbody': return <View key={key}>{children}</View>
      case 'tr': return <View key={key} style={{flexDirection: 'row'}}>{children}</View>
      case 'th': case 'td': return <View key={key} style={{width: 180, padding: 10, borderWidth: 1, borderColor: color.border, backgroundColor: node.type === 'th' ? color.fill : undefined}}><Text selectable style={style}>{children}</Text></View>
      default: return <Text key={key} selectable style={style}>{node.children.length ? children : node.content}</Text>
    }
  })
  return <View style={{minWidth: 0}}>{render(tree)}{!!linkError && <Text accessibilityRole="alert" style={{color: color.danger}}>{linkError}</Text>}</View>
})
