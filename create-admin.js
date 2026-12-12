import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { db, pool } from '../src/db/index.js';
import { users, auditLog } from '../src/db/schema.js';

const username = (process.argv[2] || 'admin').trim().toLowerCase();
const displayName = (process.argv[3] || 'Zonal Administrator').trim();
const password = process.env.ADMIN_PASSWORD || '';

try {
  if (!/^[a-z0-9._-]{3,50}$/.test(username)) throw new Error('Username must contain 3–50 lowercase letters, numbers, dots, underscores or hyphens.');
  if (displayName.length < 2 || displayName.length > 120) throw new Error('Display name must contain 2–120 characters.');
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) throw new Error('Set ADMIN_PASSWORD to a password of at least 12 characters and no more than 72 UTF-8 bytes; do not pass it as a command-line argument.');
  const passwordHash = await bcrypt.hash(password, 12);
  await db.transaction(async (tx) => {
    const [account] = await tx.insert(users).values({ username, displayName, passwordHash, role: 'admin' }).returning({ id: users.id });
    await tx.insert(auditLog).values({ actorId: account.id, action: 'administrator.created', entityType: 'user', entityId: account.id, detail: { source: 'setup-command' } });
  });
  console.log(`Administrator '${username}' created. The password was not written to logs.`);
} catch (error) {
  console.error(error.code === '23505' || error.cause?.code === '23505' ? 'That username already exists; this command will not overwrite its credentials.' : `Administrator setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
