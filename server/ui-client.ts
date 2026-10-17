import {scrollbars} from '../utils/html.ts'

// Read-only host presentation context, also used by opaque previews without an
// action bridge. These tokens cannot grant authority or change authored state.
export const uiContext = `(() => {
  const bars = document.createElement('style');
  bars.textContent = ${JSON.stringify(scrollbars)};
  (document.head ?? document.documentElement).prepend(bars);
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.protocol !== 'berry.ui.context/1') return;
    const value = event.data.appearance, root = document.documentElement, opened = event.data.opened;
    // Work the host shows beside the conversation, by the references that
    // opened it, so a card can say its work is open. Presentation only.
    if (Array.isArray(opened) && opened.length <= 32 && opened.every(item => item && (item.kind === 'instance' || item.kind === 'execution')
      && typeof item.id === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(item.id)))
      root.dataset.opened = JSON.stringify(opened.map(item => ({kind: item.kind, id: item.id})));
    if (!value || !['light', 'dark'].includes(value.scheme) || typeof value.inline !== 'boolean') return;
    root.style.colorScheme = value.scheme;
    root.classList.toggle('dark', value.scheme === 'dark');
    root.dataset.inline = String(value.inline);
    for (const key of ['background','foreground','card','primary','primary-foreground','muted','muted-foreground','border','destructive','scrollbar-thumb','scrollbar-track','scrollbar-hover']) {
      const color = value.colors?.[key];
      if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) root.style.setProperty('--berry-' + key, color);
    }
    // The host style's corners, typeface and weights; values are checked, never trusted as CSS.
    if (typeof value.radius === 'number' && value.radius >= 0 && value.radius <= 4) {
      root.style.setProperty('--berry-radius', String(value.radius));
      root.style.setProperty('--berry-scrollbar-radius', Math.round(8 * value.radius) + 'px');
    }
    const sans = value.font?.sans;
    if (typeof sans === 'string' && sans.length <= 300 && /^[A-Za-z0-9 _",.-]+$/.test(sans)) root.style.setProperty('--berry-font-sans', sans);
    for (const weight of ['normal', 'medium', 'semibold', 'bold']) {
      const number = value.font?.weight?.[weight];
      if (/^[1-9]00$/.test(String(number))) root.style.setProperty('--berry-font-weight-' + weight, String(number));
    }
  });
  const observeSize = () => {
    let scheduled = false, previous = 0;
    const report = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const body = document.body, style = getComputedStyle(body);
        // Intrinsic body box: scrollHeight includes the old viewport and prevents
        // shrinking. Round outward so fractional pixels do not need a scrollbar.
        const height = Math.ceil(body.getBoundingClientRect().height + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0'));
        if (height !== previous) {previous = height; parent.postMessage({protocol:'berry.ui.resize/1',height}, '*');}
      });
    };
    new ResizeObserver(report).observe(document.body);
    report();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observeSize, {once:true}); else observeSize();
})();`

// Optional HTML presentation SDK. Transport requests only the enclosing view's
// bounded bridge; there is no owner credential or ambient conversation here.
export const uiClient = uiContext + `;(() => {
  const send = command => new Promise((resolve, reject) => {
    if (parent === window) { reject(Error('Open this interface inside Berry')); return; }
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); reject(Error('Delivery unconfirmed; inspect pending actions in Berry')); }, 35000);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close();
      if (event.data.error) reject(Error(event.data.error)); else resolve(event.data.result);
    };
    parent.postMessage({protocol: 'berry.ui/1', command}, '*', [channel.port2]);
  });
  window.berryUI = Object.freeze({
    events: (options = {}) => send({...options, operation: 'ag_ui'}),
    openReference: reference => send({operation: 'open_reference', reference}),
    describeReference: reference => send({operation: 'describe_reference', reference}),
    fileURL: (interactionId, root) => {
      if (!/^ui:[a-f0-9]{64}$/.test(interactionId) || !/^sha256:[a-f0-9]{64}$/.test(root)) throw Error('Invalid UI output file');
      return new URL('files/' + encodeURIComponent(interactionId) + '/' + encodeURIComponent(root), location.href).href;
    },
    readDraft: name => send({operation: 'read_draft', name}),
    writeDraft: (name, version, value) => send({operation: 'write_draft', name, version, value}),
    saveDraft: (name, value) => send({operation: 'save_draft', name, value}),
    interactions: (after = '') => send({operation: 'interactions', after}),
    inspectInteraction: interactionId => send({operation: 'inspect_interaction', interactionId}),
    pending: () => send({operation: 'pending'}),
    submit: (action, input, requestId = crypto.randomUUID()) => send({operation: 'submit', action, input, requestId}),
    retry: requestId => send({operation: 'retry', requestId}),
    inspect: requestId => send({operation: 'inspect', requestId}),
    acknowledge: requestId => send({operation: 'acknowledge', requestId})
  });
})();`
