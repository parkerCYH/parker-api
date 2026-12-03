import { eq } from "drizzle-orm";
import { db } from "../../shared/db.js";
import { players } from "./schema.js";

export async function findPlayerRowById(id: string) {
  const [row] = await db.select().from(players).where(eq(players.id, id));
  return row;
}

export async function findPlayerRowsByEmail(email: string) {
  return db.select().from(players).where(eq(players.email, email));
}
