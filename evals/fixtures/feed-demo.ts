import {readFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {ControlledGeneration} from '../../tests/fixtures/model-resource.ts'
import {compose} from '../../composition/compose.ts'
import {compositionLoader} from '../../composition/native.ts'
import {instanceTools} from '../../composition/instance.ts'
import {UIHost} from '../../composition/ui-host.ts'
import {jsonRenderer, htmlRenderer, a2uiRenderer} from '../../composition/ui-renderers.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import type {Generation, GenerationResult} from '../../machine/models/generation.ts'
import type {GenerationDescriptor} from '../../machine/models/descriptor.ts'
import {Agents, agentId} from '../../machine/agents.ts'
import {buildComposition} from '../../native/build.ts'
import {packageBundle} from '../../machine/package.ts'
import {stateTools} from '../../machine/state.ts'
import {retainFile} from '../../machine/files.ts'
import {Memory} from '../../machine/memory/memory.ts'
import {exportBundle} from '../../machine/memory/bundle.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {Machine} from '../../machine/machine.ts'
import type {HostChannel} from '../../server/channel.ts'
import {isObject} from '../../utils/object.ts'
import {catalogId} from '../../adapters/a2ui/catalog.ts'
import {showcaseCards, inlineCard, postcard} from './feed-showcase.ts'

const port = {input: false, output: true, limits: {messages: 256, bytes: 2097152, pending: 8}}
const descriptor: GenerationDescriptor = {connection: 'demo-model', version: '1', provider: 'controlled', id: 'showcase', operation: 'generation',
  input_modalities: ['text', 'image', 'audio', 'video'], output_modalities: ['text'], interaction: 'stream', tools: true, structured_output: true, port,
  context_length: 1000000, max_output_tokens: 32000, settings: {type: 'object', properties: {max_output_tokens: {type: 'integer'}}, additionalProperties: false},
  defaults: {max_output_tokens: 24000}, pricing: null, source: 'Synthetic local showcase; no provider calls', observed_at: '2026-10-12'}
const completed = (text: string): GenerationResult => ({status: 'completed', text, calls: [], continuation: null, usage: null, metadata: null})

export async function feedDemo(options: {token: string; clientOrigin?: string; resource(machine: Machine, clock: SystemClock): Promise<HostChannel>}) {
  class DemoClock extends SystemClock {
    offset = Date.now() - (new Date().setHours(0, 0, 0, 0) - 30 * 60000)
    override now() {return Date.now() - this.offset}
    advance() {this.offset -= 5 * 60000}
  }
  const clock = new DemoClock(), queue: GenerationResult[] = []
  let requests = 0, seeded = false
  const generation: Generation = {definition: {name: 'generate', description: 'Synthetic feed demonstration', input: {}, output: {}}, prepare: input => input as Json,
    async execute(_input, call) {
      requests++
      const result = queue.shift() ?? completed('Это локальная демонстрация интерфейса. Можно менять поля, раскрывать карточки, просматривать вложения и отправлять сообщения. Реальные сервисы и модели здесь не вызываются.')
      for (let n = 0; n < result.text.length; n += seeded ? 24 : 8192) {
        await call.port!.emit({id: `demo-${requests}-${n}`, kind: 'message', content: result.text.slice(n, n + (seeded ? 24 : 8192))})
        if (seeded) await delay(25, undefined, {signal: call.signal})
      }
      return {isError: false, content: result}
    }}
  const catalog = new ModelCatalog([new ControlledGeneration(descriptor, generation, {identity: 'synthetic-showcase'})])
  const grants = ['demo-model', 'machine.ui.publish', 'machine.user.request', 'machine.user.request', 'machine.state.write', 'demo_check']
  let ui!: UIHost
  const machine = await compose(new MemoryStore(), machine => {
    ui = new UIHost(machine, clock, [jsonRenderer, htmlRenderer, a2uiRenderer])
    return [...catalog.bindings, ...ui.bindings, ...instanceTools(machine, ui.instanceScope), ...stateTools(machine.state!, 'user'),
      {id: 'demo_check', version: '1', tool: {definition: {name: 'demo_check', title: 'Демонстрационная проверка', description: 'Локальная проверка искусственных данных.', input: {type: 'object', properties: {}, additionalProperties: false}},
        async execute(_input, call) {
          await call.port!.emit({id: 'demo-report', kind: 'message', content: {type: 'activity.report', id: 'demo-report', title: 'Проверка демонстрационного проекта', status: 'completed',
            text: 'Искусственный отчёт: все три шага завершены.', steps: [{text: 'Проверить данные', status: 'completed'}, {text: 'Подготовить превью', status: 'completed'}, {text: 'Собрать файлы', status: 'completed'}],
            changes: [{path: 'demo/project.json', before: '{"status":"draft"}', after: '{"status":"ready"}'}]}})
          return {isError: false, content: {checked: true}}
        }}, port: {input: false, output: true, limits: {messages: 16, bytes: 65536, pending: 1}}}]
  }, 2, {clock, load: compositionLoader(catalog, grants)})
  const bytes = packageBundle(buildComposition([{path: 'main.md', content: `---
name: main
description: Explore the full Berry feed with synthetic data.
model: {select: {operation: generation, interaction: stream}}
conversation: true
port: {input: true, output: true, limits: {messages: 2048, bytes: 16777216, pending: 16}}
tools: [machine.ui.publish: {output: true}, machine.user.request: {output: true}, machine.user.request: {output: true}, demo_check: {output: true}, machine.state.write]
---
This is a local synthetic UI showcase. Never call an external provider.`}], 'main', [], grants.filter(id => id !== 'demo-model')),
    {name: 'demo/feed-showcase', version: '1'}, {showcase: {title: 'UI Showcase · демонстрация', description: 'Все компоненты в одной искусственной ленте.', entry: 'main'}})
  const root = await machine.prepare(bytes, grants)
  await machine.selectInstallation('showcase', 0, root)
  const limits = {calls: 512, steps: 2048, concurrency: 2, timeout: 12 * 3600000}
  const agents = new Agents(machine, {entrySelection: {id: 'showcase', agent: 'showcase'}, limits}, clock)
  const id = await agents.open(agentId('showcase', 'showcase'))
  const resource = await options.resource(machine, clock)
  const host = new Host(machine, {token: options.token, limits, entrySelection: {id: 'showcase', agent: 'showcase'}, executionId: id,
    ...(options.clientOrigin ? {clientOrigin: options.clientOrigin} : {})}, clock, [ui.resource, resource])
  const url = await host.listen()
  const settle = async (minimum: number) => {
    const end = Date.now() + 30000
    while (Date.now() < end) {
      const current = machine.inspect(machine.queries.latest(id))
      if (current.outcome) throw new Error('Showcase stopped: ' + JSON.stringify(current.outcome))
      if (requests >= minimum && current.status === 'idle') return
      await delay(10)
    }
    throw new Error('Showcase did not settle')
  }
  const exchange = async (input: Json, responses: GenerationResult[]) => {
    clock.advance()
    const minimum = requests + responses.length
    queue.push(...responses)
    await agents.sendInput(id, {id: 'seed-' + requests, content: input}, {...limits, deadline: clock.now() + limits.timeout})
    await settle(minimum)
  }
  const tool = (name: string, args: Json, text = ''): GenerationResult => ({...completed(text), status: 'tool_calls', calls: [{id: `demo-call-${requests}`, name, args}]})
  const file = async (bytes: Uint8Array, mediaType: string, filename: string) => {
    const memory = new Memory()
    const retained = await retainFile(async value => memory.put(value), (async function* () {yield bytes})(), {mediaType, filename})
    await machine.admit(exportBundle(memory, retained.file.$ref))
    return {file: retained.file, mediaType, filename, bytes: retained.manifest.bytes}
  }
  const first = await file(postcard('Northern light', '#274559', '#765063'), 'image/svg+xml', 'northern-light.svg')
  const second = await file(postcard('Quiet coast', '#164e51', '#c78065'), 'image/svg+xml', 'quiet-coast.svg')
  const third = await file(postcard('Afterglow', '#473d74', '#c46a77'), 'image/svg+xml', 'afterglow.svg')
  const video = await file(await readFile(new URL('../../tests/fixtures/attachment.mp4', import.meta.url)), 'video/mp4', 'preview.mp4')
  const document = await file(Buffer.from('BERRY UI SHOWCASE\n\nВсе данные в этом файле искусственные.\nГалерея, скачивание и просмотр используют обычные компоненты Berry.\n'), 'text/plain', 'readme.txt')
  const csv = await file(Buffer.from('scene,duration,status\nsunrise,4,ready\nroad,6,review\nfinal,3,draft\n'), 'text/csv', 'scenes.csv')
  const samples = 16000 * 2, wav = Buffer.alloc(44 + samples * 2)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40)
  for (let n = 0; n < samples; n++) wav.writeInt16LE(Math.round(Math.sin(n / 16000 * Math.PI * 2 * 330) * 1500 * Math.sin(Math.PI * n / samples)), 44 + n * 2)
  const audio = await file(wav, 'audio/wav', 'soft-tone.wav')
  await exchange('Покажи все возможности ленты чата.', [completed('# UI Showcase\n\nОдна лента с искусственными данными. **Пользователь справа, агент слева** — вместе с вложениями, карточками и временем.\n\nМожно прокручивать, раскрывать, переключать, вводить текст и открывать файлы. Сообщение внизу вызовет локальный пример потокового ответа.\n\n> Реальные аккаунты и внешние модели в демонстрации не используются.')])
  await exchange('Начнём с текста и разметки.', [completed('## Разметка сообщения\n\nОбычный текст, **полужирный**, *курсив*, ~~зачёркнутый~~, `inline code` и [ссылка](https://example.com).\n\n- Первый пункт\n- Второй пункт с более длинным описанием, которое переносится при уменьшении ширины окна.\n\n| Формат | Пример |\n|---|---|\n| Текст | Сообщение |\n| Медиа | Превью и галерея |\n| UI | Локальные элементы управления |\n\n```typescript\nconst permissions = agent.permissions;\nconst layout = {user: "right", assistant: "left"};\n```\n\n```mermaid\nflowchart LR\n  A[Сообщение] --> B[Лента]\n  B --> C[Текст]\n  B --> D[Вложения]\n  B --> E[Карточки]\n```')])
  await exchange({parts: [{text: 'Одно пользовательское изображение.'}, first]}, [completed('Одно изображение от агента.\n```attachments\n' + JSON.stringify({parts: [second]}) + '\n```')])
  await exchange({parts: [{text: 'Несколько вложений пользователя: видео, изображения и файл.'}, video, first, third, document]}, [completed('Смешанная галерея агента: видео, изображения, аудио и документы.\n```attachments\n' + JSON.stringify({parts: [video, first, second, third, audio, document, csv]}) + '\n```')])
  await exchange('Видео отдельно — обязательно с превью.', [completed('```attachments\n' + JSON.stringify({parts: [video]}) + '\n```')])
  for (const card of showcaseCards(id)) await exchange(card.title, [completed(inlineCard(card))])
  await exchange('Покажи одиночный выбор.', [tool('machine.user.request', {question: 'Какой вариант ролика выбрать?', options: [{id: 'calm', label: 'Спокойный'}, {id: 'dynamic', label: 'Динамичный'}], multiple: false, allowText: true}), completed('Выбор выше можно отправить или дополнить своим ответом.')])
  await exchange('И множественный выбор.', [tool('machine.user.request', {question: 'Что включить в демонстрационный набор?', options: [{id: 'video', label: 'Видео'}, {id: 'images', label: 'Изображения'}, {id: 'audio', label: 'Аудио'}], multiple: true, allowText: true}), completed('Это независимый пример множественного выбора.')])
  await exchange('Покажи системную форму.', [tool('machine.user.request', {kind: 'form', title: 'Параметры демонстрационного проекта', message: 'Форма с проверкой полей и локальным подтверждением.', fields: [
    {id: 'name', label: 'Название', type: 'string', required: true, default: 'Северное сияние'}, {id: 'count', label: 'Количество сцен', type: 'integer', required: true, minimum: 1, maximum: 12, default: 3}, {id: 'music', label: 'Добавить музыку', type: 'boolean', required: false, default: true}]}), completed('Отправка формы добавит ответ в эту демонстрационную ленту.')])
  await exchange('Ссылка на внешнюю страницу.', [tool('machine.user.request', {kind: 'link', title: 'Пример внешней ссылки', message: 'Открывается нейтральная страница example.com.', url: 'https://example.com'}), completed('Ссылка не подключает аккаунт и не меняет права.')])
  await exchange('Отчёт о выполненной работе.', [tool('demo_check', {}), completed('Демонстрационная проверка завершена. Раскройте Activity для подробностей и изменения файла.')])
  await exchange('Ещё два поддерживаемых формата интерфейса.', [tool('machine.ui.publish', {format: 'html', title: 'HTML interface', fallback: 'Миниатюрный HTML-интерфейс', actions: [],
    document: '<!doctype html><html><head><style>body{display:flow-root;margin:0;padding:24px;font:15px system-ui;color:var(--berry-foreground,#ddd);background:var(--berry-card,#25252b)}.pill{display:inline-block;padding:6px 10px;border:1px solid #777;border-radius:16px}h2{font-size:22px}</style></head><body><span class="pill">HTML</span><h2>Авторский интерфейс</h2><p>Этот блок использует поддерживаемый HTML-формат в той же ленте.</p><details><summary>Раскрыть пример</summary><p>Высота карточки меняется локально.</p></details><script src="api/client.js"></script></body></html>'}), completed('HTML-карточка выше. Следом — A2UI.')])
  await exchange('Покажи A2UI.', [tool('machine.ui.publish', {format: 'a2ui', title: 'A2UI interface', fallback: 'Декларативный интерфейс A2UI', actions: [], document: [
    {version: 'v0.9.1', createSurface: {surfaceId: 'demo', catalogId}},
    {version: 'v0.9.1', updateComponents: {surfaceId: 'demo', components: [{id: 'root', component: 'Column', children: ['title', 'text']}, {id: 'title', component: 'Text', text: 'A2UI · декларативная карточка', variant: 'h2'}, {id: 'text', component: 'Text', text: 'Тот же владелец публикаций, действий и истории.'}]}},
  ]}), completed('Все 38 компонентов каталога показаны выше, а также Markdown, диаграмма, галереи, видео, аудио, файлы, вопросы, форма, внешний переход, отчёт Activity, HTML и A2UI.\n\nНапишите любое сообщение, чтобы посмотреть потоковый ответ. Демонстрационное окно можно оставить открытым.')])
  let after = 0, inline = 0
  for (;;) {
    const page = await machine.read(id, after, 128)
    for (const record of page.records) if (record.direction === 'output' && isObject(record.content)
      && record.content.type === 'response.completed' && JSON.stringify(record.content).includes('```spec')) {
      const result = await ui.resource.send!({operation: 'response', format: 'json-render', executionId: id, recordId: record.id}, AbortSignal.timeout(10000))
      if (!isObject(result) || !isObject(result.source)) throw new Error('Showcase card was not admitted: ' + JSON.stringify(result))
      inline++
    }
    if (!page.more) break
    after = page.cursor
  }
  if (inline !== 10) throw new Error(`Expected ten admitted showcase cards; found ${inline}`)
  for (const execution of machine.executions) for (const call of execution.calls)
    if (call.outcome && call.outcome.status !== 'completed') throw new Error('Showcase call failed: ' + JSON.stringify(call.outcome))
  seeded = true
  return {machine, ui, agents, host, id, url, root, requests: () => requests, components: 38, close: async () => {await host.close()}}
}
