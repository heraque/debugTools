# Contribuindo

Issues e pull requests são bem-vindos.

## Servidor MCP

```bash
cd mcp-server
npm install
npm test          # testes de validação, ferramentas e transportes
npm run typecheck
npm run dev       # transporte HTTP na :3000, precisa de MCP_API_KEY
```

Para testar uma mudança num cliente de verdade, faça o build e aponte o cliente para `node /caminho/para/mcp-server/dist/index.js`, ou use o [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```

Para adicionar uma ferramenta:

1. Escreva a sonda em `src/tools/`. Valide todo host com `validateTarget` e toda porta com `validatePort`. Chame binários com `execFile`, nunca com `exec` ou shell.
2. Registre em `src/server.ts` com um schema zod e uma descrição escrita para o modelo que vai escolher a ferramenta: o que ela faz, o que retorna, quando usar.
3. Adicione um teste em `test/`.

## Imagem de debug

A ideia é a imagem continuar pequena. Um pacote novo precisa de um caso real de troubleshooting por trás; explique no PR.

```bash
docker build -t debugtools:dev .
docker run --rm debugtools:dev sh -c 'dig -v && openssl version'
```

## Releases

1. Atualize `version` em `mcp-server/package.json` e em `mcp-server/server.json` (os dois campos do server.json).
2. Publique uma release no GitHub com a tag `vX.Y.Z`. O workflow `publish` roda os testes, builda as duas imagens para amd64 e arm64 e publica no GHCR. Ele falha se a tag não bater com as versões.
