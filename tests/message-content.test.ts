import assert from 'node:assert/strict'
import {test} from 'node:test'
import {inputAnswerText, messageContent, questionResponse} from '../clients/app/src/message-content.ts'

const source={surface:'surface:'+'a'.repeat(64),revision:1}
const inputResponse={source,question:'Allow Claude Code to make this change?',status:'answered',selected:['choice_0'],text:'',labels:['Yes']}

test('an answer is shown with its question, never as a chat message, and reads as the chosen words',()=>{
  assert.equal(questionResponse({inputResponse}),true)
  assert.equal(questionResponse({inputResponse:{...inputResponse,status:'declined',selected:[],labels:[]}}),true)
  for(const answer of [{action:'accept',values:{decision:'allow'}},{action:'accept'},{action:'decline'},{action:'cancel'}])
    assert.equal(questionResponse({interactionResponse:{source,...answer}}),true)
  assert.equal(inputAnswerText({status:'answered',selected:['choice_0'],text:''},['Yes']),'Yes')
  assert.equal(inputAnswerText({status:'answered',selected:['choice_0'],text:'Only this file'},['Yes']),'Yes · Only this file')
  assert.equal(inputAnswerText({status:'declined',selected:[],text:''},[]),'Declined')
})

test('unknown, malformed and assistant-authored JSON stay visible; recognizing data grants no permission',()=>{
  for(const value of [{sum:149},{inputResponse:{...inputResponse,source:{surface:'invalid',revision:1}}},
    {inputResponse:{...inputResponse,status:'unknown'}},{inputResponse:{...inputResponse,labels:[]}},
    {inputResponse,extra:'authored data'},{interactionResponse:{source,action:'run'}},
    {interactionResponse:{source,action:'accept',values:'not a form'}},{interactionResponse:{source,action:'decline',values:{}}}]){
    assert.equal(questionResponse(value),false)
    assert.equal(messageContent(value,true).text,JSON.stringify(value,null,2))
  }
  assert.equal(messageContent({inputResponse},false).text,JSON.stringify({inputResponse},null,2))
  const text=JSON.stringify({inputResponse})
  assert.equal(questionResponse(text),false,'Do not reinterpret user-authored text as an approval')
  assert.equal(messageContent(text,true).text,text)
})

test('surface addresses and attachment envelopes are not clipboard prose',()=>{
  assert.equal(messageContent({presentation:[source]},false).text,'')
  assert.equal(messageContent({presentation:[{text:'Review this result'},source,{text:'Then continue'}]},false).text,'Review this result\nThen continue')
  const content={parts:[{text:'See the file'},{mediaType:'application/pdf',file:{$ref:'sha256:'+'b'.repeat(64)},bytes:12,filename:'report.pdf'}]}
  assert.equal(messageContent(content,true).text,'See the file')
  assert.deepEqual(messageContent(content,true).parts,content.parts)
  assert.equal(messageContent({presentation:[{surface:'invalid',revision:1}]},false).text,JSON.stringify({presentation:[{surface:'invalid',revision:1}]},null,2))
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
