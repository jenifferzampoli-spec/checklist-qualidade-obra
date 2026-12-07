// Importa as visitas gravadas no Vercel Blob (app/v/<vid>/*.json, app/x/<vid>.json)
// para o banco Supabase "MonitoriasQualidade".
//
// Uso (na raiz do projeto, depois de `npm install`):
//   vercel env pull .env.local          # traz BLOB_READ_WRITE_TOKEN
//   SUPABASE_URL=https://wkryczdpbegdfsaqnhcm.supabase.co \
//   SUPABASE_SERVICE_ROLE_KEY=... \
//   node --env-file=.env.local scripts/importar-blob-supabase.mjs [--dry-run]
//
// O script só LÊ o Blob; não apaga nem altera nada lá. No Supabase faz upsert
// (pode rodar mais de uma vez). Com --dry-run grava data/import.json e não envia nada.
import { list } from '@vercel/blob';
import { mkdir, writeFile } from 'node:fs/promises';

const DRY = process.argv.includes('--dry-run');
const ROOT = 'app/';
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('Defina BLOB_READ_WRITE_TOKEN');
if (!DRY && (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY)) throw new Error('Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY');

async function listAll(prefix) {
  const out = []; let cursor;
  do { const r = await list({ prefix, cursor, limit: 1000 }); out.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined } while (cursor);
  return out;
}
const ts = n => (n ? new Date(n).toISOString() : null);
const dateOnly = s => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null);

// mesma regra de mesclagem do app (index.html: mergeRecs / applyRemote)
function merge(states) {
  const v = { vid: states[0].vid, visit: {}, del: new Set(), recs: new Map(), closed: null, mt: 0 };
  for (const s of states.sort((a, b) => (a.mt || 0) - (b.mt || 0))) {
    (s.del || []).forEach(id => v.del.add(id));
    for (const r of s.recs || []) {
      if (!r || !r.id) continue;
      const o = v.recs.get(r.id), url = x => x.photo && !String(x.photo).startsWith('data:');
      if (!o || (r.ts || 0) > (o.ts || 0) || ((r.ts || 0) === (o.ts || 0) && url(r) && !url(o))) v.recs.set(r.id, r);
    }
    if ((s.mt || 0) >= v.mt) { v.visit = { ...v.visit, ...(s.visit || {}) }; v.mt = s.mt || 0; v.closed = s.closed || null }
  }
  return v;
}

const blobs = await listAll(ROOT);
console.log(`${blobs.length} arquivos no Blob`);
const dead = new Set(blobs.filter(b => b.pathname.startsWith(ROOT + 'x/')).map(b => b.pathname.slice(ROOT.length + 2, -5)));
const files = blobs.filter(b => b.pathname.startsWith(ROOT + 'v/'));
const states = [];
for (const b of files) {
  const r = await fetch(b.url);
  if (!r.ok) { console.warn('falha ao ler', b.pathname, r.status); continue }
  states.push({ ...(await r.json()), _uploadedAt: b.uploadedAt });
}

const cad = { obras: new Set(), resps: new Set() };
const byVid = new Map();
for (const s of states) {
  if (s.kind === 'cad') { (s.obras || []).forEach(o => o && cad.obras.add(String(o).trim())); (s.resps || []).forEach(o => o && cad.resps.add(String(o).trim())); continue }
  if (!s.vid) continue;
  if (!byVid.has(s.vid)) byVid.set(s.vid, []);
  byVid.get(s.vid).push(s);
}

const visitas = [], registros = [];
for (const [vid, list_] of byVid) {
  const v = merge(list_);
  const obra = (v.visit.obra || '').trim();
  if (obra) cad.obras.add(obra);
  if (v.visit.resp) cad.resps.add(v.visit.resp.trim());
  visitas.push({
    vid, obra, data: dateOnly(v.visit.data), responsavel: v.visit.resp || '', acompanhante: v.visit.acomp || '',
    encerrada_em: ts(v.closed), modificada_em: ts(v.mt), excluida_em: dead.has(vid) ? new Date().toISOString() : null,
  });
  for (const r of v.recs.values()) {
    registros.push({
      id: r.id, vid, item_chave: r.item || 'G', classificacao: r.cls === 'ate' ? 'mel' : (r.cls || 'na'),
      descricao: r.desc || '', local: r.loc || '', recomendacao: r.rec || '', responsavel: r.resp || '',
      acompanhar: !!r.follow, foto_url: r.photo && !String(r.photo).startsWith('data:') ? r.photo : null,
      registrado_em: ts(r.ts), excluido_em: v.del.has(r.id) ? new Date().toISOString() : null,
    });
  }
}
const obras = [...cad.obras].filter(Boolean).map(nome => ({ nome }));
const responsaveis = [...cad.resps].filter(Boolean).map(nome => ({ nome }));
console.log(`${visitas.length} visitas, ${registros.length} registros, ${obras.length} obras, ${responsaveis.length} responsáveis`);

if (DRY) {
  await mkdir('data', { recursive: true });
  await writeFile('data/import.json', JSON.stringify({ obras, responsaveis, visitas, registros }, null, 1));
  console.log('Gravado data/import.json (nada enviado ao Supabase).');
  process.exit(0);
}

async function up(table, rows, onConflict) {
  if (!rows.length) return [];
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}?on_conflict=${onConflict}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(rows),
  });
  if (!r.ok) throw new Error(`${table}: ${r.status} ${await r.text()}`);
  return r.json();
}
const obrasDb = await up('obras', obras, 'nome');
await up('responsaveis', responsaveis, 'nome');
const obraId = new Map(obrasDb.map(o => [o.nome, o.id]));
await up('visitas', visitas.map(v => ({ ...v, obra_id: obraId.get(v.obra) ?? null })), 'vid');

// itens que não existem mais no catálogo atual caem em "G" (observação geral) com aviso na descrição
const cat = await (await fetch(`${SUPABASE_URL}/rest/v1/checklist_itens?select=chave`, { headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` } })).json();
const known = new Set(cat.map(c => c.chave));
for (const r of registros) if (!known.has(r.item_chave)) { r.descricao = `[item original ${r.item_chave}] ${r.descricao}`; r.item_chave = 'G' }
for (let i = 0; i < registros.length; i += 500) await up('registros', registros.slice(i, i + 500), 'id');
console.log('Importação concluída.');
