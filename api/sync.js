// Sincronização das visitas com o banco Supabase (função public.sincronizar).
// O aparelho envia o estado completo das visitas alteradas; o banco mescla com o que
// já tem e devolve as versões que o aparelho ainda não conhece.
//   entrada: { push: [{state}], gone: [vid], have: ["vid:rev"] }
//   saída:   { files: [{p, s}], all: [p], dead: [vid], written: [{vid, p}], now }
import { body, rpc } from './_lib.js';
import { manutencaoBlob } from './_blob.js';

export default async function handler(req, res) {
  if (req.method === 'GET') { // verificação de status: conexão com o banco e situação do armazenamento antigo (só leitura)
    try {
      let blob = null;
      try { blob = await rpc('manutencao_blob') } catch (e) { blob = { erro: String(e && e.message || e) } }
      return res.status(200).json({ ok: true, banco: 'Supabase', importacaoBlobFeita: await rpc('importacao_blob_feita'), blob });
    } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e) }) }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  let b; try { b = await body(req) } catch { return res.status(400).json({ error: 'JSON inválido' }) }
  const payload = {
    push: (Array.isArray(b.push) ? b.push : []).filter(it => it && it.state && typeof it.state === 'object').map(it => ({ state: it.state })),
    gone: (Array.isArray(b.gone) ? b.gone : []).filter(v => typeof v === 'string'),
    have: (Array.isArray(b.have) ? b.have : []).filter(v => typeof v === 'string'),
  };
  try {
    await manutencaoBlob().catch(e => console.error('armazenamento antigo (Blob)', e));
    res.status(200).json(await rpc('sincronizar', { payload }));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Falha no armazenamento', detail: String(e && e.message || e) });
  }
}
