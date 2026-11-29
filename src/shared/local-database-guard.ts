import pg from "pg";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export const LOCAL_DATABASE_NAME = "parker_api";

export class DatabaseGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatabaseGuardError";
  }
}

export function assertLocalParkerApiDatabase(connectionString: string | undefined): void {
  if (!connectionString) {
    throw new DatabaseGuardError("DATABASE_URL is not set");
  }

  let host: string | undefined;
  let databaseName: string | undefined;
  try {
    const client = new pg.Client({ connectionString });
    host = client.host;
    databaseName = client.database;
  } catch {
    throw new DatabaseGuardError("DATABASE_URL is not a valid URL");
  }

  if (!host || !LOCAL_HOSTS.has(host)) {
    throw new DatabaseGuardError(
      `Refusing to write: host "${host}" is not a local host (localhost, 127.0.0.1, ::1)`,
    );
  }

  if (databaseName !== LOCAL_DATABASE_NAME) {
    throw new DatabaseGuardError(
      `Refusing to write: database "${databaseName}" is not "${LOCAL_DATABASE_NAME}"`,
    );
  }
}
