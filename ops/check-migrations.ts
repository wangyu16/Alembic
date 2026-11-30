/**
 * The deploy scripts' migration guard (apps/backup/src/migration-guard.ts): refuses unless every file in
 * supabase/migrations is recorded in the target database. Called by migration_guard in ops/testing/guard.sh and
 * ops/production/guard.sh, after the env file is loaded; the address is read from the variable --address-from names.
 *
 *   ../../node_modules/.bin/tsx ../../ops/check-migrations.ts --migrations <dir> --address-from DATABASE_URL_POOLER \
 *     --target testing|production [--allow NNNN[,NNNN]]
 */
import { main } from "../apps/backup/src/migration-guard";

void main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; });
