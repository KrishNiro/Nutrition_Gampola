import 'dotenv/config';
import pg from 'pg';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required. Configure .env first.');
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10_000,
  ...(process.env.DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
});
const directory = fileURLToPath(new URL('../drizzle/', import.meta.url));
let client;
try {
  client = await pool.connect();
  await client.query('SELECT pg_advisory_lock($1)', [734538642]);
  await client.query(`CREATE TABLE IF NOT EXISTS app_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const files = (await readdir(directory)).filter((file) => /^\d+.*\.sql$/.test(file)).sort();
  for (const file of files) {
    const source = await readFile(path.join(directory, file), 'utf8');
    const checksum = createHash('sha256').update(source).digest('hex');
    const applied = await client.query('SELECT checksum FROM app_migrations WHERE name=$1', [file]);
    if (applied.rowCount) {
      if (applied.rows[0].checksum !== checksum) throw new Error(`Applied migration ${file} has changed. Add a new migration instead of editing it.`);
      console.log(`Already applied: ${file}`);
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(source);
      await client.query('INSERT INTO app_migrations(name, checksum) VALUES($1,$2)', [file, checksum]);
      await client.query('COMMIT');
      console.log(`Applied: ${file}`);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  console.log('Database schema is ready. No demo data or user accounts were created.');
} catch (error) {
  console.error(`Database setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (client) {
    await client.query('SELECT pg_advisory_unlock($1)', [734538642]).catch(() => {});
    client.release();
  }
  await pool.end();
}
