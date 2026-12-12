import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const enabled = process.env.RUN_DB_TESTS === 'true' && Boolean(process.env.DATABASE_URL);

test('PostgreSQL enforces account and report integrity', { skip: !enabled }, async (t) => {
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
    ...(process.env.DATABASE_SSL === 'true' ? { ssl: { rejectUnauthorized: true } } : {}),
  });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const marker = randomUUID();
    const school = (await client.query('INSERT INTO schools(census,name) VALUES($1,$2) RETURNING id', [`test-${marker}`, 'Transactional test school'])).rows[0];
    const admin = (await client.query('INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$2,$3,$4) RETURNING id', [`test-${marker}`, 'Transactional test administrator', 'admin', 'test-only-hash'])).rows[0];

    async function rejected(sql, values, code) {
      await client.query('SAVEPOINT expected_failure');
      try {
        await assert.rejects(client.query(sql, values), (error) => (Array.isArray(code) ? code : [code]).includes(error.code));
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT expected_failure');
        await client.query('RELEASE SAVEPOINT expected_failure');
      }
    }

    await t.test('a teacher must be assigned to a school and roles are constrained', async () => {
      await rejected('INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$2,$3,$4)', [`teacher-${marker}`, 'Test teacher', 'teacher', 'test-only-hash'], '23514');
      await rejected('INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$2,$3,$4)', [`role-${marker}`, 'Invalid role', 'superuser', 'test-only-hash'], '23514');
    });

    const recordKey = `students:${school.id}:2026`;
    const report = (await client.query(`INSERT INTO reports(kind,school_id,author_id,period,record_key,status,data,submitted_data,submitted_at)
      VALUES('students',$1,$2,'2026',$3,'submitted',$4,$4,now()) RETURNING id`, [school.id, admin.id, recordKey, JSON.stringify({ total: 24 })])).rows[0];

    await t.test('there is only one report for a school and cycle', async () => {
      await rejected(`INSERT INTO reports(kind,school_id,author_id,period,record_key) VALUES('students',$1,$2,'2026',$3)`, [school.id, admin.id, recordKey], '23505');
    });

    await t.test('invalid report status, type, versions and JSON bodies are rejected', async () => {
      await rejected('UPDATE reports SET status=$1 WHERE id=$2', ['approved-without-review', report.id], '23514');
      await rejected('UPDATE reports SET kind=$1 WHERE id=$2', ['unknown-annex', report.id], '23514');
      await rejected('UPDATE reports SET version=0 WHERE id=$1', [report.id], '23514');
      await rejected('UPDATE reports SET data=$1 WHERE id=$2', ['[]', report.id], '23514');
    });

    await t.test('reopening keeps the last submitted snapshot for dashboard totals', async () => {
      await client.query('UPDATE reports SET status=$1,data=$2,version=version+1 WHERE id=$3', ['reopened', JSON.stringify({ total: 27 }), report.id]);
      const saved = (await client.query('SELECT data,submitted_data,version FROM reports WHERE id=$1', [report.id])).rows[0];
      assert.deepEqual(saved.data, { total: 27 });
      assert.deepEqual(saved.submitted_data, { total: 24 });
      assert.equal(saved.version, 2);
    });

    await t.test('optimistic version guards prevent a stale update from succeeding', async () => {
      const current = await client.query('UPDATE reports SET version=version+1 WHERE id=$1 AND version=$2 RETURNING version', [report.id, 2]);
      const stale = await client.query('UPDATE reports SET version=version+1 WHERE id=$1 AND version=$2 RETURNING version', [report.id, 2]);
      assert.equal(current.rowCount, 1);
      assert.equal(stale.rowCount, 0);
    });

    await t.test('revision numbers are unique and historical reports prevent school deletion', async () => {
      const params = [report.id, 1, JSON.stringify({ total: 24 }), 'submitted', admin.id];
      await client.query('INSERT INTO report_revisions(report_id,version,data,status,actor_id) VALUES($1,$2,$3,$4,$5)', params);
      await rejected('INSERT INTO report_revisions(report_id,version,data,status,actor_id) VALUES($1,$2,$3,$4,$5)', params, '23505');
      await rejected('DELETE FROM schools WHERE id=$1', [school.id], ['23503', '23001']);
    });
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
