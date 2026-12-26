import * as repo from "./repository.js";

export async function createVerifiedPlayer(input: { id?: string; email: string; name: string }) {
  return repo.createPlayer({ id: input.id, email: input.email, name: input.name, emailVerified: true });
}

export async function getPlayerProfile(playerId: string) {
  const player = await repo.findPlayerById(playerId);
  if (!player) return undefined;
  return { id: player.id, email: player.email, name: player.name, avatarUrl: player.avatarUrl };
}
