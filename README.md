# Signal Local Chat

> Chat web 1:1 local-first com Node.js, React, WebSocket e SQLite.

## Estado Atual

- frontend funcionando em browser com fluxo `signal:*` e cifra local (`AES-GCM`) via `signal-lite`
- backend com suporte estendido para prekeys/backup/reset
- build e testes passando

## Nota Importante Sobre Libsignal

A versão npm de `@signalapp/libsignal-client` usada aqui depende de `node-gyp-build` (runtime nativo Node), então **não roda diretamente no browser** neste projeto Vite SPA.

## Stack

### Backend

- Fastify + WebSocket
- better-sqlite3
- zod
- pino

### Frontend

- React + Vite + TypeScript
- `signal-lite` local em [`frontend/src/lib/signal-lite.ts`](frontend/src/lib/signal-lite.ts)

## Runtime

- `mise` com `node@22.11.0`

## Setup

```bash
mise x node@22.11.0 -- npm install
```

## Rodar

```bash
mise x node@22.11.0 -- npm run dev
```

- Backend: `http://localhost:3001`
- Frontend: `http://localhost:5173`

## Build/Test

```bash
mise x node@22.11.0 -- npm run build
mise x node@22.11.0 -- npm test
```
