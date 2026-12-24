import pg from 'pg';

/** A database whose role is not a superuser, so row-level security applies; the Postgres tests run only with it. */
export const TEST_DATABASE_URL = process.env.CI_TEST_DATABASE_URL ?? '';

/** The test database seen through a schema of its own, emptied: test files run side by side without sharing tables. */
export async function freshSchema(name: string): Promise<string> {
  const c = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await c.connect();
  try {
    await c.query(`drop schema if exists ${name} cascade`);
    await c.query(`create schema ${name}`);
  } finally {
    await c.end();
  }
  const url = new URL(TEST_DATABASE_URL);
  url.searchParams.set('options', `-c search_path=${name}`);
  return url.toString();
}

export async function dropSchema(name: string) {
  const c = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await c.connect();
  await c.query(`drop schema if exists ${name} cascade`);
  await c.end();
}
