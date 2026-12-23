export interface DatabaseConfigCheckResult {
  mode: 'postgres' | 'pglite';
  useDatabaseUrl: boolean;
  error?: string;
}

/**
 * Validates database configuration.
 * - In production (NODE_ENV === 'production'), persistent PostgreSQL MUST be configured via
 *   either DATABASE_URL or all four of (SQL_HOST, SQL_USER, SQL_PASSWORD, SQL_DB_NAME).
 *   Never falls back to local PGlite in production.
 * - In non-production, uses PostgreSQL if configured and reachable, otherwise PGlite.
 */
export function evaluateDatabaseConfig(
  env: Record<string, string | undefined>,
  socketExists: (socketFilePath: string) => boolean
): DatabaseConfigCheckResult {
  const isProduction = env.NODE_ENV === 'production';
  const databaseUrl = env.DATABASE_URL?.trim() || '';
  const sqlHost = env.SQL_HOST?.trim() || '';
  const sqlUser = env.SQL_USER?.trim() || '';
  const sqlPassword = env.SQL_PASSWORD || '';
  const sqlDbName = env.SQL_DB_NAME?.trim() || '';

  if (databaseUrl) {
    return { mode: 'postgres', useDatabaseUrl: true };
  }

  const missing: string[] = [];
  if (!sqlHost) missing.push('SQL_HOST');
  if (!sqlUser) missing.push('SQL_USER');
  if (!sqlPassword) missing.push('SQL_PASSWORD');
  if (!sqlDbName) missing.push('SQL_DB_NAME');

  if (sqlHost) {
    const isUnixSocket = sqlHost.startsWith('/');
    const socketPath = isUnixSocket ? `${sqlHost.replace(/\/+$/, '')}/.s.PGSQL.5432` : '';
    const socketReady = !isUnixSocket || socketExists(socketPath);

    if (missing.length === 0 && socketReady) {
      return { mode: 'postgres', useDatabaseUrl: false };
    }

    if (isProduction) {
      if (missing.length > 0) {
        return {
          mode: 'postgres',
          useDatabaseUrl: false,
          error: `Production database configuration is incomplete. Missing environment variable(s): ${missing.join(', ')}. Set DATABASE_URL or all of SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME. Refusing to fall back to local PGlite in production.`,
        };
      }
      return {
        mode: 'postgres',
        useDatabaseUrl: false,
        error: `Production Cloud SQL Unix socket not found at ${socketPath}. Verify Cloud SQL Auth Proxy / Cloud Run SQL instance attachment. Refusing to fall back to local PGlite in production.`,
      };
    }

    return { mode: 'pglite', useDatabaseUrl: false };
  }

  if (isProduction) {
    return {
      mode: 'postgres',
      useDatabaseUrl: false,
      error:
        'Production database is not configured. Set DATABASE_URL or SQL_HOST, SQL_USER, SQL_PASSWORD, and SQL_DB_NAME. Refusing to fall back to local PGlite in production.',
    };
  }

  return { mode: 'pglite', useDatabaseUrl: false };
}

export function assertProductionDatabaseConfig(
  env: Record<string, string | undefined>,
  socketExists: (socketFilePath: string) => boolean
): DatabaseConfigCheckResult {
  const result = evaluateDatabaseConfig(env, socketExists);
  if (result.error) {
    throw new Error(result.error);
  }
  return result;
}
