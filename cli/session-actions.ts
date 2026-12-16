import {isObject} from '../utils/object.ts'
import {displaySessionId} from '../sdk/client/session-control.ts'
import {terminalMenu} from './terminal-menu.ts'
import {terminalLine} from './terminal-rows.ts'

export type Selection = Readonly<{command: 'open' | 'input'; target: string}>
type ActionPage = Readonly<{title: string; actions: readonly Selection[]}>

// Output can offer an operation. Only a local keypress can select it.
export function sessionActions(value: unknown): ActionPage | undefined {
  if (!isObject(value) || value.type !== 'session.actions' || typeof value.title !== 'string' || !Array.isArray(value.actions)) return
  const actions: Selection[] = []
  for (const item of value.actions) {
    if (!isObject(item) || typeof item.target !== 'string' || !item.target || terminalLine(item.target) !== item.target) return
    const {command, target} = item
    if (command !== 'input' && command !== 'open') return
    actions.push({command, target})
  }
  return {title: terminalLine(value.title), actions}
}

export function actionLabel(action: Selection) {
  return action.command === 'input' ? action.target : action.command + ' ' + displaySessionId(action.target)
}

export async function selectSessionAction(page: ActionPage, url: string, signal: AbortSignal) {
  let selection: Selection | undefined
  await terminalMenu(() => ({title: page.title, notice: 'Runtime ' + url, items: page.actions.map((item, index) => ({
    id: String(index), label: actionLabel(item), action: () => {selection = item},
  }))}), signal)
  return selection
}
