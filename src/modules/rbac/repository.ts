import { and, eq, inArray } from "drizzle-orm";
import { db, type DbTransaction } from "../../shared/db.js";
import { roleRules, roles } from "./schema.js";

export async function listRoles() {
  return db.select().from(roles);
}

export async function findRoleByName(name: string) {
  const [role] = await db.select().from(roles).where(eq(roles.name, name)).limit(1);
  return role;
}

export async function createRole(name: string) {
  const [role] = await db.insert(roles).values({ name }).returning();
  return role;
}

export async function createRoleWithRules(tx: DbTransaction, name: string, rules: string[]) {
  const [role] = await tx.insert(roles).values({ name }).returning();
  if (rules.length > 0) {
    await tx.insert(roleRules).values(rules.map((rule) => ({ roleId: role.id, rule })));
  }
  return role;
}

export async function deleteRole(roleId: string): Promise<void> {
  await db.delete(roles).where(eq(roles.id, roleId));
}

export async function addRuleToRole(roleId: string, rule: string): Promise<void> {
  await db
    .insert(roleRules)
    .values({ roleId, rule })
    .onConflictDoNothing({ target: [roleRules.roleId, roleRules.rule] });
}

export async function removeRuleFromRole(roleId: string, rule: string): Promise<void> {
  await db.delete(roleRules).where(and(eq(roleRules.roleId, roleId), eq(roleRules.rule, rule)));
}

export async function roleHasRule(roleId: string, rule: string): Promise<boolean> {
  const [row] = await db
    .select({ id: roleRules.id })
    .from(roleRules)
    .where(and(eq(roleRules.roleId, roleId), eq(roleRules.rule, rule)))
    .limit(1);
  return Boolean(row);
}

export async function listRulesForRole(roleId: string): Promise<string[]> {
  const rows = await db.select({ rule: roleRules.rule }).from(roleRules).where(eq(roleRules.roleId, roleId));
  return rows.map((row) => row.rule);
}

export async function listRolesByNamesInTx(tx: DbTransaction, names: string[]) {
  return tx.select().from(roles).where(inArray(roles.name, names));
}

export async function deleteRolesInTx(tx: DbTransaction, roleIds: string[]): Promise<void> {
  await tx.delete(roles).where(inArray(roles.id, roleIds));
}
