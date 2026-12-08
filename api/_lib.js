// Utilitários compartilhados pelas funções da API.
export const ID = /^[A-Za-z0-9_-]{4,60}$/;

export async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; for await (const c of req) chunks.push(c);
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}

// ---------- Supabase (projeto MonitoriasQualidade) ----------
// SUPABASE_URL e uma chave: a secreta (SUPABASE_SECRET_KEY / SUPABASE_SERVICE_ROLE_KEY) se houver,
// senão a publicável (SUPABASE_PUBLISHABLE_KEY / SUPABASE_ANON_KEY). As tabelas não são acessíveis
// diretamente pela chave publicável: o app só usa as funções sincronizar() e o bucket "fotos".
export const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SB_KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY || '';
export const BUCKET = 'fotos';

function sbHeaders(extra) {
  if (!SB_URL || !SB_KEY) throw new Error('Supabase não configurado (SUPABASE_URL / chave)');
  const h = { apikey: SB_KEY, ...extra };
  if (SB_KEY.startsWith('eyJ')) h.Authorization = 'Bearer ' + SB_KEY; // chaves antigas (JWT)
  return h;
}

export async function rpc(fn, args) {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: sbHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(args || {}),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`rpc ${fn} ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}

export async function upload(path, buf, contentType) {
  const r = await fetch(`${SB_URL}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: sbHeaders({ 'Content-Type': contentType, 'Cache-Control': 'max-age=31536000', 'x-upsert': 'false' }),
    body: buf,
  });
  if (!r.ok) throw new Error(`upload ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return `${SB_URL}/storage/v1/object/public/${BUCKET}/${path}`;
}
