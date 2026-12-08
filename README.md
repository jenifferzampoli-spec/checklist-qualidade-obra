# Monitoramento Técnico PRC — Checklist de Qualidade de Obra

PWA para checklist de qualidade e registro de visitas técnicas de obra.

- `index.html` — aplicação (front-end, geração de PDF com jsPDF embutido). Funciona offline; os dados ficam no aparelho e são sincronizados quando há internet.
- `api/` — funções serverless da Vercel:
  - `sync.js` — sincroniza visitas e cadastros com o banco (chama `public.sincronizar` no Supabase)
  - `photo.js` — grava fotos no Supabase Storage (bucket `fotos`, público)
  - `img.js` — repassa fotos pelo próprio domínio (montagem do PDF)
  - `_blob.js` — armazenamento antigo (Vercel Blob): importa as visitas e copia as fotos para o Supabase Storage
    (mesmo caminho, sem `app/p/`), no máximo a cada 6 h; para de vez quando termina (controle em `app_estado`, chave `manutencao_blob`)
- `supabase/migrations/` — migrações do banco (a mais recente é `…_manutencao_blob.sql`)
- `vendor/heic-to.js` — conversor de fotos HEIC/HEIF (iPhone) para JPEG, carregado só quando uma foto nesse formato é escolhida
  (biblioteca [heic-to](https://github.com/hoppergee/heic-to) 1.6.7, sem alterações; licença LGPL-3.0 em `vendor/heic-to.LICENSE`)
- `manifest.webmanifest`, ícones — PWA

## Banco de dados (Supabase — projeto MonitoriasQualidade)

| Tabela | Conteúdo |
|---|---|
| `visitas` | uma linha por visita (obra, data, responsável, encerrada/excluída, `estado` completo em JSON, `rev`) |
| `registros` | observações de cada visita (item do checklist, classificação, descrição, local, fotos: `fotos_urls` com todas, `foto_url` com a 1ª…) |
| `obras`, `responsaveis` | cadastros usados nas listas do app |
| `checklist_secoes`, `checklist_itens`, `classificacoes` | catálogo do checklist (as chaves de item são as do app: `E1.1`, `C2.1`, `S3.4`, `H1`, `G`…) |
| `app_estado` | controle interno (cadastro sincronizado, importação do Blob) |

O app não acessa as tabelas diretamente: a chave publicável só pode chamar a função `sincronizar` e enviar
fotos ao bucket `fotos`. A mescla entre aparelhos é feita no banco (registro mais recente vence; exclusões
são somadas; dados da visita seguem a edição mais recente).

## Variáveis de ambiente (Vercel)

- `SUPABASE_URL` — `https://wkryczdpbegdfsaqnhcm.supabase.co`
- `SUPABASE_PUBLISHABLE_KEY` — chave publicável do projeto (ou `SUPABASE_SECRET_KEY`, se preferir usar a secreta)
- `BLOB_READ_WRITE_TOKEN` — opcional; enquanto existir, a 1ª sincronização importa as visitas antigas do Vercel Blob
  (fica registrado em `app_estado`, roda uma vez só). Pode ser removida depois.

Deploy: Vercel. Nenhum segredo é versionado.
