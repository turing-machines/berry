import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Binding} from '../machine/control/step.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {Surfaces, UIRefusal, type Publication} from '../machine/ui/surfaces.ts'
import {inputRequestSchema, inputAnswerSchema, readInputRequest, readInputAnswer} from '../machine/ui/input.ts'
import {readInteractionRequest, readInteractionAnswer, interactionRequestSchema, interactionAnswerSchema, terminalRequestSchema} from '../machine/ui/interaction.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import type {UIActions} from './ui-actions.ts'
import { immutable } from '../machine/memory/value.ts'

const request: ToolDefinition = immutable({name:'machine.user.request',description:'Ask the user one question, present a bounded form, or request consent to open an HTTPS link. A question supplies question, options [{id,label}], multiple and allowText; empty options require allowText:true. A form or link supplies kind, title, message and fields or url. Forms collect non-sensitive values only, never credentials. Link acceptance records consent, not authentication success. Finish this turn after requesting. Requires an explicitly forwarded output Port; one validated answer returns only to this instance. No separate UI publication is needed.',input:{oneOf:[inputRequestSchema,interactionRequestSchema]},output:{type:'object'}})
const respond: ToolDefinition = immutable({name:'machine.user.respond',visibility:'contextual',description:'Deliver the single validated answer of its admitted host-owned question, form, link or terminal publication. Host action only; no recipient argument.',input:{oneOf:[inputAnswerSchema,interactionAnswerSchema]},output:{type:'object'}})
const terminal: ToolDefinition = immutable({name:'machine.user.terminal',description:'Present an already admitted, task-scoped interactive terminal for the user. Supply kind: terminal, title, message, channel and use. The host channel owns the original process and input lease; this document cannot launch or replay a process. Terminal input goes directly to its host, never through this conversation or saved form drafts. The user may finish, decline or cancel.',input:terminalRequestSchema,output:{type:'object'}})

// An input request is an ordinary retained publication with one bounded action.
// No waiting Promise, question registry, agent build or separate continuation.
export class UIInputs {
  readonly bindings: readonly Binding[]
  readonly #machine: Machine
  readonly #surfaces: Surfaces
  constructor(machine: Machine, surfaces: Surfaces, actions: UIActions, clock: Clock) {
    this.#machine=machine;this.#surfaces=surfaces
    this.bindings=[request,respond,terminal].map(definition=>({id:definition.name,version:address({implementation:'ui-input-v2',definition}),
      ...(definition.name!==respond.name?{port:{input:false,output:true,limits:{messages:1,bytes:65536,pending:1}}}:{}),tool:{definition,execute:async(input,call)=>{
      validateInput(definition,input);call.signal.throwIfAborted()
      try {
        const accepted=await machine.queries.atCall(call.id), caller=machine.inspect(accepted.id)
        const receipt=caller.calls.find(item=>item.id===call.id)
        if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id!==definition.name) throw new UIRefusal('Input requires an active admitted call')
        const owner=machine.queries.first(caller.rootId), root=machine.inspect(owner)
        if (definition.name!==respond.name) {
          if (!root.target.port?.input || root.requestId?.startsWith('ui:')) throw new UIRefusal('Request input from an agent instance with an input port')
          if(!call.port || !receipt.output)throw new UIRefusal('Input controls require an explicitly connected output port')
          const question=definition.name===request.name && isObject(input) && 'question' in input ? readInputRequest(input) : readInteractionRequest(input,definition.name===terminal.name), memory=new Memory()
          if(definition.name===terminal.name && (!('kind' in question) || question.kind!=='terminal'))throw new UIRefusal('Terminal publication requires an existing terminal reference')
          const {deadline,...budget}=machine.inspect(caller.rootId).limits
          const limits={...budget,timeout:Math.max(1,deadline-clock.now())}
          // This capability delegates only one answer to the requesting instance.
          // Granting the request authorizes this narrow host-owned action;
          // the model cannot select a recipient or arbitrary Tool through it.
          const target=respond.name
          const action=actions.bind({name:'answer',tool:target,uses:1,limits,access:{input:'instance'}},[target],memory)
          await machine.admit(exportBundle(memory,memory.put([action.root])))
          const title='question' in question ? question.question.slice(0,200) : question.title
          const publication=await surfaces.publish(owner,call.id,{title,fallback:'question' in question ? question.question : question.message,
            document:{format:'input',content:{version:'question' in question ? 'input-v1' : definition.name===terminal.name ? 'terminal-v1' : 'interaction-v1',request:question}},actions:[action],active:true,instanceId:owner,inputExecutionId:caller.rootId},undefined,call.signal)
          const source={surface:publication.surface,revision:publication.revision}
          await call.port.emit({id:call.id,kind:'message',content:{presentation:[source]}})
          return {isError:false,content:source}
        }
        const context=root.requestId?.startsWith('ui:') ? await surfaces.context(root.requestId) : undefined
        if (!context || context.interaction.target!==root.target.id || context.interaction.action!=='answer'
          || context.publication.actions[0]?.access?.input!=='instance' || !context.publication.instanceId) throw new UIRefusal('Answer requires its accepted input publication')
        const source=context.interaction.source
        let content: Json
        if (isObject(context.publication.document.content) && context.publication.document.content.version!=='input-v1') {
          const question=this.interaction(context.publication), value=readInteractionAnswer(question,input)
          content={interactionResponse:{source,...value}}
        } else {
          const question=this.read(context.publication), value=readInputAnswer(question,input)
          content={inputResponse:{source,question:question.question,...value,
            labels:value.selected.map(id=>question.options.find(option=>option.id===id)!.label)}}
        }
        const delivered=await actions.sendInput(context.publication,{id:context.interaction.id,content,
          source:{execution:caller.id,instance:owner,call:call.id},correlation:context.interaction.id},context.interaction.limits,call.signal)
        return {isError:false,content:delivered}
      } catch(error) {
        if (error instanceof UIRefusal) return {isError:true,content:{error:error.message}}
        throw error
      }
    }}}))
  }

  read(publication: Publication) {
    const content=publication.document.content
    if (publication.document.format!=='input' || !isObject(content) || !hasKeys(content,['version','request']) || content.version!=='input-v1') throw new UIRefusal('Input document contract is unavailable')
    return readInputRequest(content.request)
  }

  interaction(publication: Publication) {
    const content=publication.document.content
    if (publication.document.format!=='input' || !isObject(content) || !hasKeys(content,['version','request']) || !['interaction-v1','terminal-v1'].includes(String(content.version))) throw new UIRefusal('Interaction document contract is unavailable')
    const question=readInteractionRequest(content.request,content.version==='terminal-v1')
    if(content.version==='terminal-v1' && question.kind!=='terminal')throw new UIRefusal('Invalid terminal publication')
    return question
  }

  validate(publication: Publication, action: string, input: Json): void {
    if (publication.document.format!=='input') return
    if (action!=='answer') throw new UIRefusal('Input publication only accepts an answer')
    try {
      if (isObject(publication.document.content) && ['interaction-v1','terminal-v1'].includes(String(publication.document.content.version))) readInteractionAnswer(this.interaction(publication),input)
      else readInputAnswer(this.read(publication),input)
    } catch(error) {throw new UIRefusal(error instanceof Error ? error.message : 'Invalid answer')}
  }

  async view(publication: Publication) {
    const source: SurfaceReference={surface:publication.surface,revision:publication.revision}
    const response=(await this.#surfaces.interactions(source,'')).items[0]
    const outcome = response?.executionId ? this.#machine.inspect(response.executionId).outcome : null
    const observed=response ? {answer:response.input,outcome:outcome ? await this.#machine.outcome(outcome) : null} : undefined
    return isObject(publication.document.content) && ['interaction-v1','terminal-v1'].includes(String(publication.document.content.version))
      ? {interactionRequest:this.interaction(publication),...(observed ? {interactionResponse:observed} : {})}
      : {inputRequest:this.read(publication),...(observed ? {inputResponse:observed} : {})}
  }
}
