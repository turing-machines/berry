import type {Binding, StepInput} from '../machine/control/step.ts'
import {readOutcome, type Target} from '../machine/control/call.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {Presentation} from './links.ts'
import {evaluate} from './values.ts'
import type {Update} from '../machine/ports/port.ts'
import {isReference,type Reference} from '../machine/memory/memory.ts'

type Frame = {implementation: 'native-presentation-v1'; routine: Json; published: string[]; inputs: Reference[]}
const frame = (state: Json): Frame => {
  if (state === null) return {implementation: 'native-presentation-v1', routine: null, published: [],inputs:[]}
  if (!isObject(state) || !hasKeys(state, ['implementation', 'routine', 'published','inputs'])
    || state.implementation !== 'native-presentation-v1' || !Array.isArray(state.published)
    || !Array.isArray(state.inputs) || !state.inputs.every(isReference)
    || !state.published.every(id => typeof id === 'string')) throw new Error('Invalid Native presentation continuation')
  return state as Frame
}

// Native emits a durable publication source through its ordinary output Port.
// Only publication progress is retained here: Control still owns every call.
// The UI host validates the resulting document against the captured catalog.
export function presentCalls(binding: Binding, declarations: readonly {target: Target; presentation: Presentation}[], capability:Target,
  formats:readonly {format:string;catalogs:readonly {id:string;version:string}[]}[]): Binding {
  if (!declarations.length) return binding
  if (!('step' in binding) || !binding.port?.output) throw new Error('Connection presentation requires the routine output port')
  const selected = new Map(declarations.map(item => [address(item.target), item.presentation]))
  const unwrap = (input: StepInput) => ({...input, state: frame(input.state).routine})
  return {...binding,
    describeState: async (state,memory) => ({...(binding.describeState ? await binding.describeState(frame(state).routine,memory) as Record<string,Json> : {}),
      ui:{capability,targets:declarations.map(item=>item.target)}} as Json),
    ...(binding.resume ? {resume: async input => ({...frame(input.state), routine: await binding.resume!({...unwrap(input), outcome: input.outcome})})} : {}),
    step: async input => {
      const saved = frame(input.state), published = new Set(saved.published)
      const updates: Update[] = []
      for (const call of input.calls) {
        const declaration = call.target && selected.get(address(call.target))
        if (!declaration || call.rejected || published.has(call.id)
          || declaration.when === 'completed' && call.outcome?.status !== 'completed') continue
        published.add(call.id)
        try {
          if(!isObject(declaration.value) || !hasKeys(declaration.value,['format','document','title','fallback']))throw new Error('Invalid declared publication')
          if(!input.memory)throw new Error('Presentation requires retained call input')
          const values={input:call.args===null?null:await input.memory.get(call.args),call:{id:call.id,executionId:call.childId},output:call.outcome ? (await readOutcome(call.outcome, ref => input.memory!.get(ref))).content : null}
          const format=evaluate(declaration.value.format!,values)
          const profile=formats.find(item=>item.format===format)
          if(!profile)throw new Error('Presentation format is outside the captured catalog')
          const publication=evaluate(declaration.value,{...values,catalogs:profile.catalogs.map(item=>({...item}))})
          updates.push({kind:'message',content:{type:'ui.presentation',callId:call.id,publication}})
        } catch {
          // A view-expression failure cannot cancel already admitted work or
          // repeat it. The failed publication attempt is visible and retained.
          updates.push({kind:'message',content:{presentation:[{text:'Work was accepted, but its declared interface could not be prepared.'}]}})
        }
      }
      const step = await binding.step(unwrap(input))
      // Retain the original proposed operands by Content reference. A later
      // computation cannot read arbitrary History merely by knowing an address.
      const inputs=saved.inputs.filter(ref=>input.calls.some(call=>!call.rejected && call.args===ref.$ref && !published.has(call.id)))
      for(const call of step.calls)if(typeof call.target!=='string' && selected.has(address(call.target)) && call.args!==undefined){
        if(!input.memory)throw new Error('Presentation requires retained computation operands')
        const ref=input.memory.put(call.args)
        if(!inputs.some(item=>item.$ref===ref.$ref))inputs.push(ref)
      }
      return {...step, state: {...saved, routine: step.state, published: [...published],inputs},
        ...(updates.length || step.updates ? {updates: [...updates, ...step.updates ?? []]} : {}),
        ...(step.calls.some(call => typeof call.target !== 'string' && selected.get(address(call.target))?.when === 'accepted') ? {again: true} : {})}
    }}
}
