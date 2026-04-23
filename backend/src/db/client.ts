import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { schemaSql } from './schema.js';

const dbPath = path.resolve(process.cwd(), '..', 'data', 'chat.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.exec(schemaSql);

// Lightweight migration path for databases created before registration_id existed.
const hasRegistrationId = db
  .prepare(`SELECT 1 as found FROM pragma_table_info('identity_keys') WHERE name = 'registration_id' LIMIT 1`)
  .get() as { found: number } | undefined;

if (!hasRegistrationId) {
  db.exec(`ALTER TABLE identity_keys ADD COLUMN registration_id INTEGER NOT NULL DEFAULT 0;`);
}
