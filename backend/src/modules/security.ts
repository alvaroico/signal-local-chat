import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/client.js';

const backupSchema = z.object({
  encryptedBlob: z.string().min(30),
  kdf: z.object({
    salt: z.string().min(10),
    iv: z.string().min(10),
    iterations: z.number().int().positive(),
    digest: z.string().min(3)
  }),
  recoveryCodeHash: z.string().length(64)
});

const restoreSchema = z.object({
  recoveryCode: z.string().min(8)
});

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeHexEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export async function securityRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/keys/backup', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const parsed = backupSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', details: parsed.error.flatten() });
    }

    db.transaction(() => {
      db.prepare(
        `INSERT INTO user_security (user_id, recovery_code_hash)
         VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           recovery_code_hash = excluded.recovery_code_hash,
           updated_at = datetime('now')`
      ).run(session.userId, parsed.data.recoveryCodeHash);

      db.prepare(
        `INSERT INTO key_backups (id, user_id, device_id, encrypted_blob, kdf_json)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id) DO UPDATE SET
           encrypted_blob = excluded.encrypted_blob,
           kdf_json = excluded.kdf_json,
           updated_at = datetime('now')`
      ).run(randomUUID(), session.userId, session.deviceId, parsed.data.encryptedBlob, JSON.stringify(parsed.data.kdf));
    })();

    return reply.send({ ok: true });
  });

  app.post('/api/keys/restore', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const parsed = restoreSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', details: parsed.error.flatten() });
    }

    const security = db
      .prepare('SELECT recovery_code_hash as recoveryCodeHash FROM user_security WHERE user_id = ?')
      .get(session.userId) as { recoveryCodeHash: string } | undefined;

    if (!security) {
      return reply.code(404).send({ error: 'recovery_not_configured' });
    }

    const providedHash = sha256Hex(parsed.data.recoveryCode);
    if (!safeHexEqual(security.recoveryCodeHash, providedHash)) {
      return reply.code(403).send({ error: 'invalid_recovery_code' });
    }

    const backup = db
      .prepare(
        `SELECT encrypted_blob as encryptedBlob, kdf_json as kdfJson, updated_at as updatedAt
         FROM key_backups
         WHERE user_id = ? AND device_id = ?`
      )
      .get(session.userId, session.deviceId) as { encryptedBlob: string; kdfJson: string; updatedAt: string } | undefined;

    if (!backup) {
      return reply.code(404).send({ error: 'backup_not_found' });
    }

    return reply.send({
      encryptedBlob: backup.encryptedBlob,
      kdf: JSON.parse(backup.kdfJson),
      updatedAt: backup.updatedAt
    });
  });

  app.post('/api/signal/reset-state', { preHandler: app.requireSession }, async (request, reply) => {
    const session = request.session;
    if (!session) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    db.transaction(() => {
      db.prepare('DELETE FROM sessions_signal WHERE owner_device_id = ? OR peer_device_id = ?').run(session.deviceId, session.deviceId);
      db.prepare('DELETE FROM one_time_prekeys WHERE device_id = ?').run(session.deviceId);
      db.prepare('DELETE FROM signed_prekeys WHERE device_id = ?').run(session.deviceId);
      db.prepare('DELETE FROM kyber_prekeys WHERE device_id = ?').run(session.deviceId);
      db.prepare('DELETE FROM identity_keys WHERE device_id = ?').run(session.deviceId);
      db.prepare('DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?').run(session.userId, session.userId);
      db.prepare('DELETE FROM conversations WHERE user_a_id = ? OR user_b_id = ?').run(session.userId, session.userId);
    })();

    app.log.info({ userId: session.userId, deviceId: session.deviceId, event: 'signal.reset_state' }, 'signal state reset');

    return reply.send({ ok: true });
  });
}
