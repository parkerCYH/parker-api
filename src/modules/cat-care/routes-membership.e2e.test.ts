import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  CatResponse,
  newCatCarePlayer,
  cleanupCatCareRoutesData,
} from "./routes.e2e.helpers.js";

describe("cat-care routes", () => {
  let authorizedToken: string;
  beforeAll(async () => {
    const owner = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    authorizedToken = owner.accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesData({ includeShared: false });
  });

  afterAll(async () => {
    await cleanupCatCareRoutesData({ includeShared: true });
  });

  it("lets a member invite an existing Player by email, who then gains access (ticket #24)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Invite Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const invitee = await newCatCarePlayer("invitee");

    // 邀請前,對方看不到這隻貓
    const beforeRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${invitee.accessToken}` },
    });
    expect(beforeRes.status).toBe(404);

    const inviteRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: invitee.profile.email }),
    });
    expect(inviteRes.status).toBe(201);
    const invited = (await inviteRes.json()) as { id: string; email: string };
    expect(invited.email).toBe(invitee.profile.email);

    const afterRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${invitee.accessToken}` },
    });
    expect(afterRes.status).toBe(200);
  });

  it("404s inviting an email with no parker-api account", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Invite Unknown Email Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: `nobody-${randomUUID()}@example.com` }),
    });
    expect(res.status).toBe(404);
  });

  it("404s a non-member trying to invite someone into a cat", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Not Yours To Invite Into" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const outsider = await newCatCarePlayer("outsider");
    const someoneElse = await newCatCarePlayer("someone-else");

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${outsider.accessToken}`,
      },
      body: JSON.stringify({ email: someoneElse.profile.email }),
    });
    expect(res.status).toBe(404);
  });

  it("lets a member leave a cat, but 404s leaving one they don't belong to (ticket #24)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Leave Test Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const member = await newCatCarePlayer("leaving-member");
    await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: member.profile.email }),
    });

    const leaveRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(leaveRes.status).toBe(204);

    // 已經退出了,不再是 member
    const afterRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(afterRes.status).toBe(404);

    // 再退一次(已經不是 member)回 404
    const secondLeaveRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(secondLeaveRes.status).toBe(404);
  });

  it("refuses to let the last member of a chip-less cat leave (would orphan it)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Sole Member Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const res = await app.request(`/api/v1/cat-care/cats/${cat.id}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("would_orphan");
  });

  it("sets and transfers the chip-registration custodian; custodian can't leave until transferred (ticket #24)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Chip Player Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const successor = await newCatCarePlayer("chip-successor");
    await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: successor.profile.email }),
    });

    // 還不是成員的人不能被設成晶片責任人
    const nonMember = await newCatCarePlayer("chip-non-member");
    const rejectedRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/chip-player`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: nonMember.profile.email }),
    });
    expect(rejectedRes.status).toBe(409);

    // 設定 authorizedToken 的 player 為晶片責任人
    const setRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/chip-player`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: AUTHORIZED_PROFILE.email }),
    });
    expect(setRes.status).toBe(200);
    const cat1 = (await setRes.json()) as CatResponse;
    expect(cat1.chipPlayerId).toBeTruthy();

    // 責任人本人不能直接退出
    const blockedLeaveRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(blockedLeaveRes.status).toBe(409);
    const blockedBody = (await blockedLeaveRes.json()) as { error: string };
    expect(blockedBody.error).toBe("chip_holder");

    // 轉移給另一位既有成員
    const transferRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/chip-player`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: successor.profile.email }),
    });
    expect(transferRes.status).toBe(200);

    // 轉移之後,原本的責任人可以退出了(即使退到只剩責任人一人也允許)
    const leaveAfterTransferRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(leaveAfterTransferRes.status).toBe(204);
  });

  it("lists cat_players members, and 404s for a non-member (ticket #25)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Members List Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;

    const coCaretaker = await newCatCarePlayer("co-caretaker");
    await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: coCaretaker.profile.email }),
    });

    const listRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    expect(listRes.status).toBe(200);
    const members = (await listRes.json()) as Array<{ id: string; email: string }>;
    expect(members.some((m) => m.email === AUTHORIZED_PROFILE.email)).toBe(true);
    expect(members.some((m) => m.email === coCaretaker.profile.email)).toBe(true);

    const outsider = await newCatCarePlayer("members-outsider");
    const forbiddenRes = await app.request(`/api/v1/cat-care/cats/${cat.id}/players`, {
      headers: { authorization: `Bearer ${outsider.accessToken}` },
    });
    expect(forbiddenRes.status).toBe(404);
  });

  it("returns chipPlayerId in GET /cats and GET /cats/{catId} before and after it's set (ticket #25)", async () => {
    const createRes = await app.request("/api/v1/cat-care/cats", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ name: "Chip Field Visibility Cat" }),
    });
    const cat = (await createRes.json()) as CatResponse;
    expect(cat.chipPlayerId ?? null).toBeNull();

    const getBeforeRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const beforeCat = (await getBeforeRes.json()) as CatResponse;
    expect(beforeCat.chipPlayerId ?? null).toBeNull();

    const listBeforeRes = await app.request("/api/v1/cat-care/cats", {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const listBefore = (await listBeforeRes.json()) as CatResponse[];
    expect(listBefore.find((c) => c.id === cat.id)?.chipPlayerId ?? null).toBeNull();

    await app.request(`/api/v1/cat-care/cats/${cat.id}/chip-player`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${authorizedToken}`,
      },
      body: JSON.stringify({ email: AUTHORIZED_PROFILE.email }),
    });

    const getAfterRes = await app.request(`/api/v1/cat-care/cats/${cat.id}`, {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const afterCat = (await getAfterRes.json()) as CatResponse;
    expect(afterCat.chipPlayerId).toBeTruthy();

    const listAfterRes = await app.request("/api/v1/cat-care/cats", {
      headers: { authorization: `Bearer ${authorizedToken}` },
    });
    const listAfter = (await listAfterRes.json()) as CatResponse[];
    expect(listAfter.find((c) => c.id === cat.id)?.chipPlayerId).toBeTruthy();
  });
});
