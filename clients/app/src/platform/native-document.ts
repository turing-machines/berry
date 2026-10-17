import {scriptValue} from '../../../../utils/html.ts'

// The trusted outer document owns the native bridge. The application is always
// a separate-origin sandboxed iframe, with no native or machine credentials.

export function nativeDocument(url: string, nonce: string): string {
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Invalid interface URL')
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><style>html,body{margin:0;height:100%;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style></head><body><script>
(() => {
  const url=${scriptValue(url)}, origin=${scriptValue(parsed.origin)}, nonce=${scriptValue(nonce)};
  const frame=document.createElement('iframe'), pending=new Map();let next=0, appearance, inert=false, opened=[];
  frame.sandbox='allow-scripts allow-same-origin allow-forms allow-downloads';frame.referrerPolicy='no-referrer';frame.src=url;
  const send=value=>window.ReactNativeWebView.postMessage(JSON.stringify({...value,nonce}));
  const present=()=>{if(appearance)frame.contentWindow.postMessage({protocol:'berry.ui.context/1',appearance,inert,opened},origin)};
  frame.onload=present;
  window.addEventListener('message',event=>{
    if(event.source!==frame.contentWindow||event.origin!==origin)return;
    if(event.data?.protocol==='berry.ui.resize/1'&&Number.isFinite(event.data.height)){send({type:'resize',height:event.data.height});return}
    if(event.data?.protocol!=='berry.ui/1'||event.ports.length!==1)return;
    const port=event.ports[0];
    if(pending.size>=32){port.postMessage({error:'UI bridge is busy; delivery is unconfirmed'});port.close();return}
    const id=++next,timer=setTimeout(()=>{pending.delete(id);port.postMessage({error:'UI delivery is unconfirmed'});port.close()},30000);
    pending.set(id,{port,timer});send({type:'command',id,command:event.data.command});
  });
  window.addEventListener('berry-native',event=>{
    const data=event.detail;if(data?.nonce!==nonce)return;
    if(data.type==='appearance'){appearance=data.appearance;inert=data.inert===true;opened=Array.isArray(data.opened)?data.opened:[];frame.inert=inert;present();return}
    const item=pending.get(data.id);if(!item)return;
    pending.delete(data.id);clearTimeout(item.timer);item.port.postMessage(data.response);item.port.close();
  });
  document.body.appendChild(frame);
})();</script></body></html>`
}
