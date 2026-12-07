// Recebe uma foto (data URL JPEG) e grava no Blob; devolve o endereço público.
import { put } from '@vercel/blob';
import { ID, ROOT, body } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  let b; try { b = await body(req) } catch { return res.status(400).json({ error: 'JSON inválido' }) }
  const { vid, rid, data } = b || {};
  if (!ID.test(vid || '') || !ID.test(rid || '')) return res.status(400).json({ error: 'Identificador inválido' });
  const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(data || '');
  if (!m) return res.status(400).json({ error: 'Imagem inválida' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3_500_000) return res.status(413).json({ error: 'Imagem muito grande' });
  try {
    const r = await put(`${ROOT}p/${vid}/${rid}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`, buf, { access: 'public', addRandomSuffix: true, contentType: 'image/' + m[1], cacheControlMaxAge: 31536000 });
    res.status(200).json({ url: r.url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Falha ao gravar a foto' });
  }
}
