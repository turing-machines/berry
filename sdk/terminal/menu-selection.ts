import {clipPlain, displayWidth, padRight, sanitizeLine} from './text.ts'
import {tableGap} from './table.ts'
import {wheelRows, type TerminalMouseAction} from './input.ts'

type Choice = Readonly<{label: string; current?: boolean; initial?: boolean; separator?: boolean}>

const alphabet = new Intl.Collator('en', {numeric: true})
type ModelName = Readonly<{provider: string; model?: string}>
export function compareModelOptions(a: ModelName, b: ModelName) {
  return alphabet.compare(a.provider, b.provider) || alphabet.compare(a.model ?? '', b.model ?? '')
}

export function connectionLabel(connected: boolean) {return connected ? 'Connected' : 'Not connected'}

// Measure each list once. Only rows with an applied choice reserve a star column.
export function menuColumns<T extends {label: string; detail: string; current?: boolean}>(rows: readonly T[]) {
  let labelWidth = 0, detailWidth = 0
  return rows.map(row => {
    const label = sanitizeLine(row.label), detail = sanitizeLine(row.detail)
    labelWidth = Math.max(labelWidth, displayWidth(label))
    detailWidth = Math.max(detailWidth, displayWidth(detail))
    const marker = row.current === undefined ? '' : row.current ? '* ' : '  '
    return {...row, label, detail, line(width: number) {
      const available = Math.max(1, width - marker.length - tableGap.length)
      const size = Math.min(labelWidth, available - Math.min(detailWidth, Math.floor(available / 2)))
      const name = clipPlain(label, size)
      return clipPlain(marker + name + padRight(displayWidth(name), size) + tableGap + detail, width)
    }}
  })
}

export function providerMenuRows(providers: readonly {provider: string; connected: boolean}[]) {
  return menuColumns(providers.toSorted(compareModelOptions).map(({provider, connected}) =>
    ({id: provider, label: provider, detail: connectionLabel(connected)})))
}

export function modelMenuRows(offers: readonly {provider: string; model: string; selected?: boolean}[], active?: ModelName) {
  return menuColumns(offers.toSorted(compareModelOptions).map(({model, provider, selected}) => ({
    id: provider + '/' + model, label: model, detail: provider, value: {provider, model},
    current: active ? active.provider === provider && active.model === model : selected === true,
  })))
}

export function menuRowRole(cursor: boolean, current?: boolean, marked?: boolean) {
  if (current || marked) return 'chosen'
  if (cursor) return 'cursor'
}

// The visible window and the action on Enter read the same selection.
export class MenuSelection<T extends Choice> {
  readonly #items: readonly T[]
  #matches: readonly T[]
  #query: string | undefined
  #exact: T | undefined
  #index = 0
  #top = 0
  #followSelection = true

  constructor(items: readonly T[], query = '', focus?: T, first?: T) {
    this.#items = items
    this.#matches = items
    this.filter(query)
    const initial = focus ?? (!query && items.find(item => item.current || item.initial))
    if (initial) this.focus(initial)
    const start = first ? this.#matches.indexOf(first) : -1
    if (start >= 0) {
      this.#top = start
      this.#followSelection = false
    }
  }

  get query(): string {return this.#query ?? ''}
  get total(): number {return this.#matches.length}
  get top(): number {return this.#top}
  get selected(): T | undefined {return this.#matches[this.#index]}

  // A command argument may resolve directly even if it is also a prefix of other labels.
  get uniqueMatch(): T | undefined {
    return this.#matches.length === 1 ? this.#matches[0] : this.#exact
  }

  filter(text: string): void {
    if (text === this.#query) return
    this.#followSelection = true
    this.#query = text
    this.#index = 0
    this.#top = 0
    this.#exact = undefined
    const query = text.trim().toLowerCase()
    if (!query && !this.#items.some(item => item.separator)) {
      this.#matches = this.#items
      return
    }
    // Focus the first exact name without changing the catalog order.
    const matches: T[] = []
    let exactCount = 0, divider: T | undefined
    for (const item of this.#items) {
      if (item.separator) {
        if (matches.length) divider = item
        continue
      }
      const name = item.label.toLowerCase()
      if (!name.startsWith(query)) continue
      if (divider) {matches.push(divider); divider = undefined}
      if (name === query) {
        if (!exactCount) this.#index = matches.length
        exactCount++
        this.#exact = exactCount === 1 ? item : undefined
      }
      matches.push(item)
    }
    this.#matches = matches
  }

  focus(item: T): void {
    const index = this.#matches.indexOf(item)
    if (index >= 0 && !item.separator) {this.#index = index; this.#followSelection = true}
  }

  backspace(): void {this.filter(Array.from(this.query).slice(0, -1).join(''))}

  move(key: string, page = 1): boolean {
    const count = this.#matches.length
    switch (key) {
      case 'up': if (count) this.#index = (this.#index + count - 1) % count; break
      case 'down': if (count) this.#index = (this.#index + 1) % count; break
      case 'home': this.#index = 0; break
      case 'end': this.#index = Math.max(0, count - 1); break
      case 'pageup': this.#index = Math.max(0, this.#index - page); break
      case 'pagedown': this.#index = Math.max(0, Math.min(count - 1, this.#index + page)); break
      default: return false
    }
    if (this.#matches[this.#index]?.separator) this.#index += key === 'up' || key === 'pageup' ? -1 : 1
    this.#followSelection = true
    return true
  }

  scroll(action: TerminalMouseAction, capacity: number): boolean {
    const rows = wheelRows(action)
    if (!rows) return false
    this.#followSelection = false
    this.#top = Math.max(0, Math.min(this.total - capacity, this.#top + rows))
    return true
  }

  visible(size: number): readonly T[] {
    this.#top = Math.min(this.#top, Math.max(0, this.total - size))
    if (this.#followSelection) this.#top = Math.max(this.#index - size + 1, Math.min(this.#top, this.#index))
    return this.#matches.slice(this.#top, this.#top + size)
  }
}
