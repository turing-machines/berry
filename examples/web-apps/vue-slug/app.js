import {createApp, h} from 'vue'
import '../action.js'

createApp({render: () => [h('h1', 'URL slug'), h('form', [
  h('label', ['Title ', h('input', {name: 'text', required: true})]),
  h('button', 'Create slug'), h('output', {'aria-live': 'polite'}),
])]}).mount('#app')
