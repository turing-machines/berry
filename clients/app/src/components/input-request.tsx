import {useEffect, useState} from 'react'
import {Text, TextInput, View} from 'react-native'
import type {InputRequest, InputAnswer} from '../../../../machine/ui/input.ts'
import {Button} from './button.tsx'
import {useTheme} from '../theme.tsx'
import {Details} from './collection.tsx'
import {inputAnswerText, questionContent} from '../message-content.ts'

// Host-owned controls. Content cannot execute code or choose its recipient.
// The same component works in a conversation and a standalone surface view.
export function InputRequestView({request, answer, disabled, submit}: {
  request: InputRequest; answer?: InputAnswer | undefined; disabled:boolean; submit(answer:InputAnswer):Promise<void>
}) {
  const {color}=useTheme()
  const [selected,setSelected]=useState<readonly string[]>([]), [text,setText]=useState(''), [busy,setBusy]=useState(false)
  useEffect(()=>{if(answer){setSelected(answer.selected);setText(answer.text)}},[answer])
  const locked=disabled || busy || !!answer
  const send=async(value:InputAnswer)=>{setBusy(true);try{await submit(value)}finally{setBusy(false)}}
  const content=questionContent(request.question)
  const question=<View style={{gap:6}}>
    <Text style={{color:color.ink,fontSize:15}}>{content.text}</Text>
    {!!content.title && <Text selectable style={{color:color.ink,fontSize:15,fontWeight:'600'}}>{content.title}</Text>}
    {content.details!==undefined && <Details label="Details"><Text selectable style={{color:color.secondary,fontSize:13}}>{content.details}</Text></Details>}
  </View>
  if(answer)return <View style={{gap:8}}>
    {question}
    <Text style={{color:color.ink,fontWeight:'600'}}>{inputAnswerText(answer,answer.selected.map(id=>request.options.find(option=>option.id===id)?.label ?? id))}</Text>
  </View>
  return <View style={{gap:8}}>
    {question}
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
      {request.options.map(option=><Button key={option.id} label={option.label} selected={selected.includes(option.id)} disabled={locked}
        onPress={()=>setSelected(prior=>request.multiple ? prior.includes(option.id) ? prior.filter(id=>id!==option.id) : [...prior,option.id] : [option.id])} />)}
    </View>
    {request.allowText && <TextInput accessibilityLabel="Your answer" placeholder="Your answer" value={text} editable={!locked} onChangeText={setText}
      multiline maxLength={8000} style={{color:color.ink,borderColor:color.border,borderWidth:1,borderRadius:8,padding:10}} />}
    <View style={{flexDirection:'row',gap:8}}>
      <Button label="Send answer" primary disabled={locked || !selected.length && !text.trim()}
        onPress={()=>{void send({status:'answered',selected,text})}} />
      <Button label="Decline" disabled={locked} onPress={()=>{void send({status:'declined',selected:[],text:''})}} />
    </View>
  </View>
}
