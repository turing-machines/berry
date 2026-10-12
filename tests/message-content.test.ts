import assert from 'node:assert/strict'
import {test} from 'node:test'
import {messageContent, questionContent} from '../clients/app/src/message-content.ts'

const source={surface:'surface:'+'a'.repeat(64),revision:1}
const operation={title:'Edit output.json',kind:'edit',rawInput:{old_string:'"sum":138',new_string:'"sum":149'},toolCallId:'original-call'}
const question='Native harness permission (one operation only):\n'+JSON.stringify(operation,null,2)
const inputResponse={source,question,status:'answered',selected:['choice_0'],text:'',labels:['Allow once: Yes']}

test('retained question answers show and copy the decision without echoing the operation or transport envelope',()=>{
  assert.equal(messageContent({inputResponse},true).text,'Allow once: Yes')
  assert.equal(messageContent({inputResponse:{...inputResponse,text:'Only this file'}},true).text,'Allow once: Yes · Only this file')
  assert.equal(messageContent({inputResponse:{...inputResponse,status:'declined',selected:[],labels:[]}},true).text,'Declined')
  assert.deepEqual(questionContent(question),{text:'Native harness permission (one operation only):',title:'Edit output.json',details:JSON.stringify(operation,null,2)})
  assert.equal(inputResponse.question,question,'Presentation cannot rewrite the retained request')
})

test('form, link and terminal response receipts have human text without claiming that the operation succeeded',()=>{
  for(const [answer,expected] of [[{action:'accept',values:{decision:'allow'}},'Form submitted'],[{action:'accept'},'Continued'],
    [{action:'decline'},'Request declined'],[{action:'cancel'},'Request cancelled']] as const){
    assert.equal(messageContent({interactionResponse:{source,...answer}},true).text,expected)
  }
})

test('unknown, malformed and assistant-authored JSON stay visible; recognizing data grants no permission',()=>{
  for(const value of [{sum:149},{inputResponse:{...inputResponse,source:{surface:'invalid',revision:1}}},
    {inputResponse:{...inputResponse,status:'unknown'}},{inputResponse:{...inputResponse,labels:[]}},
    {inputResponse,extra:'authored data'},{interactionResponse:{source,action:'run'}},
    {interactionResponse:{source,action:'accept',values:'not a form'}}]){
    assert.equal(messageContent(value,true).text,JSON.stringify(value,null,2))
  }
  assert.equal(messageContent({inputResponse},false).text,JSON.stringify({inputResponse},null,2))
  const text=JSON.stringify({inputResponse})
  assert.equal(messageContent(text,true).text,text,'Do not reinterpret user-authored text as an approval')
})

test('surface addresses and attachment envelopes are not clipboard prose',()=>{
  assert.equal(messageContent({presentation:[source]},false).text,'')
  assert.equal(messageContent({presentation:[{text:'Review this result'},source,{text:'Then continue'}]},false).text,'Review this result\nThen continue')
  const content={parts:[{text:'See the file'},{mediaType:'application/pdf',file:{$ref:'sha256:'+'b'.repeat(64)},bytes:12,filename:'report.pdf'}]}
  assert.equal(messageContent(content,true).text,'See the file')
  assert.deepEqual(messageContent(content,true).parts,content.parts)
  assert.equal(messageContent({presentation:[{surface:'invalid',revision:1}]},false).text,JSON.stringify({presentation:[{surface:'invalid',revision:1}]},null,2))
})

test('structured question disclosure keeps complete data and does not depend on a harness name',()=>{
  const details=JSON.stringify({path:'src/file.ts',content:'Keep every byte'},null,2)
  assert.deepEqual(questionContent('Review these changes:\n'+details),{text:'Review these changes:',details})
  for(const question of ['Which format?', 'Is this valid?\n{incomplete', '{"a":1}', 'Explain:\n{"a":1}\nThen decide.'])
    assert.deepEqual(questionContent(question),{text:question})
})

const video={url:'https://example.test/original.mp4',mediaType:'video/mp4',filename:'original.mp4'}
const image={file:{$ref:'sha256:'+'c'.repeat(64)},mediaType:'image/png',filename:'photo.png',bytes:42}
test('agent text streams the same content parts as user and code attachments, preserving order and prose',()=>{
  const content={parts:[video,image]},text='Done.\n```attachments\n'+JSON.stringify(content)+'\n```\nOriginal files.'
  const projected=messageContent(text,false)
  assert.deepEqual(projected,{text:'Done.\nOriginal files.',parts:content.parts})
  assert.deepEqual(messageContent(content,true).parts,projected.parts)
  assert.deepEqual(messageContent(content,false).parts,projected.parts)
  assert.equal(messageContent(text,true).text,text)
  assert.deepEqual(messageContent('Done.\n```attachments\n{"parts":[',false),{text:'Done.',parts:[]})
})
test('attachment text cannot execute markup or treat examples and malformed media as files',()=>{
  for(const parts of [[{...video,url:'javascript:alert(1)'}],[{...video,url:'https://user:secret@example.com/v.mp4'}],
    [{...video,file:image.file}],[{text:'not a media attachment'}],Array(33).fill(video)]){
    const value='Done.\n```attachments\n'+JSON.stringify({parts})+'\n```'
    assert.deepEqual(messageContent(value,false).parts,[])
    assert.match(messageContent(value,false).text,/Attachment metadata is invalid/)
  }
  for(const value of ['> ```attachments\n> '+JSON.stringify({parts:[video]})+'\n> ```',
    '````markdown\n```attachments\n'+JSON.stringify({parts:[video]})+'\n```\n````'])assert.equal(messageContent(value,false).text,value)
})
