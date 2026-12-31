import { z } from 'zod';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { fileURLToPath } from 'node:url';

const settings = z.object({
  POSTGRES_HOST: z.string().trim().min(1), POSTGRES_PORT: z.coerce.number().int().min(1).max(65535),
  POSTGRES_USER: z.string().min(1), POSTGRES_PASSWORD: z.string().min(16), POSTGRES_DB: z.string().min(1),
  POSTGRES_POOL_SIZE: z.coerce.number().int().min(1).max(30).default(5),
});

export function connect(env: NodeJS.ProcessEnv) {
  const parsed = settings.safeParse(env);
  if (!parsed.success) throw new Error('Invalid database settings: ' + parsed.error.issues.map(i => i.path.join('.')).join(', '));
  const c = parsed.data;
  const pool = postgres({ host: c.POSTGRES_HOST, port: c.POSTGRES_PORT, database: c.POSTGRES_DB,
    username: c.POSTGRES_USER, password: c.POSTGRES_PASSWORD, max: c.POSTGRES_POOL_SIZE,
    connection: { statement_timeout: 10000, lock_timeout: 5000 },
    connect_timeout: 5, idle_timeout: 20, onnotice: () => {} });
  const db = drizzle(pool);
  return {
    db,
    health: async () => { await pool`select 1`; },
    migrate: () => migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) }),
    close: () => pool.end({ timeout: 5 }),
  };
}
