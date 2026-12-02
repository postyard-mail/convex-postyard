/// <reference types="vite/client" />
import { convexTest, defineTestApp } from "convex-test";
import { defineSchema, httpRouter } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Postyard } from "./client/index.js";
import { api, internal } from "./component/_generated/api.js";
import schema from "./component/schema.js";
import component from "./test.js";

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const DRAFT = { kind: "draft" as const, mailboxId: "b1", to: ["ada@example.org"], subject: "S", text: "T" };
const SEND = { ...DRAFT, kind: "send" as const };

let calls: { call: string; key: string | null; body?: unknown }[];
let answers: (Response | Error)[];
beforeEach(() => {
  calls = [];
  answers = [];
  vi.useFakeTimers();
  vi.stubEnv("POSTYARD_API_KEY", "py_live_test");
  vi.stubEnv("POSTYARD_WEBHOOK_SECRET", SECRET);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const key = new Headers(init.headers).get("idempotency-key");
    calls.push({ call: `${init.method} ${new URL(url).pathname}`, key, ...(key && { body: JSON.parse(init.body as string) }) });
    const answer = answers.shift() ?? Response.json({ id: `result-${calls.length}` });
    if (answer instanceof Error) throw answer;
    return answer;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const refusal = (status: number, code: string, headers = {}) =>
  Response.json({ error: { code, message: code, request_id: "r" } }, { status, headers });

function init() {
  const t = convexTest(schema, component.modules);
  // In steps, so that an attempt ends before the check that it did.
  const settle = () => t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(60_000));
  const enqueue = (key: string, input: typeof DRAFT | typeof SEND) => t.mutation(api.outbox.enqueue, { key, input });
  return { t, settle, enqueue, get: (id: string) => t.query(api.outbox.get, { id }) };
}

async function delivery({ id = "evt-1", secret = SECRET, age = 0, tamper = false } = {}) {
  const timestamp = String(Math.floor(Date.now() / 1000) - age);
  const body = JSON.stringify({ id, type: "message.received", created_at: "t", organization_id: "o", data: { message_id: "m1" } });
  const raw = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return {
    method: "POST",
    headers: {
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`,
    },
    body: tamper ? body.replace("m1", "m2") : body,
  };
}

test("a signed event is stored and handled once; a wrong, stale or changed one is 401", async () => {
  const handled: string[] = [];
  const app = defineTestApp({ schema: defineSchema({}), components: { postyard: component } });
  const postyard = new Postyard(app.components.postyard);
  const { internal: appInternal, createTest } = app.defineModules({
    mail: {
      onEvent: app.internalMutation({
        args: { event: v.any() },
        returns: v.null(),
        handler: async (_ctx, { event }) => {
          handled.push(event.data.message_id);
          return null;
        },
      }),
      events: app.internalQuery({ args: {}, returns: v.any(), handler: (ctx) => postyard.events(ctx) }),
    },
    http: {
      get default() {
        const http = httpRouter();
        postyard.registerRoutes(http, { onEvent: appInternal.mail.onEvent as never });
        return http;
      },
    } as never,
  } as never) as any;
  const t = createTest();
  const post = async (options = {}) => (await t.fetch("/postyard/webhook", await delivery(options))).status;
  expect(await post({ secret: "whsec_c2Vjb25kLXNlY3JldC1mb3ItdGVzdHM=" })).toBe(401);
  expect(await post({ age: 301 })).toBe(401);
  expect(await post({ age: -301 })).toBe(401);
  expect(await post({ tamper: true })).toBe(401);
  expect((await t.fetch("/postyard/webhook", { method: "POST", body: "{}" })).status).toBe(401);
  expect(await t.query(appInternal.mail.events, {})).toEqual([]);
  expect(await post()).toBe(204);
  expect(await post()).toBe(204);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(handled).toEqual(["m1"]);
  const events = await t.query(appInternal.mail.events, {});
  expect(events.map((e: { eventId: string }) => e.eventId)).toEqual(["evt-1"]);
});

test("by default it only drafts, once per key", async () => {
  const { t, enqueue, settle, get } = init();
  for (const mode of [undefined, "draft", "Send", "true"]) {
    vi.stubEnv("POSTYARD_MODE", mode);
    await expect(enqueue("s", SEND)).rejects.toThrow("draft_only");
    const reply = { kind: "reply" as const, messageId: "m1", text: "T" };
    await expect(t.mutation(api.outbox.enqueue, { key: "r", input: reply })).rejects.toThrow("draft_only");
  }
  const id = await enqueue("d", DRAFT);
  expect(await enqueue("d", DRAFT)).toBe(id);
  await settle();
  expect(await enqueue("d", DRAFT)).toBe(id);
  await settle();
  expect(calls).toEqual([{ call: "POST /v1/mailboxes/b1/drafts", key: null }]);
  expect(await get(id)).toMatchObject({ status: "done", resultId: "result-1" });
  await expect(enqueue("d", { ...DRAFT, text: "other" })).rejects.toThrow("key_reused");
  await expect(enqueue("", DRAFT)).rejects.toThrow("invalid_key");
});

test("a queued send does not go out once the mode is draft again", async () => {
  vi.stubEnv("POSTYARD_MODE", "send");
  const { enqueue, settle, get } = init();
  const id = await enqueue("s", SEND);
  vi.stubEnv("POSTYARD_MODE", "draft");
  await settle();
  expect(calls).toEqual([]);
  expect(await get(id)).toMatchObject({ status: "failed", errorCode: "draft_only" });
});

test("a send is retried with one idempotency key", async () => {
  vi.stubEnv("POSTYARD_MODE", "send");
  const { t, enqueue, settle, get } = init();
  answers = [refusal(503, "unavailable"), new TypeError("network"), refusal(409, "idempotency_in_flight")];
  const id = await enqueue("s", SEND);
  await settle();
  expect(calls.map(({ call }) => call)).toEqual(Array(4).fill("POST /v1/mailboxes/b1/messages"));
  expect(new Set(calls.map(({ key }) => key))).toEqual(new Set([`convex-${id}`]));
  expect(await get(id)).toMatchObject({ status: "done", attempts: 4 });
  answers = [refusal(403, "missing_scope")];
  const refused = await enqueue("s2", SEND);
  await settle();
  expect(await get(refused)).toMatchObject({ status: "failed", errorCode: "missing_scope", attempts: 1 });
  const interrupted = (await enqueue("s3", SEND)) as never;
  await t.mutation(internal.outbox.claim, { id: interrupted });
  await settle();
  expect(await get(interrupted)).toMatchObject({ status: "done", attempts: 2 });
});

test("a send that may have gone out ends as unknown, one that certainly did not as failed", async () => {
  vi.stubEnv("POSTYARD_MODE", "send");
  const { enqueue, settle, get } = init();
  const limited = () => refusal(429, "rate_limited", { "retry-after": "1" });
  for (const [key, first, then, status] of [
    ["exhausted", refusal(503, "unavailable"), () => refusal(503, "unavailable"), "unknown"],
    ["limited", limited(), limited, "failed"],
    ["limited after a doubt", new TypeError("network"), limited, "unknown"],
    ["refused after a doubt", refusal(503, "unavailable"), () => refusal(403, "missing_scope"), "unknown"],
  ] as const) {
    answers = [first, ...Array.from({ length: 5 }, then)];
    const id = await enqueue(key, SEND);
    await settle();
    expect(await get(id)).toMatchObject({ status });
  }
});

test("a reply goes to the sender, and is a draft when the Reply-To is someone else", async () => {
  vi.stubEnv("POSTYARD_MODE", "send");
  const { t, settle, get } = init();
  const reply = (key: string) =>
    t.mutation(api.outbox.enqueue, { key, input: { kind: "reply" as const, messageId: "m1", text: "T" } });
  const email = (reply_to: string[]) => Response.json({ message: { direction: "inbound", from: "ada@example.org", reply_to } });
  answers = [email(["Ada@example.org"])];
  const sent = await reply("a");
  await settle();
  expect(calls.map(({ call }) => call)).toEqual(["GET /v1/messages/m1", "POST /v1/messages/m1/reply"]);
  expect(calls[1]).toMatchObject({ key: `convex-${sent}`, body: { override_to: ["ada@example.org"] } });
  calls = [];
  answers = [email(["ada@example.org", "mallory@example.net"])];
  const held = await reply("b");
  await settle();
  expect(calls.map(({ call, key }) => [call, key])).toEqual([["GET /v1/messages/m1", null], ["POST /v1/messages/m1/reply-drafts", null]]);
  expect(await get(held)).toMatchObject({ status: "done", resultId: "result-2", heldBack: "reply_to" });
});

test("a lost attempt is started again, and what ended is pruned", async () => {
  const { t, enqueue, settle, get } = init();
  // Queued, but its action never ran.
  const id = await t.run(async (ctx) => {
    const id = await ctx.db.insert("outbox", { key: "lost", input: DRAFT, status: "pending", attempts: 0 });
    await ctx.scheduler.runAfter(0, internal.outbox.watch, { id, attempts: 0 });
    return id;
  });
  await settle();
  expect(await get(id)).toMatchObject({ status: "done", attempts: 1 });
  expect(await t.mutation(api.outbox.prune, { before: Date.now() + 1 })).toBe(1);
  expect(await enqueue("lost", DRAFT)).not.toBe(id);
});

test("a draft is retried only when it certainly does not exist", async () => {
  const { t, enqueue, settle, get } = init();
  answers = [refusal(429, "rate_limited", { "retry-after": "2" })];
  const limited = await enqueue("a", DRAFT);
  await settle();
  expect(await get(limited)).toMatchObject({ status: "done", attempts: 2 });
  for (const [key, answer] of [["b", refusal(503, "unavailable")], ["c", new TypeError("network")]] as const) {
    answers = [answer];
    const id = await enqueue(key, DRAFT);
    await settle();
    expect(await get(id)).toMatchObject({ status: "unknown", attempts: 1 });
  }
  const id = (await enqueue("e", DRAFT)) as never;
  await t.mutation(internal.outbox.claim, { id });
  await settle();
  expect(await get(id)).toMatchObject({ status: "unknown", errorCode: "interrupted" });
  expect(calls).toHaveLength(4);
});
