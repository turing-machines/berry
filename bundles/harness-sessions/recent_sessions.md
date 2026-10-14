---
name: recent_sessions
description: Read recent native conversation metadata from granted ACP sources, including host and WSL harnesses. No agent conversation or model prompt is opened. Each source has its own coverage and cursor; call again with that exact source and cursor to read more. Report unavailable sources and incomplete coverage, and never call an incomplete page the global latest inventory.
language: javascript
catalog: true
input:
  type: object
  properties:
    source: {type: string, description: Exact source component from a previous result; omit to discover installed sources.}
    cwd: {type: string, description: Exact project directory supplied by the user or a prior result. Keep the same filter when following a cursor.}
    cursor: {type: object, properties: {$ref: {type: string}}, required: [$ref], additionalProperties: false}
    sourcesCursor: {type: string, description: Next installed-agent discovery cursor. Omit source and cursor when following it.}
  additionalProperties: false
tools: [machine.catalog.read]
---
export default async function(input, tools, invocation) {
  if (input.cursor && !input.source || input.sourcesCursor && (input.source || input.cursor)) throw new Error('Use the cursor with its original source.');
  const path = '$.machine.agents';
  const discovery = await tools['machine.catalog.read']({query: {path, limit: 8, ...(input.sourcesCursor ? {cursor: input.sourcesCursor} : {})}});
  const catalog = discovery.values[path];
  const rows = catalog.items.filter(agent => agent.conversation && typeof agent.connections?.['acp.session'] === 'string'
    && agent.connections['acp.session'].endsWith('.session'));
  let sources = rows.map(agent => ({source: agent.connections['acp.session'].slice(0, -'.session'.length), agent: agent.id, title: agent.title, location: agent.description}));
  if (input.source) {
    // A source page is independently addressable even when its public agent is
    // beyond this bounded discovery page. The operation itself enforces grants.
    sources = sources.filter(source => source.source === input.source);
    if (!sources.length) sources = [{source: input.source}];
  }
  const results = [];
  for (const source of sources) {
    try {
      const selected = invocation.catalog().find(tool => tool.binding === source.source + '.sessions');
      if (!selected) throw new Error('Native session discovery is not granted or installed.');
      const page = await tools[selected.name]({operation: 'list', ...(input.cwd ? {cwd: input.cwd} : {}), ...(input.cursor ? {cursor: input.cursor} : {})});
      results.push({...source, ...page});
    } catch (error) {results.push({...source, complete: false, unavailable: String(error.message).slice(0, 512)});}
  }
  return {sources: results, sourcesComplete: input.source ? true : catalog.complete,
    ...(!input.source && catalog.next ? {sourcesCursor: catalog.next} : {}),
    scope: 'Native pages observed in granted installed sources. Sort observed timestamps only; absent timestamps and unread pages remain unknown.'};
}
