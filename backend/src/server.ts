import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3001);
const app = buildApp();

app
  .listen({ port, host: '0.0.0.0' })
  .then(() => {
    app.log.info({ port }, 'backend started');
  })
  .catch((error) => {
    app.log.error({ error }, 'backend failed to start');
    process.exit(1);
  });
