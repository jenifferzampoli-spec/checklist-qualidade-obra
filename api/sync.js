// Sincronização das visitas.
// Cada envio grava um arquivo novo com o estado completo da visita em app/v/<vid>/,
// e apaga os arquivos que o aparelho já tinha incorporado (base). Visitas excluídas
// ganham uma marca em app/x/<vid>.json. Uma única listagem por chamada.
import { list, put, del } from '@vercel/blob';
import { ID, ROOT, body } from './_lib.js';

async function listAll(prefix) {
  const out = []; let cursor;
  do { const r = await list({ prefix, cursor, limit: 1000 }); out.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined } while (cursor);
  return out;
}
const vidOf = p => p.split('/')[2];

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  let b; try { b = await body(req) } catch { return res.status(400).json({ error: 'JSON inválido' }) }
  const have = new Set(Array.isArray(b.have) ? b.have : []);
  const push = Array.isArray(b.push) ? b.push : [];
  const gone = (Array.isArray(b.gone) ? b.gone : []).filter(v => ID.test(v));
  try {
    const blobs = await listAll(ROOT);
    const byPath = new Map(blobs.map(x => [x.pathname, x]));
    const dead = new Set(blobs.filter(x => x.pathname.startsWith(ROOT + 'x/')).map(x => x.pathname.slice(ROOT.length + 2, -5)));
    const toDel = new Set();
    // exclusões de visitas
    for (const vid of gone) {
      if (!dead.has(vid)) {
        await put(`${ROOT}x/${vid}.json`, '{}', { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json' });
        dead.add(vid);
      }
      blobs.filter(x => x.pathname.startsWith(`${ROOT}v/${vid}/`) || x.pathname.startsWith(`${ROOT}p/${vid}/`)).forEach(x => toDel.add(x.url));
    }
    // envios
    const written = [];
    for (const it of push) {
      const s = it && it.state, vid = s && s.vid;
      if (!ID.test(vid || '') || dead.has(vid)) continue;
      const txt = JSON.stringify(s);
      if (txt.length > 3_500_000) continue;
      const r = await put(`${ROOT}v/${vid}/${Date.now()}.json`, txt, { access: 'public', addRandomSuffix: true, contentType: 'application/json', cacheControlMaxAge: 31536000 });
      written.push({ vid, p: r.pathname });
      for (const p of (Array.isArray(it.base) ? it.base : [])) {
        const x = typeof p === 'string' && p.startsWith(`${ROOT}v/${vid}/`) && byPath.get(p);
        if (x) toDel.add(x.url);
      }
    }
    if (toDel.size) await del([...toDel]);
    // arquivos que o aparelho ainda não conhece
    const live = blobs.filter(x => x.pathname.startsWith(ROOT + 'v/') && !toDel.has(x.url) && !dead.has(vidOf(x.pathname)));
    const fresh = live.filter(x => !have.has(x.pathname));
    const files = (await Promise.all(fresh.map(async x => {
      try { const r = await fetch(x.url); return r.ok ? { p: x.pathname, s: await r.json() } : null } catch { return null }
    }))).filter(Boolean);
    res.status(200).json({ files, all: live.map(x => x.pathname).concat(written.map(w => w.p)), dead: [...dead], written, now: Date.now() });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Falha no armazenamento', detail: String(e && e.message || e) });
  }
}
