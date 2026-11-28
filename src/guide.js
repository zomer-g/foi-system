// The FOI guide (מדריך חופש המידע) MCP on z-g.co.il, called server to server with a shared secret instead of OAuth.
// FOI_GUIDE_TOKEN is an xhostd secret; Z-G holds the same value in FOI_GUIDE_SHARED_TOKENS. Only three read tools.

const URL_ = process.env.FOI_GUIDE_URL || 'https://www.z-g.co.il/api/mcp/foi-guide';
const TOOLS = new Set(['foi_list_sections', 'foi_examples_by_section', 'foi_guide_search']);

export const configured = () => !!process.env.FOI_GUIDE_TOKEN;

let seq = 0;
export async function call(name, args = {}, { fetchImpl = fetch, token = process.env.FOI_GUIDE_TOKEN } = {}) {
  if (!TOOLS.has(name)) throw new Error(`unknown guide tool: ${name}`);
  if (!token) throw new Error('FOI_GUIDE_TOKEN is not set');
  const res = await fetchImpl(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 401) throw new Error('המדריך דחה את הטוקן המשותף (401)');
  if (!res.ok) throw new Error(`המדריך החזיר ${res.status}`);
  const out = await res.json();
  if (out.error) throw new Error(`המדריך: ${out.error.message}`);
  const r = out.result || {};
  if (r.isError) throw new Error(`המדריך: ${r.content?.[0]?.text || 'שגיאה'}`);
  // the tools return the same data as text and as structuredContent; the JSON is what we use
  return r.structuredContent ?? JSON.parse(r.content?.[1]?.text || '{}');
}

export const listSections = (o) => call('foi_list_sections', {}, o).then((r) => r.sections || []);
export const examplesBySection = (section, o) => call('foi_examples_by_section', { law_section: section }, o);
export const search = (query, topK = 8, o) => call('foi_guide_search', { query, top_k: topK }, o);
