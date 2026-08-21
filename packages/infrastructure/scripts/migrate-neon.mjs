import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neonConfig, Pool } from '@neondatabase/serverless';
import WebSocket from 'ws';

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.error('DATABASE_URL_REQUIRED=YES');
  process.exit(2);
}

if (neonConfig.webSocketConstructor === undefined) neonConfig.webSocketConstructor = WebSocket;
const pool = new Pool({ connectionString: databaseUrl });
const migrationDirectory = fileURLToPath(new URL('../migrations', import.meta.url));

try {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vpp_schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL
    )
  `);
  const appliedResult = await pool.query('SELECT id FROM vpp_schema_migrations');
  const applied = new Set(appliedResult.rows.map((row) => row.id));
  const files = (await readdir(migrationDirectory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(migrationDirectory, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO vpp_schema_migrations (id, applied_at) VALUES ($1, $2)', [
        file,
        new Date().toISOString(),
      ]);
      await client.query('COMMIT');
      console.log(`APPLIED_MIGRATION=${file}`);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
} finally {
  await pool.end();
}
