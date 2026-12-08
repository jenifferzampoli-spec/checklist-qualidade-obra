// Recebe uma foto (data URL) e grava no Supabase Storage (bucket "fotos"); devolve o endereço público.
import { randomBytes } from 'node:crypto';
import { ID, body, upload } from './_lib.js';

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
    const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
    const url = await upload(`${vid}/${rid}-${randomBytes(6).toString('hex')}.${ext}`, buf, 'image/' + m[1]);
    res.status(200).json({ url });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Falha ao gravar a foto' });
  }
}
