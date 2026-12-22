import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import app from "../../app.js";
import { env } from "../../shared/env.js";
import {
  CAT_CARE_REFERER,
  AUTHORIZED_PROFILE,
  loginPlayer,
  CatResponse,
  newCatCarePlayer,
  cleanupCatCareRoutesAfterEach,
  cleanupCatCareRoutesAfterAll,
} from "./routes.e2e.helpers.js";
import { cleanupCatCareRows } from "./testing.js";

describe("cat-care routes", () => {
  let authorizedToken: string;
  beforeAll(async () => {
    const owner = await loginPlayer(AUTHORIZED_PROFILE, CAT_CARE_REFERER, "catCare.access");
    authorizedToken = owner.accessToken;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await cleanupCatCareRoutesAfterEach();
  });

  afterAll(async () => {
    await cleanupCatCareRoutesAfterAll();
  });

  describe("chat (票 24)", () => {
    interface ChatCall {
      sharedKey: string | null;
      messages: Array<{ role: string; content: string }>;
      catCareData: { cat: { name: string } };
    }

    async function createCat(name: string): Promise<CatResponse> {
      const res = await app.request("/api/v1/cat-care/cats", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${authorizedToken}` },
        body: JSON.stringify({ name }),
      });
      return res.json() as Promise<CatResponse>;
    }

    async function createBloodworkRecord(catId: string, glu: number): Promise<{ id: string }> {
      const res = await app.request(`/api/v1/cat-care/cats/${catId}/bloodwork-records`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${authorizedToken}` },
        body: JSON.stringify({ glu }),
      });
      return res.json() as Promise<{ id: string }>;
    }

    interface ConversationResponse {
      id: string;
      catId: string;
      createdBy: string;
      createdAt: string;
    }

    function createConversation(catId: string, token: string) {
      return app.request(`/api/v1/cat-care/cats/${catId}/conversations`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
    }

    function listConversations(catId: string, token: string) {
      return app.request(`/api/v1/cat-care/cats/${catId}/conversations`, {
        headers: { authorization: `Bearer ${token}` },
      });
    }

    function sendMessage(catId: string, conversationId: string, content: string, token: string) {
      return app.request(`/api/v1/cat-care/cats/${catId}/conversations/${conversationId}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ content }),
      });
    }

    interface MessageResponse {
      id: string;
      conversationId: string;
      role: "user" | "assistant";
      content: string;
      createdAt: string;
    }

    function listMessages(catId: string, conversationId: string, token: string) {
      return app.request(`/api/v1/cat-care/cats/${catId}/conversations/${conversationId}/messages`, {
        headers: { authorization: `Bearer ${token}` },
      });
    }

    function stubEveChatFetch(behavior: "accept" | "reject", chunks: string[] = ["Hello", " world"]): ChatCall[] {
      const calls: ChatCall[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (!url.endsWith("/chat")) {
            throw new Error(`unexpected fetch to ${url}`);
          }

          const headers = init?.headers as Record<string, string> | undefined;
          const body = JSON.parse(String(init?.body)) as {
            catCareData: { cat: { name: string } };
            messages: Array<{ role: string; content: string }>;
          };
          calls.push({
            sharedKey: headers?.["x-parker-to-eve-key"] ?? null,
            messages: body.messages,
            catCareData: body.catCareData,
          });

          if (behavior === "reject") {
            return new Response("bad gateway", { status: 502 });
          }

          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
              controller.close();
            },
          });
          return new Response(stream, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        }),
      );
      return calls;
    }

    it("creates a conversation belonging to the cat and the caller", async () => {
      const cat = await createCat("Chat Cat");

      const res = await createConversation(cat.id, authorizedToken);
      expect(res.status).toBe(201);
      const conversation = (await res.json()) as ConversationResponse;
      expect(conversation.catId).toBe(cat.id);
      expect(conversation.id).toBeTruthy();
    });

    it("lists a cat's conversations, newest first", async () => {
      const cat = await createCat("Chat List Cat");
      const first = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      const second = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;

      const res = await listConversations(cat.id, authorizedToken);
      expect(res.status).toBe(200);
      const list = (await res.json()) as ConversationResponse[];
      expect(list.map((c) => c.id)).toEqual([second.id, first.id]);
    });

    it("404s for a cat the caller is not a member of", async () => {
      const cat = await createCat("Chat Not Member Cat");
      const otherMember = await newCatCarePlayer("chat-not-member");

      expect((await createConversation(cat.id, otherMember.accessToken)).status).toBe(404);
      expect((await listConversations(cat.id, otherMember.accessToken)).status).toBe(404);
    });

    it("streams eve's reply back chunk by chunk and forwards the shared key + cat-care data", async () => {
      const cat = await createCat("Chat Stream Cat");
      await createBloodworkRecord(cat.id, 105.5);
      await app.request(`/api/v1/cat-care/cats/${cat.id}/vomit-records`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${authorizedToken}` },
        body: JSON.stringify({ vomitType: "bile", notes: "before breakfast" }),
      });
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      const calls = stubEveChatFetch("accept", ["Hello", " world"]);

      const res = await sendMessage(cat.id, conversation.id, "How is my cat doing?", authorizedToken);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("Hello world");

      expect(calls).toHaveLength(1);
      expect(calls[0].sharedKey).toBe(env.PARKER_TO_EVE_KEY);
      expect(calls[0].catCareData.cat.name).toBe("Chat Stream Cat");
      const sent = calls[0].catCareData as unknown as { vomitRecords: Array<Record<string, unknown>> };
      expect(sent.vomitRecords).toHaveLength(1);
      expect(sent.vomitRecords[0]).toMatchObject({ vomitType: "bile", notes: "before breakfast" });
      for (const key of ["id", "catId", "recordedBy"]) expect(sent.vomitRecords[0]).not.toHaveProperty(key);
      expect(calls[0].messages).toEqual([{ role: "user", content: "How is my cat doing?" }]);
    });

    it("sends eve every vomit record of this cat and none from another cat", async () => {
      const cat = await createCat("Chat Vomit Cat");
      const other = await createCat("Chat Other Vomit Cat");
      const addVomit = (catId: string, body: Record<string, unknown>) =>
        app.request(`/api/v1/cat-care/cats/${catId}/vomit-records`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${authorizedToken}` },
          body: JSON.stringify(body),
        });
      await addVomit(cat.id, { vomitType: "food", recordedAt: "2020-01-01T00:00:00.000Z" });
      await addVomit(cat.id, { vomitType: "other", vomitTypeOther: "grass" });
      await addVomit(other.id, { vomitType: "bloody" });
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      const calls = stubEveChatFetch("accept");

      await (await sendMessage(cat.id, conversation.id, "Any vomiting?", authorizedToken)).text();

      const sent = calls[0]!.catCareData as unknown as { vomitRecords: Array<Record<string, unknown>> };
      expect(sent.vomitRecords.map((record) => record.vomitType)).toEqual(["other", "food"]);
      expect(sent.vomitRecords[0]).toMatchObject({ vomitTypeOther: "grass" });
      for (const record of sent.vomitRecords) {
        for (const key of ["id", "catId", "recordedBy"]) expect(record).not.toHaveProperty(key);
      }
    });

    it("persists the user + assistant messages and resends full history on the next turn", async () => {
      const cat = await createCat("Chat History Cat");
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;

      stubEveChatFetch("accept", ["First", " reply"]);
      const firstRes = await sendMessage(cat.id, conversation.id, "First question", authorizedToken);
      await firstRes.text();

      const calls = stubEveChatFetch("accept", ["Second reply"]);
      const res = await sendMessage(cat.id, conversation.id, "Second question", authorizedToken);
      expect(await res.text()).toBe("Second reply");

      expect(calls[0].messages).toEqual([
        { role: "user", content: "First question" },
        { role: "assistant", content: "First reply" },
        { role: "user", content: "Second question" },
      ]);
    });

    it("finishes the reply stream without error when the cat is deleted before the stream ends", async () => {
      const cat = await createCat("Chat Deleted Mid Stream Cat");
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      const release: { controller?: ReadableStreamDefaultController<Uint8Array> } = {};
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              release.controller = controller;
              controller.enqueue(new TextEncoder().encode("Hello"));
            },
          });
          return new Response(stream, { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
        }),
      );

      const res = await sendMessage(cat.id, conversation.id, "hi", authorizedToken);
      expect(res.status).toBe(200);
      await cleanupCatCareRows({ catIds: [cat.id], playerIds: [] });
      release.controller!.close();

      await expect(res.text()).resolves.toBe("Hello");
    });

    it("404s when the conversation does not belong to this cat", async () => {
      const cat = await createCat("Chat Cat A");
      const otherCat = await createCat("Chat Cat B");
      const conversation = (await (await createConversation(otherCat.id, authorizedToken)).json()) as ConversationResponse;

      const res = await sendMessage(cat.id, conversation.id, "hi", authorizedToken);
      expect(res.status).toBe(404);
    });

    it("returns 502 when eve does not accept the chat request", async () => {
      const cat = await createCat("Chat Reject Cat");
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      stubEveChatFetch("reject");

      const res = await sendMessage(cat.id, conversation.id, "hi", authorizedToken);
      expect(res.status).toBe(502);
    });

    it("lists a conversation's messages oldest first (票 25:重開對話串復原歷史)", async () => {
      const cat = await createCat("Chat History List Cat");
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;

      stubEveChatFetch("accept", ["Hi", " there"]);
      await (await sendMessage(cat.id, conversation.id, "First question", authorizedToken)).text();

      const res = await listMessages(cat.id, conversation.id, authorizedToken);
      expect(res.status).toBe(200);
      const messages = (await res.json()) as MessageResponse[];
      expect(messages.map((m) => ({ role: m.role, content: m.content }))).toEqual([
        { role: "user", content: "First question" },
        { role: "assistant", content: "Hi there" },
      ]);
      expect(messages[0].conversationId).toBe(conversation.id);
    });

    it("404s listing messages for a cat the caller is not a member of", async () => {
      const cat = await createCat("Chat History Not Member Cat");
      const conversation = (await (await createConversation(cat.id, authorizedToken)).json()) as ConversationResponse;
      const otherMember = await newCatCarePlayer("chat-history-not-member");

      const res = await listMessages(cat.id, conversation.id, otherMember.accessToken);
      expect(res.status).toBe(404);
    });

    it("404s listing messages when the conversation does not belong to this cat", async () => {
      const cat = await createCat("Chat History Cat A");
      const otherCat = await createCat("Chat History Cat B");
      const conversation = (await (await createConversation(otherCat.id, authorizedToken)).json()) as ConversationResponse;

      const res = await listMessages(cat.id, conversation.id, authorizedToken);
      expect(res.status).toBe(404);
    });
  });
});
