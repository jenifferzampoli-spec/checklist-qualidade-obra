// Repassa uma foto pelo próprio domínio (usado para montar o PDF e exibir fotos sem problemas de CORS).
// Aceita fotos do Supabase Storage (bucket "fotos") e as antigas do Vercel Blob. Para as do Blob, usa
// primeiro a cópia no Supabase; se ainda não houver, lê do Blob e já guarda a cópia.
import { SB_URL, BUCKET } from './_lib.js';
import { isBlobUrl, copiaDe, baixarBlob, guardarCopia } from './_blob.js';

let blobFalhouEm = 0; // com o Blob fora do ar, não insiste a cada foto (cada tentativa conta na cota)

function permitido(u) {
  if (u.protocol !== 'https:') return false;
  if (SB_URL && u.origin === new URL(SB_URL).origin && u.pathname.startsWith(`/storage/v1/object/public/${BUCKET}/`)) return true;
  return isBlobUrl(u);
}

async function buscar(url) {
  try { const r = await fetch(url); if (r.ok) return { type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) } } catch {}
  return null;
}

export default async function handler(req, res) {
  let u; try { u = new URL(String(req.query.u || '')) } catch { return res.status(400).end() }
  if (!permitido(u)) return res.status(400).end();
  let f = null;
  if (isBlobUrl(u)) {
    f = await buscar(copiaDe(u.pathname));
    if (!f && Date.now() - blobFalhouEm > 10 * 60e3) {
      f = await baixarBlob(u.href, false);
      if (f) { try { await guardarCopia(u.pathname, f) } catch (e) { console.error('cópia da foto', e) } }
      else blobFalhouEm = Date.now();
    }
  } else f = await buscar(u);
  if (!f) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).end() }
  res.setHeader('Content-Type', f.type && /^image\//.test(f.type) ? f.type : 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.status(200).send(f.buf);
}
