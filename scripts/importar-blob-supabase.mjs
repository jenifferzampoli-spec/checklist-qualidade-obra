// Importa as visitas do app para o banco Supabase "MonitoriasQualidade".
//
// Fontes (pode combinar):
//   - Vercel Blob (app/v/<vid>/*.json, app/x/<vid>.json) — precisa de BLOB_READ_WRITE_TOKEN
//     e o Blob Store ativo (store suspenso responde 403 "Your store is blocked").
//   - --backup arquivo.json  — cópia de segurança gerada pelo próprio app
//     (menu "Salvar cópia de segurança"); pode repetir a opção para vários aparelhos.
//
// Destino:
//   - padrão: upsert via REST (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)
//   - --sql saida.sql: só gera o SQL (upsert idempotente) para rodar no SQL Editor
//   - --dry-run: só grava data/import.json
//
// Exemplos:
//   vercel env pull .env.local
//   node --env-file=.env.local scripts/importar-blob-supabase.mjs --sql data/import.sql
//   node scripts/importar-blob-supabase.mjs --no-blob --backup backup-monitoramento-prc-2026-12-08.json --sql data/import.sql
//
// Nunca apaga nem altera nada no Blob. No Supabase usa public.sincronizar (idempotente: pode rodar mais de uma vez).
import { mkdir, writeFile, readFile } from 'node:fs/promises';

const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null };
const DRY = argv.includes('--dry-run');
const SQL = opt('--sql');
const USE_BLOB = !argv.includes('--no-blob');
const BACKUPS = argv.flatMap((a, i) => (a === '--backup' ? [argv[i + 1]] : []));
const ROOT = 'app/';
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (USE_BLOB && !process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Defina BLOB_READ_WRITE_TOKEN (ou use --no-blob)');
if (!DRY && !SQL && (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY)) throw new Error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (ou use --sql / --dry-run)');

async function listAll(prefix) {
  const out = []; let cursor;
  do {
    const u = new URL('https://vercel.com/api/blob/');
    u.searchParams.set('prefix', prefix); u.searchParams.set('limit', '1000'); if (cursor) u.searchParams.set('cursor', cursor);
    const r = await fetch(u, { headers: { authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`, 'x-api-version': '11' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`listagem do Blob: ${r.status} ${await r.text()}`);
    const j = await r.json(); out.push(...j.blobs); cursor = j.hasMore ? j.cursor : undefined;
  } while (cursor);
  return out;
}

const dead = new Set();
const states = [];
if (USE_BLOB) {
  const blobs = await listAll(ROOT);
  console.log(`${blobs.length} arquivos no Blob`);
  blobs.filter(b => b.pathname.startsWith(ROOT + 'x/')).forEach(b => dead.add(b.pathname.slice(ROOT.length + 2, -5)));
  let fail = 0;
  for (const b of blobs.filter(b => b.pathname.startsWith(ROOT + 'v/'))) {
    const r = await fetch(b.url, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) { fail++; console.warn('falha ao ler', b.pathname, r.status, (await r.text()).slice(0, 60)); continue }
    states.push(await r.json());
  }
  if (fail) throw new Error(`${fail} arquivo(s) do Blob não puderam ser lidos — nada foi importado.`);
}
// cópia de segurança do app = estado do localStorage: { visit, recs, hist:[{id,visit,recs,closed}], cad:{obras,resps}, sy:{gone} }
for (const f of BACKUPS) {
  const o = JSON.parse(await readFile(f, 'utf8'));
  if (!o || !Array.isArray(o.recs)) throw new Error(`${f}: não parece uma cópia de segurança do app`);
  const st = (v, recs, closed) => ({ vid: v.vid, visit: v, del: v.del || [], recs: recs || [], closed: closed || null, mt: v.mt || 0 });
  if (o.visit && o.visit.vid && (o.recs.length || o.visit.obra)) states.push(st(o.visit, o.recs, null));
  for (const h of o.hist || []) { const v = { ...(h.visit || {}) }; v.vid = v.vid || h.id; if (v.vid) states.push(st(v, h.recs, h.closed)) }
  if (o.cad) states.push({ vid: 'cadastro', kind: 'cad', obras: o.cad.obras || [], resps: o.cad.resps || [] });
  ((o.sy && o.sy.gone) || []).forEach(v => dead.add(v));
  console.log(`${f}: ${1 + (o.hist || []).length} visita(s) lida(s)`);
}

// Envia tudo pela função public.sincronizar(payload) — a mesma que o app usa —,
// que mescla com o que já está no banco e preenche visitas.estado/rev e as tabelas normalizadas.
const visitStates = states.filter(s => s.kind !== 'cad' && s.vid && s.vid !== 'cadastro');
const cadStates = states.filter(s => s.kind === 'cad');
const payloads = [];
if (dead.size) payloads.push({ gone: [...dead], push: [], have: [] });
for (let i = 0; i < visitStates.length; i += 10) payloads.push({ push: visitStates.slice(i, i + 10).map(state => ({ state })), gone: [], have: [] });
if (cadStates.length) payloads.push({ push: cadStates.map(state => ({ state })), gone: [], have: [] });
console.log(`${visitStates.length} versões de visitas, ${cadStates.length} cadastro(s), ${dead.size} visitas excluídas`);

if (DRY) {
  await mkdir('data', { recursive: true });
  await writeFile('data/import.json', JSON.stringify(payloads, null, 1));
  console.log('Gravado data/import.json (nada enviado ao Supabase).');
  process.exit(0);
}
if (SQL) {
  const lit = j => `'${JSON.stringify(j).replace(/'/g, "''")}'::jsonb`;
  const out = payloads.map(p => `select public.sincronizar(${lit(p)}) is not null as ok;`).join('\n') + '\n';
  await writeFile(SQL, out);
  console.log(`SQL gravado em ${SQL} (${out.length} bytes).`);
  process.exit(0);
}
for (const payload of payloads) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/sincronizar`, {
    method: 'POST',
    headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload }),
  });
  if (!r.ok) throw new Error(`sincronizar: ${r.status} ${await r.text()}`);
}
console.log('Importação concluída.');
