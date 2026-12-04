# Contributing

Issues and pull requests are welcome.

## MCP server

```bash
cd mcp-server
npm install
npm test          # unit and transport tests
npm run typecheck
npm run dev       # HTTP transport on :3000, needs MCP_API_KEY
```

To try a change in a real client, build and point the client at `node /path/to/mcp-server/dist/index.js`, or use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npm run build
npx @modelcontextprotocol/inspector node dist/index.js
```

Adding a tool:

1. Write the probe in `src/tools/`. Validate every host with `validateTarget` and every port with `validatePort`. Call binaries with `execFile`, never `exec` or a shell.
2. Register it in `src/server.ts` with a zod schema and a description written for the model that will pick it: what it does, what it returns, when to use it.
3. Add a test in `test/`.

## Debug image

The image is meant to stay small. A new package needs a real troubleshooting case behind it; mention it in the PR.

```bash
docker build -t debugtools:dev .
docker run --rm debugtools:dev sh -c 'dig -v && openssl version'
```

## Releases

1. Bump `version` in `mcp-server/package.json` and `mcp-server/server.json` (both fields in server.json).
2. Publish a GitHub release tagged `vX.Y.Z`. The `publish` workflow tests, builds both images for amd64 and arm64 and pushes them to GHCR. It refuses to run if the tag and the versions don't match.
