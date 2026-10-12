// Read-only host presentation context, also used by opaque previews without an
// action bridge. These tokens cannot grant authority or change authored state.
export const uiContext = `(() => {
  addEventListener('message', event => {
    if (event.source !== parent || event.data?.protocol !== 'berry.ui.context/1') return;
    const value = event.data.appearance, root = document.documentElement;
    if (!value || !['light', 'dark'].includes(value.scheme) || typeof value.inline !== 'boolean') return;
    root.style.colorScheme = value.scheme;
    root.classList.toggle('dark', value.scheme === 'dark');
    root.dataset.inline = String(value.inline);
    for (const key of ['background','foreground','card','primary','primary-foreground','muted','muted-foreground','border','destructive','scrollbar-thumb','scrollbar-track']) {
      const color = value.colors?.[key];
      if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) root.style.setProperty('--berry-' + key, color);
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
    conversationSettings: () => send({operation: 'conversation_settings'}),
    openConversationAccess: () => send({operation: 'open_conversation_access'}),
    configureConversation: (version, permissions) => send({operation: 'configure_conversation', version, permissions}),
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
