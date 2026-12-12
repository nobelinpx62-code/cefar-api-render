# CefarCloud API — Render (Node.js)

Servidor principal do **CefarCloud** (WebDAV + API REST + Storage) pronto para rodar no Render com Node.js 20+.

## Arquivos
- `server.js`: adaptador HTTP Node.js com streaming e cache em memória.
- `worker.js`: mesmo código do Worker da Cloudflare.
- `package.json`: configuração Node (`npm start`).
- `render.yaml`: configuração opcional de deploy automático.
