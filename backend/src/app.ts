import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import authPlugin from './plugins/auth.js';
import metricsPlugin from './plugins/metrics.js';
import { profileRoutes } from './modules/profile.js';
import { contactRoutes } from './modules/contacts.js';
import { messageRoutes } from './modules/messages.js';
import { signalRealtimeRoutes } from './modules/signal-realtime.js';
import { securityRoutes } from './modules/security.js';

export function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info'
    }
  });

  app.register(cors, {
    origin: true,
    methods: ['GET', 'POST']
  });

  app.register(websocket);
  app.register(metricsPlugin);
  app.register(authPlugin);

  app.addHook('onRequest', async (request) => {
    request.headers['x-start-time'] = `${Date.now()}`;
  });

  app.addHook('onResponse', async (request, reply) => {
    const start = Number(request.headers['x-start-time'] ?? Date.now());
    const latencyMs = Date.now() - start;
    app.log.info(
      {
        requestId: request.id,
        route: request.url,
        method: request.method,
        statusCode: reply.statusCode,
        latencyMs,
        event: 'http.response'
      },
      'request completed'
    );
  });

  app.get('/api/health', async () => ({ ok: true, ts: new Date().toISOString() }));

  app.get('/api/metrics', async () => app.metrics);

  app.register(profileRoutes);
  app.register(contactRoutes);
  app.register(messageRoutes);
  app.register(signalRealtimeRoutes);
  app.register(securityRoutes);

  return app;
}
