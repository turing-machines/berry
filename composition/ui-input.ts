import type {Machine} from '../machine/machine.ts'
import type {Clock} from '../machine/control/clock.ts'
import type {Binding} from '../machine/control/step.ts'
import {validateInput, type ToolDefinition} from '../machine/control/tool-definition.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'
import {Surfaces, UIRefusal, type Publication} from '../machine/ui/surfaces.ts'
import {inputRequestSchema, inputAnswerSchema, readInputRequest, readInputAnswer} from '../machine/ui/input.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import {isObject, hasKeys} from '../utils/object.ts'
import type {UIActions} from './ui-actions.ts'

const request: ToolDefinition = {name:'request_user_input',description:'Display a question with ready-made answer controls in one call. Supply question, options [{id,label}], multiple and allowText. Finish this turn after requesting; do not call show_ui. The answer arrives as input to this same instance. Requires an explicitly forwarded output port. Empty options with allowText:true requests free text. No HTML, files, build or service.',input:inputRequestSchema,output:{type:'object'}}
const answer: ToolDefinition = {name:'submit_user_input',description:'Deliver the single answer of an admitted input publication to its bound instance. Host action only; no recipient argument.',input:inputAnswerSchema,output:{type:'object'}}

// An input request is an ordinary retained publication with one bounded action.
// No waiting Promise, question registry, agent build or separate continuation.
export class UIInputs {
  readonly bindings: readonly Binding[]
  readonly #machine: Machine
  readonly #surfaces: Surfaces
  constructor(machine: Machine, surfaces: Surfaces, actions: UIActions, clock: Clock) {
    this.#machine=machine;this.#surfaces=surfaces
    this.bindings=[request,answer].map(definition=>({id:definition.name,version:address({implementation:'ui-input-v1',definition}),
      ...(definition.name===request.name?{port:{input:false,output:true,limits:{messages:1,bytes:65536,pending:1}}}:{}),tool:{definition,execute:async(input,call)=>{
      validateInput(definition,input);call.signal.throwIfAborted()
      try {
        const accepted=await machine.queries.atCall(call.id), caller=machine.inspect(accepted.id)
        const receipt=caller.calls.find(item=>item.id===call.id)
        if (!receipt?.dispatched || receipt.outcome || caller.outcome || receipt.target?.id!==definition.name) throw new UIRefusal('Input requires an active admitted call')
        const owner=machine.queries.first(caller.rootId), root=machine.inspect(owner)
        if (definition.name===request.name) {
          if (!root.target.port?.input || root.requestId?.startsWith('ui:')) throw new UIRefusal('Request input from an agent instance with an input port')
          if(!call.port || !receipt.output)throw new UIRefusal('Input controls require an explicitly connected output port')
          const question=readInputRequest(input), memory=new Memory()
          const {deadline,...budget}=root.limits
          const limits={...budget,timeout:Math.max(1,deadline-clock.now())}
          // This capability delegates only one answer to the requesting instance.
          // Granting request_user_input authorizes this narrow host-owned action;
          // the model cannot select a recipient or arbitrary Tool through it.
          const action=actions.bind({name:'answer',tool:answer.name,uses:1,limits,access:{input:'instance'}},[answer.name],memory)
          await machine.admit(exportBundle(memory,memory.put([action.root])))
          const publication=await surfaces.publish(owner,call.id,{title:question.question.slice(0,200),fallback:question.question,
            document:{format:'input',content:{version:'input-v1',request:question}},actions:[action],active:true,instanceId:owner},undefined,call.signal)
          const source={surface:publication.surface,revision:publication.revision}
          await call.port.emit({id:call.id,kind:'message',content:{presentation:[source]}})
          return {isError:false,content:source}
        }
        const context=root.requestId?.startsWith('ui:') ? await surfaces.context(root.requestId) : undefined
        if (!context || context.interaction.target!==root.target.id || context.interaction.action!=='answer'
          || context.publication.actions[0]?.access?.input!=='instance' || !context.publication.instanceId) throw new UIRefusal('Answer requires its accepted input publication')
        const question=this.read(context.publication), value=readInputAnswer(question,input)
        const source=context.interaction.source
        const content={inputResponse:{source,question:question.question,...value,
          labels:value.selected.map(id=>question.options.find(option=>option.id===id)!.label)}}
        const delivered=await machine.sendInstance(context.publication.instanceId,{id:context.interaction.id,content},context.interaction.limits,call.signal)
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

  validate(publication: Publication, action: string, input: Json): void {
    if (publication.document.format!=='input') return
    if (action!=='answer') throw new UIRefusal('Input publication only accepts an answer')
    try {readInputAnswer(this.read(publication),input)} catch(error) {throw new UIRefusal(error instanceof Error ? error.message : 'Invalid answer')}
  }

  async view(publication: Publication) {
    const inputRequest=this.read(publication), source: SurfaceReference={surface:publication.surface,revision:publication.revision}
    const response=(await this.#surfaces.interactions(source,'')).items[0]
    return {inputRequest,...(response ? {inputResponse:{answer:response.input,
      outcome:response.executionId ? this.#machine.inspect(response.executionId).outcome : null}} : {})}
  }
}
