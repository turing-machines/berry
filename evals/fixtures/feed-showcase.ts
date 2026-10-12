import assert from 'node:assert/strict'
import {descriptor, readDocument} from '../../adapters/json-render/catalog.ts'
import type {Json} from '../../machine/memory/value.ts'

type Element = {type: string; props: Record<string, Json>; children?: string[]; on?: Record<string, Json>; visible?: Json}
type Spec = {root: string; state: Record<string, Json>; elements: Record<string, Element>}
export type ShowcaseCard = {title: string; spec: Spec}
const bind = (name: string) => ({$bindState: '/' + name})
const choose = (statePath: string, value: Json) => ({press: {action: 'setState', params: {statePath, value}}})
export const postcard = (title: string, from: string, to: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="960" height="540" rx="28" fill="url(#g)"/><circle cx="745" cy="175" r="106" fill="white" fill-opacity=".17"/><path d="M0 410L220 210 450 435 670 300 960 510V540H0Z" fill="white" fill-opacity=".12"/><text x="64" y="105" font-family="sans-serif" font-size="20" fill="white" letter-spacing="5">BERRY · UI SHOWCASE</text><text x="64" y="420" font-family="sans-serif" font-size="58" font-weight="bold" fill="white">${title}</text><text x="64" y="465" font-family="sans-serif" font-size="23" fill="white" opacity=".8">Synthetic preview · 960 × 540</text></svg>`)
export const cover = 'data:image/svg+xml;base64,' + postcard('Northern light', '#274559', '#765063').toString('base64')

export function showcaseCards(instanceId: string): ShowcaseCard[] {
  const cards: ShowcaseCard[] = []
  const card = (title: string, elements: Record<string, Element>, state: Record<string, Json> = {}, children = Object.keys(elements)) => {
    cards.push({title, spec: {root: 'root', state, elements: {root: {type: 'Card', props: {title}, children}, ...elements}}})
  }
  card('01 · Типографика и компоновка', {
    heading: {type: 'Heading', props: {text: 'Один каталог — разные представления', level: 'h2'}},
    description: {type: 'Text', props: {text: 'Card · Heading · Text · Stack · Grid · Separator', variant: 'muted'}},
    separator: {type: 'Separator', props: {}},
    grid: {type: 'Grid', props: {columns: 2, gap: 'md'}, children: ['left', 'right']},
    left: {type: 'Stack', props: {direction: 'vertical', gap: 'sm'}, children: ['leftTitle', 'leftBody']},
    leftTitle: {type: 'Heading', props: {text: 'Замысел', level: 'h3'}},
    leftBody: {type: 'Text', props: {text: 'Небольшой визуальный рассказ из нескольких сцен.'}},
    right: {type: 'Stack', props: {direction: 'vertical', gap: 'sm'}, children: ['rightTitle', 'rightBody']},
    rightTitle: {type: 'Heading', props: {text: 'Результат', level: 'h3'}},
    rightBody: {type: 'Text', props: {text: 'Превью, файлы и понятные элементы управления.'}},
  }, {}, ['heading', 'description', 'separator', 'grid'])
  card('02 · Изображение, профиль, метки', {
    image: {type: 'Image', props: {src: cover, alt: 'Синтетический северный пейзаж'}},
    avatar: {type: 'Avatar', props: {name: 'Мария Демонстрационная', size: 'lg'}},
    badges: {type: 'Stack', props: {direction: 'horizontal', gap: 'sm'}, children: ['default', 'secondary', 'outline', 'destructive']},
    default: {type: 'Badge', props: {text: 'Готово', variant: 'default'}},
    secondary: {type: 'Badge', props: {text: 'Черновик', variant: 'secondary'}},
    outline: {type: 'Badge', props: {text: 'На проверке', variant: 'outline'}},
    destructive: {type: 'Badge', props: {text: 'Пример ошибки', variant: 'destructive'}},
  }, {}, ['image', 'avatar', 'badges'])
  card('03 · Уведомления и загрузка', {
    info: {type: 'Alert', props: {title: 'Информация', message: 'Все данные в этой ленте искусственные.', type: 'info'}},
    success: {type: 'Alert', props: {title: 'Успешно', message: 'Карточка готова к просмотру.', type: 'success'}},
    warning: {type: 'Alert', props: {title: 'Предупреждение', message: 'Это пример состояния, а не реальная проблема.', type: 'warning'}},
    error: {type: 'Alert', props: {title: 'Ошибка', message: 'Демонстрация оформления ошибки.', type: 'error'}},
    progress: {type: 'Progress', props: {value: 73, max: 100, label: 'Подготовка клипа · 73%'}},
    skeleton: {type: 'Skeleton', props: {width: '100%', height: '48px', rounded: true}},
    spinner: {type: 'Spinner', props: {size: 'sm', label: 'Пример индикатора загрузки'}},
  })
  card('04 · Вкладки и раскрываемые блоки', {
    tabs: {type: 'Tabs', props: {tabs: [{label: 'Описание', value: 'about'}, {label: 'Детали', value: 'details'}], value: bind('tab')}},
    about: {type: 'Text', props: {text: 'Переключите вкладку — состояние меняется локально.'}, visible: {$state: '/tab', eq: 'about'}},
    details: {type: 'Text', props: {text: 'Вкладки сохраняют введённые в карточке значения.'}, visible: {$state: '/tab', eq: 'details'}},
    accordion: {type: 'Accordion', props: {items: [{title: 'Что здесь можно проверить?', content: 'Раскрытие, перенос текста и изменение высоты строки.'}, {title: 'Что происходит с историей?', content: 'Предыдущие сообщения остаются на месте.'}], type: 'single'}},
    collapsible: {type: 'Collapsible', props: {title: 'Дополнительная информация', defaultOpen: false}, children: ['extra']},
    extra: {type: 'Text', props: {text: 'Этот блок расположен внутри Collapsible.'}},
  }, {tab: 'about'}, ['tabs', 'about', 'details', 'accordion', 'collapsible'])
  card('05 · Таблица и карусель', {
    table: {type: 'Table', props: {columns: ['Сцена', 'Длина', 'Статус'], rows: [['Рассвет', '4 с', 'Готово'], ['Дорога', '6 с', 'Проверка'], ['Финал', '3 с', 'Черновик']], caption: 'Искусственный монтажный план'}},
    carousel: {type: 'Carousel', props: {items: [{title: '01 — Рассвет', description: 'Холодный свет и спокойное вступление.'}, {title: '02 — Дорога', description: 'Движение камеры и ритм.'}, {title: '03 — Финал', description: 'Тёплый цвет и завершающий кадр.'}]}},
  })
  card('06 · Поля формы', {
    name: {type: 'Input', props: {label: 'Название проекта', name: 'project', value: bind('name'), placeholder: 'Например, Северное сияние'}},
    notes: {type: 'Textarea', props: {label: 'Описание', name: 'description', value: bind('notes'), rows: 3}},
    format: {type: 'Select', props: {label: 'Формат', name: 'format', options: ['16:9', '9:16', '1:1'], value: bind('format')}},
    checkbox: {type: 'Checkbox', props: {label: 'Добавить субтитры', name: 'captions', checked: bind('captions')}},
    radio: {type: 'Radio', props: {label: 'Темп', name: 'pace', options: ['Спокойный', 'Динамичный'], value: bind('pace')}},
    switch: {type: 'Switch', props: {label: 'Фоновая музыка', name: 'music', checked: bind('music')}},
    slider: {type: 'Slider', props: {label: 'Насыщенность', min: 0, max: 100, step: 1, value: bind('intensity')}},
  }, {name: 'Северное сияние', notes: 'Это демонстрация локального состояния формы.', format: '16:9', captions: true, pace: 'Спокойный', music: false, intensity: 65})
  card('07 · Кнопки, переключатели, навигация', {
    buttons: {type: 'Stack', props: {direction: 'horizontal', gap: 'sm'}, children: ['primary', 'secondary', 'outline', 'disabled']},
    primary: {type: 'Button', props: {label: 'Выбрать'}, on: choose('/feedback', 'Основная кнопка нажата')},
    secondary: {type: 'Button', props: {label: 'Вторичная', variant: 'secondary'}, on: choose('/feedback', 'Вторичная кнопка нажата')},
    outline: {type: 'Button', props: {label: 'Опасное действие', variant: 'danger'}, on: choose('/feedback', 'Контурная кнопка нажата')},
    disabled: {type: 'Button', props: {label: 'Недоступна', disabled: true}},
    feedback: {type: 'Text', props: {text: {$state: '/feedback'}}},
    dropdown: {type: 'DropdownMenu', props: {label: 'Действия', items: [{label: 'Посмотреть', value: 'view'}, {label: 'Скопировать', value: 'copy'}], value: bind('menu')}},
    toggle: {type: 'Toggle', props: {label: 'Выделение', pressed: bind('pressed')}},
    toggleGroup: {type: 'ToggleGroup', props: {items: [{label: 'A', value: 'a'}, {label: 'B', value: 'b'}, {label: 'C', value: 'c'}], type: 'single', value: bind('toggle')}},
    buttonGroup: {type: 'ButtonGroup', props: {buttons: [{label: 'День', value: 'day'}, {label: 'Неделя', value: 'week'}, {label: 'Месяц', value: 'month'}], selected: bind('period')}},
    pagination: {type: 'Pagination', props: {totalPages: 7, page: bind('page')}},
    link: {type: 'Link', props: {label: 'Пример ссылки · example.com', href: 'https://example.com'}},
  }, {feedback: 'Нажмите любую активную кнопку.', menu: 'view', pressed: false, toggle: 'a', period: 'week', page: 2},
  ['buttons', 'feedback', 'dropdown', 'toggle', 'toggleGroup', 'buttonGroup', 'pagination', 'link'])
  card('08 · Подсказки и всплывающие окна', {
    tooltip: {type: 'Tooltip', props: {text: 'Наведите указатель', content: 'Короткая подсказка компонента Tooltip.'}},
    popover: {type: 'Popover', props: {trigger: 'Открыть подсказку', content: 'Popover с небольшим пояснением.'}},
    dialogButton: {type: 'Button', props: {label: 'Открыть Dialog'}, on: choose('/dialog', true)},
    dialog: {type: 'Dialog', props: {title: 'Пример диалога', description: 'Окно внутри опубликованного интерфейса.', openPath: '/dialog'}, children: ['dialogText']},
    dialogText: {type: 'Text', props: {text: 'Закройте диалог крестиком или клавишей Escape.'}},
    drawerButton: {type: 'Button', props: {label: 'Открыть Drawer', variant: 'secondary'}, on: choose('/drawer', true)},
    drawer: {type: 'Drawer', props: {title: 'Пример панели', description: 'Дополнительное содержимое.', openPath: '/drawer'}, children: ['drawerText']},
    drawerText: {type: 'Text', props: {text: 'Это Drawer того же каталога.'}},
  }, {dialog: false, drawer: false}, ['tooltip', 'popover', 'dialogButton', 'dialog', 'drawerButton', 'drawer'])
  card('09 · Права агента', {access: {type: 'AgentPermissions', props: {reason: 'Демонстрационные инструменты агента: локальная заметка и искусственная проверка результата.', suggestedTools: ['machine.state.write', 'demo_check']}}})
  card('10 · Ссылка на работу агента', {reference: {type: 'ReferenceChip', props: {title: 'UI Showcase', detail: 'Открыть этот же демонстрационный экземпляр. Новая работа не запускается.', reference: {kind: 'instance', id: instanceId}}}})
  const seen = new Set(cards.flatMap(card => Object.values(card.spec.elements).map(element => element.type)))
  assert.deepEqual([...seen].sort(), Object.keys(descriptor.components).sort(), 'The showcase must cover the complete installed catalog')
  for (const card of cards) readDocument(Buffer.from(JSON.stringify({catalogId: descriptor.id, catalogVersion: descriptor.version, spec: card.spec})))
  return cards
}

export const inlineCard = ({spec}: ShowcaseCard) => '```spec\n' + Object.entries(spec).map(([key, value]) => JSON.stringify({op: 'add', path: '/' + key, value})).join('\n') + '\n```'
