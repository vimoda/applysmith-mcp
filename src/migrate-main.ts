import { migrate } from './adapters/postgres/migrate.ts';

const { MIGRATION_DATABASE_URL, APP_DB_PASSWORD } = process.env;
if (!MIGRATION_DATABASE_URL || !APP_DB_PASSWORD) {
  console.error('MIGRATION_DATABASE_URL and APP_DB_PASSWORD are required');
  process.exit(1);
}
await migrate(MIGRATION_DATABASE_URL, APP_DB_PASSWORD);
console.error('migrations applied');
