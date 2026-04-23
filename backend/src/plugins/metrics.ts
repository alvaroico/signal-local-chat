import fp from 'fastify-plugin';

export type RealtimeMetrics = {
  wsConnections: number;
  sentMessages: number;
  failedMessages: number;
};

declare module 'fastify' {
  interface FastifyInstance {
    metrics: RealtimeMetrics;
  }
}

export default fp(async (app) => {
  app.decorate('metrics', {
    wsConnections: 0,
    sentMessages: 0,
    failedMessages: 0
  });
});
