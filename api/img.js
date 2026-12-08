// Repassa uma foto pelo próprio domínio (usado para montar o PDF sem problemas de CORS).
// Aceita fotos do Supabase Storage (bucket "fotos") e as antigas do Vercel Blob.
import { SB_URL, BUCKET } from './_lib.js';

function permitido(u) {
  if (u.protocol !== 'https:') return false;
  if (SB_URL && u.origin === new URL(SB_URL).origin && u.pathname.startsWith(`/storage/v1/object/public/${BUCKET}/`)) return true;
  return u.hostname.endsWith('.public.blob.vercel-storage.com') && u.pathname.startsWith('/app/p/');
}

export default async function handler(req, res) {
  let u; try { u = new URL(String(req.query.u || '')) } catch { return res.status(400).end() }
  if (!permitido(u)) return res.status(400).end();
  try {
    const blob = u.hostname.endsWith('.blob.vercel-storage.com') && process.env.BLOB_READ_WRITE_TOKEN;
    const r = await fetch(u, blob ? { headers: { authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } } : {});
    if (!r.ok) return res.status(r.status).end();
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch { res.status(502).end() }
}
