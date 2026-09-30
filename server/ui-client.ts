// Optional HTML presentation SDK. Transport requests only the enclosing view's
// bounded bridge; there is no owner credential or ambient conversation here.
export const uiClient = `(() => {
  const observeSize = () => {
    let scheduled = false, previous = 0;
    const report = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const body = document.body, style = getComputedStyle(body);
        const height = Math.ceil(body.getBoundingClientRect().height + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0'));
        if (height !== previous) {previous = height; parent.postMessage({protocol:'berry.ui.resize/1',height}, '*');}
      });
    };
    new ResizeObserver(report).observe(document.body);
    report();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', observeSize, {once:true}); else observeSize();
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
    readDraft: name => send({operation: 'read_draft', name}),
    writeDraft: (name, version, value) => send({operation: 'write_draft', name, version, value}),
    interactions: (after = '') => send({operation: 'interactions', after}),
    inspectInteraction: interactionId => send({operation: 'inspect_interaction', interactionId}),
    pending: () => send({operation: 'pending'}),
    submit: (action, input, requestId = crypto.randomUUID()) => send({operation: 'submit', action, input, requestId}),
    retry: requestId => send({operation: 'retry', requestId}),
    inspect: requestId => send({operation: 'inspect', requestId}),
    acknowledge: requestId => send({operation: 'acknowledge', requestId})
  });
})();`
