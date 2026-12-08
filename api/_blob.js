// Importação única dos dados que estavam no Vercel Blob (versão anterior do app).
// Roda na primeira sincronização depois da troca para o Supabase, se BLOB_READ_WRITE_TOKEN
// ainda estiver configurado; depois disso fica marcada como feita no banco.
import { list } from '@vercel/blob';
import { rpc } from './_lib.js';

const ROOT = 'app/';
let feita = false;

export async function importarBlob() {
  if (feita || !process.env.BLOB_READ_WRITE_TOKEN) return;
  if (await rpc('importacao_blob_feita')) { feita = true; return }
  const blobs = []; let cursor;
  do { const r = await list({ prefix: ROOT, cursor, limit: 1000 }); blobs.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined } while (cursor);
  const gone = blobs.filter(x => x.pathname.startsWith(ROOT + 'x/')).map(x => x.pathname.slice(ROOT.length + 2, -5));
  const files = blobs.filter(x => x.pathname.startsWith(ROOT + 'v/'));
  const states = [];
  for (let i = 0; i < files.length; i += 20) {
    const part = await Promise.all(files.slice(i, i + 20).map(async x => {
      const r = await fetch(x.url); if (!r.ok) throw new Error('Blob ' + r.status + ' ' + x.pathname);
      return r.json();
    }));
    states.push(...part);
  }
  if (gone.length) await rpc('sincronizar', { payload: { gone, push: [], have: [] } });
  for (let i = 0; i < states.length; i += 10) {
    await rpc('sincronizar', { payload: { push: states.slice(i, i + 10).map(state => ({ state })), gone: [], have: [] } });
  }
  await rpc('marcar_importacao_blob', { info: { visitas: states.length, excluidas: gone.length, em: new Date().toISOString() } });
  feita = true;
}
