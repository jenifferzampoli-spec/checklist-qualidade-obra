# Monitoramento Técnico PRC — Checklist de Qualidade de Obra

PWA para checklist de qualidade e registro de visitas técnicas de obra.

- `index.html` — aplicação (front-end, geração de PDF com jsPDF embutido)
- `api/` — funções serverless da Vercel (sincronização de visitas e fotos via Vercel Blob)
- `manifest.webmanifest`, ícones — PWA

Deploy: Vercel (região `gru1`). Requer um Blob Store conectado ao projeto (variável `BLOB_READ_WRITE_TOKEN`, configurada na Vercel — não versionar).
