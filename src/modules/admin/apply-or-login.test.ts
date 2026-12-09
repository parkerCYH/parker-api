import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./repository.js", () => ({
  findUserById: vi.fn(),
  findWhitelistEntryByEmail: vi.fn(),
  createUser: vi.fn(),
}));
vi.mock("../rbac/index.js", () => ({
  listRoles: vi.fn(),
  roleHasRule: vi.fn(),
}));
vi.mock("../auth/index.js", () => ({ exchangeLoginCode: vi.fn() }));
vi.mock("../../shared/env.js", () => ({ env: { SUPER_ADMIN_EMAILS: "Boss@Example.com, other@example.com" } }));

import { listRoles } from "../rbac/index.js";
import * as repo from "./repository.js";
import { applyOrLogin } from "./service.js";

const findUserById = vi.mocked(repo.findUserById);
const findWhitelist = vi.mocked(repo.findWhitelistEntryByEmail);
const createUser = vi.mocked(repo.createUser);

type UserRow = NonNullable<Awaited<ReturnType<typeof repo.findUserById>>>;

function userRow(overrides: Partial<UserRow> & { id: string }): UserRow {
  return {
    roleId: null,
    approvedBy: null,
    approvedAt: null,
    rejectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as UserRow;
}

describe("applyOrLogin", () => {
  beforeEach(() => {
    findUserById.mockReset();
    findWhitelist.mockReset();
    createUser.mockReset();
    vi.mocked(listRoles).mockReset();
  });

  it("approves immediately from the whitelist, using the whitelist creator as approver", async () => {
    findUserById.mockResolvedValue(undefined as never);
    findWhitelist.mockResolvedValue({ roleId: "role-v", createdBy: "admin-1" } as never);
    createUser.mockResolvedValue(userRow({ id: "p1", roleId: "role-v" }));
    const result = await applyOrLogin({ id: "p1", email: "x@example.com" });
    expect(createUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: "p1", roleId: "role-v", approvedBy: "admin-1" }),
    );
    expect(result.status).toBe("approved");
  });

  it("bootstraps an Owner for a SUPER_ADMIN_EMAILS match regardless of case", async () => {
    findUserById.mockResolvedValue(undefined as never);
    findWhitelist.mockResolvedValue(undefined as never);
    vi.mocked(listRoles).mockResolvedValue([{ id: "role-owner", name: "Owner" }] as never);
    createUser.mockResolvedValue(userRow({ id: "p2", roleId: "role-owner" }));
    const result = await applyOrLogin({ id: "p2", email: "boss@example.com" });
    expect(createUser).toHaveBeenCalledWith(expect.objectContaining({ id: "p2", roleId: "role-owner" }));
    expect(result.status).toBe("approved");
  });

  it("creates a pending application when neither whitelist nor bootstrap matches", async () => {
    findUserById.mockResolvedValue(undefined as never);
    findWhitelist.mockResolvedValue(undefined as never);
    createUser.mockResolvedValue(userRow({ id: "p3" }));
    const result = await applyOrLogin({ id: "p3", email: "nobody@example.com" });
    expect(result).toEqual({ status: "pending", userId: "p3" });
  });

  it("keeps an existing pending or rejected User without creating a new row", async () => {
    findUserById.mockResolvedValue(userRow({ id: "p4", rejectedAt: new Date() }));
    const result = await applyOrLogin({ id: "p4", email: "boss@example.com" });
    expect(createUser).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "pending", userId: "p4" });
  });
});
