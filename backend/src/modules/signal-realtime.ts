import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type WebSocket from 'ws';
import { z } from 'zod';
import { db } from '../db/client.js';
import { getOrCreateConversation } from './messages.js';
import type { StoredMessage, WsEnvelope } from '../types.js';

type ClientCtx = {
  socket: WebSocket;
  userId: string;
  deviceId: string;
};

const clientsByUserId = new Map<string, Set<ClientCtx>>();

const publishSchema = z.object({
  registrationId: z.number().int().positive().optional(),
  identityKey: z.string().min(20),
  signedPreKey: z.object({
    keyId: z.number().int().nonnegative(),
    publicKey: z.string().min(20),
    signature: z.string().min(20)
  }),
  kyberPreKey: z
    .object({
    keyId: z.number().int().nonnegative(),
    publicKey: z.string().min(20),
    signature: z.string().min(20)
    })
    .optional(),
  oneTimePreKeys: z.array(z.object({ keyId: z.number().int().nonnegative(), publicKey: z.string().min(20) })).max(500),
  oneTimePreKeysStartAt: z.number().int().nonnegative().optional()
});

const bundleGetSchema = z.object({
  userCode: z.string().min(6).max(16).transform((v) => v.toUpperCase())
});

const sessionInitSchema = z.object({
  peerDeviceId: z.string().uuid(),
  sessionData: z.string().min(20),
  senderUserId: z.string().uuid()
});

const sendMessageSchema = z.object({
  receiverUserId: z.string().uuid(),
  ciphertext: z.string().min(1),
  messageType: z.enum(['prekey_bundle_message', 'signal_message', 'aes-gcm-v1'])
});

function sendEnvelope(socket: WebSocket, envelope: WsEnvelope): void {
  socket.send(JSON.stringify(envelope));
}

function bindClient(userId: string, ctx: ClientCtx): void {
  const set = clientsByUserId.get(userId);
  if (set) {
    set.add(ctx);
    return;
  }
  clientsByUserId.set(userId, new Set([ctx]));
}

function unbindClient(userId: string, ctx: ClientCtx): void {
  const set = clientsByUserId.get(userId);
  if (!set) return;
  set.delete(ctx);
  if (set.size === 0) {
    clientsByUserId.delete(userId);
  }
}

function emitToUser(userId: string, envelope: WsEnvelope): void {
  const targets = clientsByUserId.get(userId);
  if (!targets) return;
  for (const ctx of targets) {
    sendEnvelope(ctx.socket, envelope);
  }
}

export async function signalRealtimeRoutes(app: FastifyInstance): Promise<void> {
  app.get('/ws', { websocket: true }, (socket, request) => {
    const queryToken = (request.query as Record<string, string | undefined>)?.token;
    const headerToken = request.headers['x-session-token'];
    const token = typeof queryToken === 'string' ? queryToken : headerToken;
    if (typeof token !== 'string') {
      socket.close(4401, 'missing_token');
      return;
    }

    const session = db
      .prepare('SELECT token, user_id as userId, device_id as deviceId FROM sessions WHERE token = ?')
      .get(token) as { token: string; userId: string; deviceId: string } | undefined;

    if (!session) {
      socket.close(4401, 'invalid_token');
      return;
    }

    const ctx: ClientCtx = {
      socket,
      userId: session.userId,
      deviceId: session.deviceId
    };

    bindClient(ctx.userId, ctx);
    app.metrics.wsConnections += 1;

    sendEnvelope(socket, {
      type: 'ws:ready',
      payload: { userId: ctx.userId, deviceId: ctx.deviceId }
    });

    socket.on('close', () => {
      unbindClient(ctx.userId, ctx);
      app.metrics.wsConnections = Math.max(0, app.metrics.wsConnections - 1);
    });

    socket.on('message', (raw) => {
      let envelope: WsEnvelope;
      try {
        envelope = JSON.parse(raw.toString()) as WsEnvelope;
      } catch {
        sendEnvelope(socket, { type: 'error', payload: { reason: 'invalid_json' } });
        return;
      }

      if (envelope.type === 'signal:prekey_bundle:publish') {
        const parsed = publishSchema.safeParse(envelope.payload);
        if (!parsed.success) {
          sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'invalid_payload' } });
          return;
        }

        db.transaction(() => {
          db.prepare(
            `INSERT INTO identity_keys (device_id, public_key, registration_id)
             VALUES (?, ?, ?)
             ON CONFLICT(device_id) DO UPDATE SET
               public_key = excluded.public_key,
               registration_id = excluded.registration_id`
          ).run(ctx.deviceId, parsed.data.identityKey, parsed.data.registrationId ?? 0);

          db.prepare('DELETE FROM signed_prekeys WHERE device_id = ?').run(ctx.deviceId);
          db.prepare(
            `INSERT INTO signed_prekeys (id, device_id, key_id, public_key, signature)
             VALUES (?, ?, ?, ?, ?)`
          ).run(randomUUID(), ctx.deviceId, parsed.data.signedPreKey.keyId, parsed.data.signedPreKey.publicKey, parsed.data.signedPreKey.signature);

          if (parsed.data.kyberPreKey) {
            db.prepare('DELETE FROM kyber_prekeys WHERE device_id = ?').run(ctx.deviceId);
            db.prepare(
              `INSERT INTO kyber_prekeys (id, device_id, key_id, public_key, signature, status)
               VALUES (?, ?, ?, ?, ?, 'available')`
            ).run(
              randomUUID(),
              ctx.deviceId,
              parsed.data.kyberPreKey.keyId,
              parsed.data.kyberPreKey.publicKey,
              parsed.data.kyberPreKey.signature
            );
          }

          for (const key of parsed.data.oneTimePreKeys) {
            db.prepare(
              `INSERT OR IGNORE INTO one_time_prekeys (id, device_id, key_id, public_key, status)
               VALUES (?, ?, ?, ?, 'available')`
            ).run(randomUUID(), ctx.deviceId, key.keyId, key.publicKey);
          }
        })();

        sendEnvelope(socket, {
          type: 'signal:prekey_bundle:published',
          requestId: envelope.requestId,
          payload: { ok: true }
        });

        return;
      }

      if (envelope.type === 'signal:prekey_bundle:get') {
        const parsed = bundleGetSchema.safeParse(envelope.payload);
        if (!parsed.success) {
          sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'invalid_payload' } });
          return;
        }

        const user = db
          .prepare('SELECT id, user_code as userCode FROM users WHERE user_code = ?')
          .get(parsed.data.userCode) as { id: string; userCode: string } | undefined;

        if (!user) {
          sendEnvelope(socket, {
            type: 'signal:prekey_bundle:result',
            requestId: envelope.requestId,
            payload: { found: false }
          });
          return;
        }

        const device = db
          .prepare('SELECT id FROM devices WHERE user_id = ? ORDER BY created_at ASC LIMIT 1')
          .get(user.id) as { id: string } | undefined;

        if (!device) {
          sendEnvelope(socket, {
            type: 'signal:prekey_bundle:result',
            requestId: envelope.requestId,
            payload: { found: false }
          });
          return;
        }

        const identity = db
          .prepare('SELECT public_key as publicKey, registration_id as registrationId FROM identity_keys WHERE device_id = ?')
          .get(device.id) as
          | { publicKey: string; registrationId: number }
          | undefined;

        const signed = db
          .prepare(
            `SELECT key_id as keyId, public_key as publicKey, signature
             FROM signed_prekeys
             WHERE device_id = ?
             ORDER BY created_at DESC
             LIMIT 1`
          )
          .get(device.id) as { keyId: number; publicKey: string; signature: string } | undefined;

        const oneTime = db
          .prepare(
            `SELECT id, key_id as keyId, public_key as publicKey
             FROM one_time_prekeys
             WHERE device_id = ? AND status = 'available'
             ORDER BY created_at ASC
             LIMIT 1`
          )
          .get(device.id) as { id: string; keyId: number; publicKey: string } | undefined;

        const kyber = db
          .prepare(
            `SELECT id, key_id as keyId, public_key as publicKey, signature
             FROM kyber_prekeys
             WHERE device_id = ? AND status = 'available'
             ORDER BY created_at ASC
             LIMIT 1`
          )
          .get(device.id) as { id: string; keyId: number; publicKey: string; signature: string } | undefined;

        if (!identity || !signed) {
          sendEnvelope(socket, {
            type: 'signal:prekey_bundle:result',
            requestId: envelope.requestId,
            payload: { found: false }
          });
          return;
        }

        if (oneTime) {
          db.prepare(
            `UPDATE one_time_prekeys
             SET status = 'used', used_at = datetime('now')
             WHERE id = ?`
          ).run(oneTime.id);
        }

        if (kyber) {
          db.prepare(
            `UPDATE kyber_prekeys
             SET status = 'used', used_at = datetime('now')
             WHERE id = ?`
          ).run(kyber.id);
        }

        sendEnvelope(socket, {
          type: 'signal:prekey_bundle:result',
          requestId: envelope.requestId,
          payload: {
            found: true,
            bundle: {
              userId: user.id,
              deviceId: device.id,
              userCode: user.userCode,
              identityKey: identity.publicKey,
              registrationId: identity.registrationId,
              signedPreKey: signed,
              kyberPreKey: kyber
                ? {
                    keyId: kyber.keyId,
                    publicKey: kyber.publicKey,
                    signature: kyber.signature
                  }
                : null,
              oneTimePreKey: oneTime ? { keyId: oneTime.keyId, publicKey: oneTime.publicKey } : null
            }
          }
        });

        const available = db
          .prepare(`SELECT COUNT(*) as count FROM one_time_prekeys WHERE device_id = ? AND status = 'available'`)
          .get(device.id) as { count: number };

        if (available.count < 15) {
          emitToUser(user.id, {
            type: 'signal:prekeys:low_stock',
            payload: { deviceId: device.id, available: available.count }
          });
        }

        return;
      }

      if (envelope.type === 'signal:session:init') {
        const parsed = sessionInitSchema.safeParse(envelope.payload);
        if (!parsed.success) {
          sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'invalid_payload' } });
          return;
        }
        if (parsed.data.senderUserId !== ctx.userId) {
          sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'invalid_sender' } });
          return;
        }

        db.prepare(
          `INSERT INTO sessions_signal (id, owner_device_id, peer_device_id, session_data)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(owner_device_id, peer_device_id)
           DO UPDATE SET session_data = excluded.session_data, updated_at = datetime('now')`
        ).run(randomUUID(), ctx.deviceId, parsed.data.peerDeviceId, parsed.data.sessionData);

        const peerOwner = db
          .prepare('SELECT user_id as userId FROM devices WHERE id = ?')
          .get(parsed.data.peerDeviceId) as { userId: string } | undefined;

        if (peerOwner) {
          emitToUser(peerOwner.userId, {
            type: 'signal:session:incoming',
            payload: {
              senderUserId: ctx.userId,
              senderDeviceId: ctx.deviceId,
              sessionData: parsed.data.sessionData
            }
          });
        }

        sendEnvelope(socket, {
          type: 'signal:session:stored',
          requestId: envelope.requestId,
          payload: { ok: true }
        });

        return;
      }

      if (envelope.type === 'chat:message:send') {
        const parsed = sendMessageSchema.safeParse(envelope.payload);
        if (!parsed.success) {
          sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'invalid_payload' } });
          return;
        }

        try {
          const messageId = randomUUID();
          const conversationId = getOrCreateConversation(ctx.userId, parsed.data.receiverUserId);
          db.prepare(
            `INSERT INTO messages (id, conversation_id, sender_id, receiver_id, ciphertext, message_type)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            messageId,
            conversationId,
            ctx.userId,
            parsed.data.receiverUserId,
            parsed.data.ciphertext,
            parsed.data.messageType
          );

          const created = db
            .prepare(
              `SELECT id, conversation_id as conversationId, sender_id as senderId, receiver_id as receiverId,
                      ciphertext, message_type as messageType, created_at as createdAt
               FROM messages
               WHERE id = ?`
            )
            .get(messageId) as StoredMessage;

          app.metrics.sentMessages += 1;

          emitToUser(parsed.data.receiverUserId, {
            type: 'chat:message:recv',
            payload: created
          });

          sendEnvelope(socket, {
            type: 'chat:ack',
            requestId: envelope.requestId,
            payload: created
          });
        } catch (error) {
          app.metrics.failedMessages += 1;
          app.log.error({ error, event: 'chat.send.failed' }, 'failed to store message');
          sendEnvelope(socket, {
            type: 'error',
            requestId: envelope.requestId,
            payload: { reason: 'message_store_failed' }
          });
        }

        return;
      }

      sendEnvelope(socket, { type: 'error', requestId: envelope.requestId, payload: { reason: 'unknown_event' } });
    });
  });
}
