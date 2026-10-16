import {useEffect, useState} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {TextField} from '../ui/text-field.tsx'
import type {InputRequest, InputAnswer} from '../../../../machine/ui/input.ts'
import {Choices} from '../platform/choices'
import {Button} from '../ui/button.tsx'
import {CompactControls} from '../ui/control-density.tsx'
import {useTheme} from '../ui/theme.tsx'
import {inputAnswerText} from '../message-content.ts'

// Host-owned controls. Content cannot execute code or choose its recipient.
// The same component works in a conversation and a standalone surface view.
// In a conversation it is a step of the work's account and reads in its size;
// its answers are a small form, with the app's form controls. A single choice
// without text is its own answer: choosing it sends it.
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
  // An answered question is one quiet line of the work: what was asked and what was chosen.
  if(given)return <Text testID="input-request" style={{color:color.secondary,fontSize:13,lineHeight:20}}>{request.question}{' '}
    <Text style={{color:color.ink,fontWeight:'600'}}>{inputAnswerText(given,given.selected.map(id=>request.options.find(option=>option.id===id)?.label ?? id))}</Text></Text>
  const question=<View style={{gap:8}}>
    <Text style={{color:color.ink,fontSize:13,lineHeight:20,fontWeight:'500'}}>{request.question}</Text>
    {request.details!==undefined && <RequestDetails text={request.details} />}
  </View>
  if(!request.multiple && !request.allowText)return <View testID="input-request" style={{gap:8}}>
    {question}
    <CompactControls><View accessibilityLabel="Answers" style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
      {request.options.map(option=><Button key={option.id} label={option.label} selected={selected.includes(option.id)} disabled={locked}
        onPress={()=>{setSelected([option.id]);void send({status:'answered',selected:[option.id],text:''})}} />)}
    </View></CompactControls>
  </View>
  return <CompactControls><View testID="input-request" style={{gap:8}}>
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
  </View></CompactControls>
}

// The exact subject of a request, such as a command to approve, as written.
export function RequestDetails({text}: {text: string}) {
  const {color}=useTheme()
  return <ScrollView nestedScrollEnabled style={{maxHeight:200,borderRadius:10,backgroundColor:color.panel}}>
    <Text selectable style={{padding:10,color:color.ink,fontFamily:'monospace',fontSize:13,lineHeight:19}}>{text}</Text>
  </ScrollView>
}
