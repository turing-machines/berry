import type {LiveConnectConfig, Modality, ActivityHandling, Behavior} from '@google/genai'
import type {Operation} from '../../../runtime/linking/contract.ts'
import {ModelFunctions} from '../model-functions.ts'

export type LiveSetup = Readonly<{instructions: string; voice: string; max_output_tokens: number
  tools: readonly Readonly<{name: string; description: string; input: Operation['input']}>[]}>

export function liveSetup(instructions: string, functions: ModelFunctions, voice: string, tokens: number): LiveSetup {
  return {instructions, voice, max_output_tokens: tokens, tools: [...functions.declarations].map(([name, tool]) =>
    ({name, description: tool.description, input: tool.parameters}))}
}

export function liveConfig(setup: LiveSetup, continuation: boolean): LiveConnectConfig {
  return {responseModalities: ['AUDIO' as Modality], systemInstruction: setup.instructions, maxOutputTokens: setup.max_output_tokens,
    inputAudioTranscription: {}, outputAudioTranscription: {}, realtimeInputConfig: {
      automaticActivityDetection: {disabled: false, prefixPaddingMs: 300, silenceDurationMs: 700},
      activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' as ActivityHandling},
    speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName: setup.voice}}},
    ...(continuation && {sessionResumption: {}, contextWindowCompression: {triggerTokens: '65536', slidingWindow: {targetTokens: '32768'}}}),
    ...(setup.tools.length && {tools: [{functionDeclarations: setup.tools.map(tool => ({name: tool.name, description: tool.description,
      parametersJsonSchema: tool.input, behavior: 'BLOCKING' as Behavior}))}]})}
}
