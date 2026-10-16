import {useEffect, useState} from 'react'
import {Pressable, ScrollView, Text, View, type ViewStyle} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import {TextField} from '../ui/text-field.tsx'
import type {InputRequest, InputAnswer} from '../../../../machine/ui/input.ts'
import {Choices} from '../platform/choices'
import {Button} from '../ui/button.tsx'
import {useTheme} from '../ui/theme.tsx'
import {inputAnswerText} from '../message-content.ts'

// Host-owned controls. Content cannot execute code or choose its recipient.
// The same component works in a conversation and a standalone surface view.
// A single choice without text is its own answer: choosing it sends it.
export function InputRequestView({request, answer, disabled, submit, frame}: {
  request: InputRequest; answer?: InputAnswer | undefined; disabled:boolean; submit(answer:InputAnswer):Promise<void>; frame?: ViewStyle | undefined
}) {
  const {color}=useTheme()
  const [selected,setSelected]=useState<readonly string[]>([]), [text,setText]=useState(''), [busy,setBusy]=useState(false)
  // An accepted answer is the answer at once; its delivery is the machine's business.
  const [sent,setSent]=useState<InputAnswer>()
  const given=answer ?? sent
  useEffect(()=>{if(answer){setSelected(answer.selected);setText(answer.text)}},[answer])
  const locked=disabled || busy || !!given
  const send=async(value:InputAnswer)=>{setBusy(true);try{await submit(value);setSent(value)}catch{/* The surface shows why. */}finally{setBusy(false)}}
  // An answered question is one quiet line of the work, out of its card: what
  // was asked and what was chosen.
  if(given)return <View testID="input-request" style={{flexDirection:'row',alignItems:'flex-start',gap:6,minWidth:0}}>
    <Ionicons name="checkmark-circle-outline" size={16} color={color.muted} style={{marginTop:2}} />
    <Text style={{flex:1,minWidth:0,color:color.secondary,fontSize:13,lineHeight:20}}>{request.question}{' '}
      <Text style={{color:color.ink,fontWeight:'600'}}>{inputAnswerText(given,given.selected.map(id=>request.options.find(option=>option.id===id)?.label ?? id))}</Text></Text>
  </View>
  const question=<View style={{gap:8}}>
    <Text style={{color:color.ink,fontSize:15}}>{request.question}</Text>
    {request.details!==undefined && <RequestDetails text={request.details} />}
  </View>
  if(!request.multiple && !request.allowText)return <View testID="input-request" style={{gap:10,...frame}}>
    {question}
    <View accessibilityLabel="Answers" style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {request.options.map(option=>{
        const chosen=selected.includes(option.id)
        return <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={option.label} accessibilityState={{disabled:locked,selected:chosen}} disabled={locked}
          onPress={()=>{setSelected([option.id]);void send({status:'answered',selected:[option.id],text:''})}}
          style={({pressed})=>({minHeight:44,minWidth:88,maxWidth:'100%',alignItems:'center',justifyContent:'center',paddingHorizontal:18,paddingVertical:10,borderRadius:22,borderWidth:1,
            borderColor:color.accent,backgroundColor:chosen || pressed?color.accentSoft:color.surface,opacity:locked && !chosen?0.5:1})}>
          <Text style={{color:color.accent,fontSize:15,fontWeight:'600'}}>{option.label}</Text>
        </Pressable>
      })}
    </View>
  </View>
  return <View testID="input-request" style={{gap:8,...frame}}>
    {question}
    <Choices label="Answer options" options={request.options} selected={selected} multiple={request.multiple} disabled={locked}
      change={id=>setSelected(prior=>request.multiple ? prior.includes(id) ? prior.filter(value=>value!==id) : [...prior,id] : [id])} />
    {request.allowText && <TextField accessibilityLabel="Your answer" placeholder="Your answer" value={text} editable={!locked} onChangeText={setText}
      multiline maxLength={8000} />}
    <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      <Button label="Send answer" primary disabled={locked || !selected.length && !text.trim()}
        onPress={()=>{void send({status:'answered',selected,text})}} />
      <Button label="Decline" disabled={locked} onPress={()=>{void send({status:'declined',selected:[],text:''})}} />
    </View>
  </View>
}

// The exact subject of a request, such as a command to approve, as written.
export function RequestDetails({text}: {text: string}) {
  const {color}=useTheme()
  return <ScrollView nestedScrollEnabled style={{maxHeight:200,borderRadius:10,backgroundColor:color.panel}}>
    <Text selectable style={{padding:10,color:color.ink,fontFamily:'monospace',fontSize:13,lineHeight:19}}>{text}</Text>
  </ScrollView>
}
