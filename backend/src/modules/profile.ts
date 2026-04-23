import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { db } from '../db/client.js';
import { generateUserCode } from '../utils/code.js';

const initSchema = z.object({
  nickname: z.string().min(2).max(50),
  deviceLabel: z.string().min(2).max(50).default('browser')
});

function createUniqueUserCode(): string {
  for (let i = 0; i < 8; i += 1) {
    const code = generateUserCode(8);
    const found = db.prepare('SELECT id FROM users WHERE user_code = ?').get(code);
    if (!found) {
      return code;
    }
  }
  throw new Error('failed_to_generate_user_code');
}

export async function profileRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/profile/init', async (request, reply) => {
    const parsed = initSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', details: parsed.error.flatten() });
    }

    const userId = randomUUID();
    const userCode = createUniqueUserCode();
    const deviceId = randomUUID();
    const sessionToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');

    const tx = db.transaction(() => {
      db.prepare('INSERT INTO users (id, nickname, user_code) VALUES (?, ?, ?)').run(userId, parsed.data.nickname, userCode);
      db.prepare('INSERT INTO devices (id, user_id, label) VALUES (?, ?, ?)').run(deviceId, userId, parsed.data.deviceLabel);
      db.prepare('INSERT INTO sessions (token, user_id, device_id) VALUES (?, ?, ?)').run(sessionToken, userId, deviceId);
    });

    tx();

    app.log.info({ userId, event: 'profile.init' }, 'profile initialized');

    return reply.send({
      sessionToken,
      user: {
        id: userId,
        nickname: parsed.data.nickname,
        userCode
      },
      device: {
        id: deviceId,
        label: parsed.data.deviceLabel
      }
    });
  });

  app.get('/api/profile/me', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const profile = db
      .prepare(
        `SELECT u.id, u.nickname, u.user_code as userCode, d.id as deviceId, d.label as deviceLabel
         FROM users u
         JOIN devices d ON d.user_id = u.id
         WHERE u.id = ? AND d.id = ?`
      )
      .get(session.userId, session.deviceId);

    if (!profile) {
      return reply.code(404).send({ error: 'profile_not_found' });
    }

    return reply.send(profile);
  });
}
