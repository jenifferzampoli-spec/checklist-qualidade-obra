// Repassa uma foto do Blob pelo próprio domínio (usado para montar o PDF sem problemas de CORS).
export default async function handler(req, res) {
  let u; try { u = new URL(String(req.query.u || '')) } catch { return res.status(400).end() }
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.public.blob.vercel-storage.com') || !u.pathname.startsWith('/app/p/')) return res.status(400).end();
  try {
    const r = await fetch(u);
    if (!r.ok) return res.status(r.status).end();
    res.setHeader('Content-Type', r.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(Buffer.from(await r.arrayBuffer()));
  } catch { res.status(502).end() }
}
