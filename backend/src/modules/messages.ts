import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/client.js';

const querySchema = z.object({
  limit: z.coerce.number().min(1).max(100).default(30),
  before: z.string().optional()
});

function normalizeConversationUsers(userA: string, userB: string): [string, string] {
  return userA < userB ? [userA, userB] : [userB, userA];
}

export function getOrCreateConversation(userA: string, userB: string): string {
  const [left, right] = normalizeConversationUsers(userA, userB);

  const existing = db
    .prepare('SELECT id FROM conversations WHERE user_a_id = ? AND user_b_id = ?')
    .get(left, right) as { id: string } | undefined;

  if (existing) {
    return existing.id;
  }

  const id = randomUUID();
  db.prepare('INSERT INTO conversations (id, user_a_id, user_b_id) VALUES (?, ?, ?)').run(id, left, right);
  return id;
}

export async function messageRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/conversations/:contactId/messages', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const params = z.object({ contactId: z.string().uuid() }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'invalid_contact_id' });
    }

    const query = querySchema.safeParse(request.query);
    if (!query.success) {
      return reply.code(400).send({ error: 'invalid_query' });
    }

    const conversationId = getOrCreateConversation(session.userId, params.data.contactId);
    const before = query.data.before ?? '9999-12-31T23:59:59.000Z';

    const rows = db
      .prepare(
        `SELECT id, conversation_id as conversationId, sender_id as senderId, receiver_id as receiverId,
                ciphertext, message_type as messageType, created_at as createdAt
         FROM messages
         WHERE conversation_id = ?
           AND created_at < ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(conversationId, before, query.data.limit);

    return reply.send({ messages: rows.reverse() });
  });
}
