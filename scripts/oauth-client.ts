import { registerOAuthClient, rotateOAuthClientSecret, setOAuthClientRedirectUris } from "../src/modules/auth/index.js";

const USAGE = [
  "pnpm oauth-client create <name> <redirectUri> [redirectUri...]",
  "pnpm oauth-client set-redirects <clientId> <redirectUri> [redirectUri...]",
  "pnpm oauth-client rotate-secret <clientId>",
].join("\n");

async function run([command, target, ...redirectUris]: string[]): Promise<string | undefined> {
  if (!target || !redirectUris.every((uri) => URL.canParse(uri))) return undefined;
  if (command === "create" && redirectUris.length > 0) {
    const { clientId, clientSecret } = await registerOAuthClient({ name: target, redirectUris });
    return `client_id: ${clientId}\nclient_secret: ${clientSecret}`;
  }
  if (command === "set-redirects" && redirectUris.length > 0) {
    return (await setOAuthClientRedirectUris(target, redirectUris)) ? "redirect URIs updated" : "unknown client_id";
  }
  if (command === "rotate-secret") {
    const clientSecret = await rotateOAuthClientSecret(target);
    return clientSecret ? `client_secret: ${clientSecret}` : "unknown client_id";
  }
  return undefined;
}

const output = await run(process.argv.slice(2));
console.log(output ?? USAGE);
process.exit(output && output !== "unknown client_id" ? 0 : 1);
