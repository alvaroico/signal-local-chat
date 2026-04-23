import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/client.js';
import { allowWithinWindow } from '../utils/rate-limit.js';

const addSchema = z.object({
  userCode: z.string().min(6).max(16).transform((v) => v.toUpperCase())
});

export async function contactRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/contacts/add-by-code', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const allowed = allowWithinWindow(`add-contact:${session.userId}`, 25, 60_000);
    if (!allowed) {
      return reply.code(429).send({ error: 'rate_limited' });
    }

    const parsed = addSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', details: parsed.error.flatten() });
    }

    const target = db
      .prepare('SELECT id, nickname, user_code as userCode FROM users WHERE user_code = ?')
      .get(parsed.data.userCode) as { id: string; nickname: string; userCode: string } | undefined;

    if (!target) {
      return reply.code(404).send({ error: 'user_not_found' });
    }

    if (target.id === session.userId) {
      return reply.code(400).send({ error: 'cannot_add_self' });
    }

    const ownerContactId = randomUUID();
    const reverseContactId = randomUUID();

    db.transaction(() => {
      db.prepare(
        `INSERT OR IGNORE INTO contacts (id, owner_user_id, contact_user_id)
         VALUES (?, ?, ?)`
      ).run(ownerContactId, session.userId, target.id);

      db.prepare(
        `INSERT OR IGNORE INTO contacts (id, owner_user_id, contact_user_id)
         VALUES (?, ?, ?)`
      ).run(reverseContactId, target.id, session.userId);
    })();

    return reply.send({ contact: target });
  });

  app.get('/api/contacts', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const contacts = db
      .prepare(
        `SELECT u.id, u.nickname, u.user_code as userCode
         FROM contacts c
         JOIN users u ON u.id = c.contact_user_id
         WHERE c.owner_user_id = ?
         ORDER BY u.nickname ASC`
      )
      .all(session.userId);

    return reply.send({ contacts });
  });
}
