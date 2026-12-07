// Utilitários compartilhados pelas funções da API.
export const ID = /^[A-Za-z0-9_-]{4,60}$/;
export const ROOT = 'app/';            // pasta própria do app dentro do Blob (não mexe em outros arquivos)
export async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = []; for await (const c of req) chunks.push(c);
  const t = Buffer.concat(chunks).toString('utf8');
  return t ? JSON.parse(t) : {};
}
