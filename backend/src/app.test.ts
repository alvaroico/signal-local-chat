import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { db } from './db/client.js';

beforeEach(() => {
  db.exec('DELETE FROM messages;');
  db.exec('DELETE FROM conversations;');
  db.exec('DELETE FROM contacts;');
  db.exec('DELETE FROM one_time_prekeys;');
  db.exec('DELETE FROM kyber_prekeys;');
  db.exec('DELETE FROM signed_prekeys;');
  db.exec('DELETE FROM identity_keys;');
  db.exec('DELETE FROM sessions_signal;');
  db.exec('DELETE FROM key_backups;');
  db.exec('DELETE FROM user_security;');
  db.exec('DELETE FROM sessions;');
  db.exec('DELETE FROM devices;');
  db.exec('DELETE FROM users;');
});

describe('profile flow', () => {
  it('creates profile and loads me', async () => {
    const app = buildApp();
    await app.ready();

    const create = await app.inject({
      method: 'POST',
      url: '/api/profile/init',
      payload: {
        nickname: 'alice',
        deviceLabel: 'browser'
      }
    });

    expect(create.statusCode).toBe(200);
    const payload = create.json();
    expect(payload.user.userCode).toHaveLength(8);

    const me = await app.inject({
      method: 'GET',
      url: '/api/profile/me',
      headers: {
        'x-session-token': payload.sessionToken
      }
    });

    expect(me.statusCode).toBe(200);
    expect(me.json().nickname).toBe('alice');

    await app.close();
  });
});
