import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { z } from 'zod';
import { db } from '../db/client.js';
import type { Session } from '../types.js';

declare module 'fastify' {
  interface FastifyRequest {
    session?: Session;
  }

  interface FastifyInstance {
    requireSession: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

const headerSchema = z.object({
  'x-session-token': z.string().min(20)
});

export default fp(async (app) => {
  app.decorate('requireSession', async (request: FastifyRequest, reply: FastifyReply) => {
    const parsed = headerSchema.safeParse(request.headers);
    if (!parsed.success) {
      reply.code(401).send({ error: 'unauthorized' });
      return;
    }

    const token = parsed.data['x-session-token'];
    const row = db
      .prepare(
        `SELECT s.token as sessionToken, s.user_id as userId, s.device_id as deviceId
         FROM sessions s
         WHERE s.token = ?`
      )
      .get(token) as Session | undefined;

    if (!row) {
      reply.code(401).send({ error: 'invalid_session' });
      return;
    }

    request.session = row;
  });
});
