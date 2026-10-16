import {useEffect, useState} from 'react'
import {Pressable, ScrollView, Text, View} from 'react-native'
import {TextField} from '../ui/text-field.tsx'
import type {InputRequest, InputAnswer} from '../../../../machine/ui/input.ts'
import {Choices} from '../platform/choices'
import {Button} from '../ui/button.tsx'
import {useTheme} from '../ui/theme.tsx'
import {inputAnswerText} from '../message-content.ts'

// Host-owned controls. Content cannot execute code or choose its recipient.
// The same component works in a conversation and a standalone surface view.
// A single choice without text is its own answer: choosing it sends it.
export function InputRequestView({request, answer, disabled, submit}: {
  request: InputRequest; answer?: InputAnswer | undefined; disabled:boolean; submit(answer:InputAnswer):Promise<void>
}) {
  const {color}=useTheme()
  const [selected,setSelected]=useState<readonly string[]>([]), [text,setText]=useState(''), [busy,setBusy]=useState(false)
  // An accepted answer is the answer at once; its delivery is the machine's business.
  const [sent,setSent]=useState<InputAnswer>()
  const given=answer ?? sent
  useEffect(()=>{if(answer){setSelected(answer.selected);setText(answer.text)}},[answer])
  const locked=disabled || busy || !!given
  const send=async(value:InputAnswer)=>{setBusy(true);try{await submit(value);setSent(value)}catch{/* The surface shows why. */}finally{setBusy(false)}}
  // An answered question is one quiet line: what was asked and what was chosen.
  if(given)return <View testID="input-request" style={{gap:4}}>
    <Text style={{color:color.secondary,fontSize:14}}>{request.question}</Text>
    <Text style={{color:color.ink,fontSize:15,fontWeight:'600'}}>{inputAnswerText(given,given.selected.map(id=>request.options.find(option=>option.id===id)?.label ?? id))}</Text>
  </View>
  const question=<View style={{gap:8}}>
    <Text style={{color:color.ink,fontSize:15}}>{request.question}</Text>
    {request.details!==undefined && <RequestDetails text={request.details} />}
  </View>
  if(!request.multiple && !request.allowText)return <View testID="input-request" style={{gap:10}}>
    {question}
    <View accessibilityLabel="Answers" style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {request.options.map(option=>{
        const chosen=selected.includes(option.id)
        return <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={option.label} accessibilityState={{disabled:locked,selected:chosen}} disabled={locked}
          onPress={()=>{setSelected([option.id]);void send({status:'answered',selected:[option.id],text:''})}}
          style={({pressed})=>({minHeight:44,maxWidth:'100%',justifyContent:'center',paddingHorizontal:16,paddingVertical:10,borderRadius:22,borderWidth:1,
            borderColor:chosen?color.accent:color.border,backgroundColor:chosen?color.accentSoft:pressed?color.fill:color.panel,opacity:locked && !chosen?0.5:1})}>
          <Text style={{color:chosen?color.accent:color.ink,fontSize:14,fontWeight:'600'}}>{option.label}</Text>
        </Pressable>
      })}
    </View>
  </View>
  return <View testID="input-request" style={{gap:8}}>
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
