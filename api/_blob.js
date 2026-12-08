// Importação única dos dados que estavam no Vercel Blob (versão anterior do app).
// Roda na primeira sincronização depois da troca para o Supabase, se BLOB_READ_WRITE_TOKEN
// ainda estiver configurado; quando todos os arquivos forem lidos fica marcada como feita no banco.
import { list, get } from '@vercel/blob';
import { rpc } from './_lib.js';

const ROOT = 'app/';
let feita = false;

async function ler(x, diag) {
  const tent = [
    ['url', () => fetch(x.url, { cache: 'no-store' })],
    ['url+token', () => fetch(x.url, { cache: 'no-store', headers: { authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } })],
    ['download', () => fetch(x.downloadUrl, { cache: 'no-store' })],
  ];
  for (const [nome, f] of tent) {
    try { const r = await f(); if (r.ok) return await r.json(); diag.push(`${nome}:${r.status}`) } catch (e) { diag.push(`${nome}:${e.message}`) }
  }
  for (const access of ['public', 'private']) {
    try {
      const r = await get(x.pathname, { access, useCache: false });
      if (r && r.statusCode === 200 && r.stream) return JSON.parse(await new Response(r.stream).text());
      diag.push(`get-${access}:${r && r.statusCode}`);
    } catch (e) { diag.push(`get-${access}:${e.message}`) }
  }
  return null;
}

export async function importarBlob() {
  if (feita || !process.env.BLOB_READ_WRITE_TOKEN) return null;
  if (await rpc('importacao_blob_feita')) { feita = true; return null }
  const blobs = []; let cursor;
  do { const r = await list({ prefix: ROOT, cursor, limit: 1000 }); blobs.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined } while (cursor);
  const gone = blobs.filter(x => x.pathname.startsWith(ROOT + 'x/')).map(x => x.pathname.slice(ROOT.length + 2, -5));
  const files = blobs.filter(x => x.pathname.startsWith(ROOT + 'v/'));
  const states = [], falhas = [];
  for (let i = 0; i < files.length; i += 5) {
    const part = await Promise.all(files.slice(i, i + 5).map(async x => {
      const diag = []; const s = await ler(x, diag);
      if (!s) falhas.push({ p: x.pathname, diag: diag.join(' ') });
      return s;
    }));
    states.push(...part.filter(Boolean));
  }
  if (gone.length) await rpc('sincronizar', { payload: { gone, push: [], have: [] } });
  for (let i = 0; i < states.length; i += 10) {
    await rpc('sincronizar', { payload: { push: states.slice(i, i + 10).map(state => ({ state })), gone: [], have: [] } });
  }
  const info = { arquivos: states.length, falhas: falhas.length, excluidas: gone.length, em: new Date().toISOString() };
  if (falhas.length) return { ...info, exemplo: falhas[0] }; // tenta de novo na próxima vez
  await rpc('marcar_importacao_blob', { info });
  feita = true;
  return info;
}
