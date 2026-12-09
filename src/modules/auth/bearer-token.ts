const BEARER_PREFIX = "Bearer ";

export function readBearerToken(header: string | undefined): string | undefined {
  if (!header?.startsWith(BEARER_PREFIX)) return undefined;
  const token = header.slice(BEARER_PREFIX.length);
  return token === "" ? undefined : token;
}
