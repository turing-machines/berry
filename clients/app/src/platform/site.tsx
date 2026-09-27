export function SiteView({url, name}: {url: string; name: string}) {
  // This iframe receives a scoped site URL, never the privileged API token.
  return <iframe title={name} src={url} referrerPolicy="no-referrer"
    sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
    style={{border: 0, flex: 1, width: '100%', height: '100%', background: 'white'}} />
}
