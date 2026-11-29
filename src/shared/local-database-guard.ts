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

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new DatabaseGuardError("DATABASE_URL is not a valid URL");
  }

  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new DatabaseGuardError(
      `Refusing to write: host "${url.hostname}" is not a local host (localhost, 127.0.0.1, ::1)`,
    );
  }

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (databaseName !== LOCAL_DATABASE_NAME) {
    throw new DatabaseGuardError(
      `Refusing to write: database "${databaseName}" is not "${LOCAL_DATABASE_NAME}"`,
    );
  }
}
