import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  addRuleToRole,
  createRole,
  deleteRole,
  listRoles,
  listRulesForRole,
  removeRuleFromRole,
  roleHasRule,
} from "./index.js";
import { runMigrationFile } from "./testing.js";

const createdRoleIds: string[] = [];

async function createTrackedRole(name: string) {
  const role = await createRole(name);
  createdRoleIds.push(role.id);
  return role;
}

describe("rbac", () => {
  afterAll(async () => {
    for (const id of createdRoleIds) await deleteRole(id);
  });

  it("creates a Role and lists it", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);

    const roles = await listRoles();
    expect(roles.some((r) => r.id === role.id)).toBe(true);
  });

  it("addRuleToRole grants the rule, removeRuleFromRole revokes it", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);

    expect(await roleHasRule(role.id, "some.resource.action")).toBe(false);

    await addRuleToRole(role.id, "some.resource.action");
    expect(await roleHasRule(role.id, "some.resource.action")).toBe(true);

    await removeRuleFromRole(role.id, "some.resource.action");
    expect(await roleHasRule(role.id, "some.resource.action")).toBe(false);
  });

  it("roleHasRule is false for a rule the Role was never given", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);
    expect(await roleHasRule(role.id, "never.granted.rule")).toBe(false);
  });

  it("roleHasRule is false for a Role that doesn't exist", async () => {
    expect(await roleHasRule(randomUUID(), "any.rule.here")).toBe(false);
  });

  it("addRuleToRole is idempotent (same role+rule twice doesn't error)", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);

    await addRuleToRole(role.id, "dup.rule.check");
    await addRuleToRole(role.id, "dup.rule.check");

    expect(await roleHasRule(role.id, "dup.rule.check")).toBe(true);
  });

  it("deleteRole removes the Role and cascades its rules", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);
    await addRuleToRole(role.id, "some.resource.action");

    await deleteRole(role.id);

    const roles = await listRoles();
    expect(roles.some((r) => r.id === role.id)).toBe(false);
    expect(await roleHasRule(role.id, "some.resource.action")).toBe(false);
  });

  it("preserved the existing SuperAdmin/Viewer Roles and rules migrated from admin (ADR-0007)", async () => {
    const roles = await listRoles();
    const names = roles.map((r) => r.name);

    expect(names).toContain("SuperAdmin");
    expect(names).toContain("Viewer");

    const viewer = roles.find((r) => r.name === "Viewer");
    expect(viewer).toBeDefined();
    expect(await listRulesForRole(viewer!.id)).toEqual(["admin.users.view"]);
  });

  it("移除 admin.catCare.viewAll 的 migration 清掉任何 Role 上的這條,其他 Rule 不動", async () => {
    const role = await createTrackedRole(`Test-${randomUUID()}`);
    await addRuleToRole(role.id, "admin.catCare.viewAll");
    await addRuleToRole(role.id, "admin.users.view");

    await runMigrationFile("0024_remove_admin_cat_care_view_all.sql");

    expect(await listRulesForRole(role.id)).toEqual(["admin.users.view"]);
  });

  it("跑完 migration,Owner、SuperAdmin、Viewer 都沒有 admin.catCare.viewAll,其他 Rule 不變", async () => {
    const builtIn = (await listRoles()).filter((r) => ["Owner", "SuperAdmin", "Viewer"].includes(r.name));
    expect(builtIn.map((r) => r.name).sort()).toEqual(["Owner", "SuperAdmin", "Viewer"]);
    const snapshot = () =>
      Promise.all(builtIn.map(async (r) => [r.name, (await listRulesForRole(r.id)).sort()] as const));
    const migrated = await snapshot();
    for (const [, rules] of migrated) expect(rules).not.toContain("admin.catCare.viewAll");

    for (const role of builtIn) await addRuleToRole(role.id, "admin.catCare.viewAll");
    await runMigrationFile("0024_remove_admin_cat_care_view_all.sql");

    expect(await snapshot()).toEqual(migrated);
  });
});
