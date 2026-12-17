#!/usr/bin/env node
// Schema-correct MCP verification for hindsight-memory-slice (dev-principal mode).
// Usage:
//   $env:RAY_MEMORY_TENANT_ID='sandbox-tenant'; $env:RAY_MEMORY_BANK_ID='ray-dashboard-test'; $env:RAY_MEMORY_PROJECT_ID='project-1'
//   $env:RAY_MEMORY_SCOPES='memory:read memory:write events:write'; $env:RAY_MEMORY_AGENT_ID='opencode'
//   node .opencode/verify-hindsight-mcp.mjs

const base = process.env.RAY_MEMORY_MCP_URL || 'http://127.0.0.1:3018/api/mcp';
const tenantId = process.env.RAY_MEMORY_TENANT_ID;
const bankId = process.env.RAY_MEMORY_BANK_ID;
const projectId = process.env.RAY_MEMORY_PROJECT_ID;
const agentId = process.env.RAY_MEMORY_AGENT_ID || 'opencode';
const scopes = process.env.RAY_MEMORY_SCOPES || 'memory:read memory:write events:write';

for (const [k,v] of Object.entries({tenantId, bankId, projectId})) {
  if (!v) { console.error(`Missing ${k}`); process.exit(2); }
}

const headers = {
  'content-type': 'application/json',
  'x-dev-subject': agentId,
  'x-dev-tenant-id': tenantId,
  'x-dev-scopes': scopes,
  'x-dev-allowed-project-ids': projectId,
};

async function post(body, sid) {
  const h = { ...headers };
  if (sid) h['mcp-session-id'] = sid;
  const r = await fetch(base, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, sid: r.headers.get('mcp-session-id'), json };
}

(async () => {
  const init = await post({ jsonrpc:'2.0', id:1, method:'initialize', params:{ provider:'opencode', agentId, tenantId, bankId, projectId, conversationId:`verify-${Date.now()}` } });
  console.log('initialize', init.status, init.sid ? 'session='+init.sid : init.json);
  if (!init.sid) process.exit(1);
  const sid = init.sid;

  const list = await post({ jsonrpc:'2.0', id:2, method:'tools/list', params:{} }, sid);
  console.log('tools/list', list.status, (list.json?.result?.tools||[]).map(t=>t.name));

  const calls = [
    ['memory_get_capture_status', { correlationId: `corr-cap-${Date.now()}` }],
    ['memory_get_project_state', { correlationId: `corr-state-${Date.now()}` }],
    ['memory_recall', { query: 'project setup', correlationId: `corr-recall-${Date.now()}` }],
    ['memory_trace', { query: 'project setup', correlationId: `corr-trace-${Date.now()}` }],
  ];
  let id = 3;
  for (const [name, args] of calls) {
    const res = await post({ jsonrpc:'2.0', id:id++, method:'tools/call', params:{ name, arguments: args } }, sid);
    console.log(name, res.status, JSON.stringify(res.json).slice(0, 300));
  }
})().catch(e => { console.error(e); process.exit(1); });
