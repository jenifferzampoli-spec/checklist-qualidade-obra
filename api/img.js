// Repassa uma foto pelo próprio domínio (usado para montar o PDF e exibir fotos sem problemas de CORS).
// Aceita fotos do Supabase Storage (bucket "fotos") e as antigas do Vercel Blob.
// As do Blob são lidas como na importação: endereço direto, com o token e pelo SDK (loja pública ou privada).
import { get } from '@vercel/blob';
import { SB_URL, BUCKET } from './_lib.js';

const isBlob = u => /\.blob\.vercel-storage\.com$/.test(u.hostname) && u.pathname.startsWith('/app/p/');

function permitido(u) {
  if (u.protocol !== 'https:') return false;
  if (SB_URL && u.origin === new URL(SB_URL).origin && u.pathname.startsWith(`/storage/v1/object/public/${BUCKET}/`)) return true;
  return isBlob(u);
}

async function ler(u) {
  const tok = process.env.BLOB_READ_WRITE_TOKEN;
  const tent = [() => fetch(u)];
  if (isBlob(u) && tok) tent.push(() => fetch(u, { headers: { authorization: `Bearer ${tok}` } }));
  for (const f of tent) {
    try { const r = await f(); if (r.ok) return { type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) } } catch {}
  }
  if (isBlob(u) && tok) {
    for (const access of ['private', 'public']) {
      try {
        const r = await get(u.href, { access, useCache: false });
        if (r && r.statusCode === 200 && r.stream) return { type: r.blob?.contentType, buf: Buffer.from(await new Response(r.stream).arrayBuffer()) };
      } catch {}
    }
  }
  return null;
}

export default async function handler(req, res) {
  let u; try { u = new URL(String(req.query.u || '')) } catch { return res.status(400).end() }
  if (!permitido(u)) return res.status(400).end();
  const f = await ler(u);
  if (!f) return res.status(404).end();
  res.setHeader('Content-Type', f.type || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.status(200).send(f.buf);
}
