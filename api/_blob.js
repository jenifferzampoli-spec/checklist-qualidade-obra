// Armazenamento antigo (Vercel Blob, versão anterior do app): importação das visitas e cópia das fotos
// para o Supabase Storage. A cópia de cada foto fica no bucket "fotos" com o mesmo caminho que tinha no
// Blob (sem o prefixo app/p/), então o endereço antigo gravado nos registros continua valendo: a função
// /api/img procura primeiro a cópia. Nenhum registro é alterado, por isso nada é duplicado.
//
// Antes, a importação rodava a cada sincronização enquanto houvesse algum arquivo com falha, o que
// consultava o Blob o tempo todo e esgotou a cota do plano. Agora roda no máximo a cada 6 horas
// (controle gravado no banco em app_estado, chave "manutencao_blob") e para de vez quando termina.
import { list, get } from '@vercel/blob';
import { rpc, upload, SB_URL, BUCKET } from './_lib.js';

// o SDK repete até 10 vezes quando o Blob falha; com a loja suspensa isso só atrasaria a sincronização
if (!process.env.VERCEL_BLOB_RETRIES) process.env.VERCEL_BLOB_RETRIES = '1';
const ROOT = 'app/', FOTOS = 'app/p/', ESPERA = 6 * 3600e3, TEMPO = 15000;
let ultimaLocal = 0, cache = null;

const tok = () => process.env.BLOB_READ_WRITE_TOKEN;
const resto = p => String(p).replace(/^\/?app\/p\//, '');
export const isBlobUrl = u => /\.blob\.vercel-storage\.com$/.test(u.hostname) && u.pathname.startsWith('/' + FOTOS);
export const copiaDe = pathname => `${SB_URL}/storage/v1/object/public/${BUCKET}/${resto(pathname)}`;

/* lê um arquivo do Blob: endereço direto, com o token e (se pedido) pelo SDK, loja pública ou privada */
export async function baixarBlob(url, sdk) {
  const tent = [() => fetch(url, { cache: 'no-store' })];
  if (tok()) tent.push(() => fetch(url, { cache: 'no-store', headers: { authorization: `Bearer ${tok()}` } }));
  for (const f of tent) {
    try { const r = await f(); if (r.ok) return { type: r.headers.get('content-type'), buf: Buffer.from(await r.arrayBuffer()) } } catch {}
  }
  if (sdk && tok()) {
    for (const access of ['public', 'private']) {
      try {
        const r = await get(url, { access, useCache: false });
        if (r && r.statusCode === 200 && r.stream) return { type: r.blob?.contentType, buf: Buffer.from(await new Response(r.stream).arrayBuffer()) };
      } catch {}
    }
  }
  return null;
}

/* grava a cópia no Supabase; se já existir, está tudo certo */
export async function guardarCopia(pathname, f) {
  const ext = (/\.(jpg|jpeg|png|webp)$/i.exec(pathname) || [])[1];
  const type = f.type && /^image\//.test(f.type) ? f.type : ext && /png/i.test(ext) ? 'image/png' : ext && /webp/i.test(ext) ? 'image/webp' : 'image/jpeg';
  try { await upload(resto(pathname), f.buf, type) }
  catch (e) { if (!/\b409\b|Duplicate|already exists/i.test(String(e && e.message))) throw e }
}

async function existeCopia(pathname) {
  try { const r = await fetch(copiaDe(pathname), { method: 'HEAD', cache: 'no-store' }); return r.ok } catch { return false }
}

/* importação das visitas antigas (arquivos app/v/*.json) */
async function importarVisitas(blobs) {
  const gone = blobs.filter(x => x.pathname.startsWith(ROOT + 'x/')).map(x => x.pathname.slice(ROOT.length + 2, -5));
  const files = blobs.filter(x => x.pathname.startsWith(ROOT + 'v/'));
  const states = []; let falhas = 0;
  for (let i = 0; i < files.length; i += 5) {
    const part = await Promise.all(files.slice(i, i + 5).map(async x => {
      const f = await baixarBlob(x.url, true);
      try { return f ? JSON.parse(f.buf.toString('utf8')) : null } catch { return null }
    }));
    part.forEach(s => s ? states.push(s) : falhas++);
    if (!states.length && falhas >= 5) { falhas += files.length - i - 5 > 0 ? files.length - i - 5 : 0; break } // o Blob não responde
  }
  if (gone.length) await rpc('sincronizar', { payload: { gone, push: [], have: [] } });
  for (let i = 0; i < states.length; i += 10) {
    await rpc('sincronizar', { payload: { push: states.slice(i, i + 10).map(state => ({ state })), gone: [], have: [] } });
  }
  return { arquivos: states.length, falhas, excluidas: gone.length };
}

/* cópia das fotos (app/p/...) para o Supabase Storage, dentro de um tempo máximo por execução */
async function copiarFotos(blobs, t0) {
  const fotos = blobs.filter(x => x.pathname.startsWith(FOTOS));
  let copiadas = 0, jaTinha = 0, falhas = 0, faltam = 0, fora = false;
  for (const x of fotos) {
    if (fora || Date.now() - t0 > TEMPO) { faltam++; continue }
    if (falhas >= 3 && !copiadas) { fora = true; faltam++; continue } // o Blob não responde: para e tenta na próxima janela
    if (await existeCopia(x.pathname)) { jaTinha++; continue }
    const f = await baixarBlob(x.url, true);
    if (!f) { falhas++; continue }
    try { await guardarCopia(x.pathname, f); copiadas++ } catch { falhas++ }
  }
  return { total: fotos.length, copiadas, jaTinha, falhas, faltam, blobFora: fora };
}

/* chamada pela sincronização; na maior parte das vezes só confere o controle e sai */
export async function manutencaoBlob() {
  if (!tok()) return null;
  const agora = Date.now();
  if (agora - ultimaLocal < ESPERA) return cache;
  ultimaLocal = agora;
  const m = (await rpc('manutencao_blob')) || {};
  if (m.visitas === 'ok' && m.fotos === 'ok') return (cache = m);
  if (m.tentativa && agora - Date.parse(m.tentativa) < ESPERA) return (cache = m);
  const novo = { ...m, tentativa: new Date(agora).toISOString() };
  delete novo.erro;
  await rpc('marcar_manutencao_blob', { info: novo }); // reserva a vez antes, para outras instâncias não repetirem
  try {
    const blobs = []; let cursor;
    do { const r = await list({ prefix: ROOT, cursor, limit: 1000 }); blobs.push(...r.blobs); cursor = r.hasMore ? r.cursor : undefined } while (cursor);
    if (m.visitas !== 'ok') {
      if (await rpc('importacao_blob_feita')) novo.visitas = 'ok';
      else { const r = await importarVisitas(blobs); novo.importacao = r; novo.visitas = r.falhas ? 'pendente' : 'ok' }
    }
    const f = await copiarFotos(blobs, agora);
    novo.copia = f; novo.fotos = f.falhas || f.faltam ? 'pendente' : 'ok';
    if (f.faltam && !f.falhas) { novo.tentativa = new Date(agora - ESPERA + 60e3).toISOString(); ultimaLocal = agora - ESPERA + 60e3 } // falta pouco: tenta de novo em 1 minuto
  } catch (e) { novo.erro = String(e && e.message || e).slice(0, 300) }
  await rpc('marcar_manutencao_blob', { info: novo });
  return (cache = novo);
}
