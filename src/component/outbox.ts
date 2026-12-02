import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { internalAction, internalMutation, mutation, type MutationCtx, query } from "./_generated/server.js";
import { deliver as callPostyard, mayWrite, notAllowed, recipients, sends } from "./postyard.js";
import { entry, heldBack, input, type OutboxInput, outcome } from "./validators.js";

const MAX_ATTEMPTS = 6;
/** Longer than the calls of an attempt take: whoever still runs by then was interrupted. */
const INTERRUPTED_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MAX_PRUNED = 200;

/**
 * Queues a draft or a send. The same key with the same content is the first entry again, also after
 * it is done or failed; with other content it is refused. Returns the entry's id.
 */
export const enqueue = mutation({
  args: { key: v.string(), input },
  returns: v.string(),
  handler: async (ctx, { key, input }) => {
    if (key.length === 0 || key.length > 255) throw new ConvexError({ code: "invalid_key", message: "The key must be 1 to 255 characters" });
    if (!mayWrite(input.kind)) throw new ConvexError(notAllowed);
    const known = await ctx.db
      .query("outbox")
      .withIndex("key", (q) => q.eq("key", key))
      .first();
    if (known) {
      if (fingerprint(known.input) === fingerprint(input)) return known._id;
      throw new ConvexError({ code: "key_reused", message: "The key was used with other content" });
    }
    const id = await ctx.db.insert("outbox", { key, input, status: "pending", attempts: 0 });
    await schedule(ctx, id, 0, 0);
    return id;
  },
});

export const get = query({
  args: { id: v.string() },
  returns: v.union(entry, v.null()),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("outbox", args.id);
    const found = id && (await ctx.db.get(id));
    if (!found) return null;
    const { _id, _creationTime, uncertain: _, ...fields } = found;
    return fields;
  },
});

/**
 * Deletes entries made before `before` (milliseconds) that ended, at most 200 at a time, and returns
 * how many. Their keys are free again: what is enqueued with one of them is done a second time.
 */
export const prune = mutation({
  args: { before: v.number() },
  returns: v.number(),
  handler: async (ctx, { before }) => {
    let pruned = 0;
    for (const status of ["done", "failed", "unknown"] as const) {
      const old = await ctx.db
        .query("outbox")
        .withIndex("status", (q) => q.eq("status", status).lt("_creationTime", before))
        .take(MAX_PRUNED - pruned);
      for (const { _id } of old) await ctx.db.delete(_id);
      pruned += old.length;
    }
    return pruned;
  },
});

/** Convex runs a scheduled action at most once, so a mutation, which runs exactly once, looks after it. */
async function schedule(ctx: MutationCtx, id: Id<"outbox">, attempts: number, waitMs: number): Promise<void> {
  await ctx.scheduler.runAfter(waitMs, internal.outbox.deliver, { id });
  await ctx.scheduler.runAfter(waitMs + INTERRUPTED_MS, internal.outbox.watch, { id, attempts });
}

type Job = { input: OutboxInput; attempt: number; heldBack?: "reply_to" | undefined };

export const deliver = internalAction({
  args: { id: v.id("outbox") },
  returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const job: Job | null = await ctx.runMutation(internal.outbox.claim, { id });
    if (!job) return null;
    const { input, attempt } = job;
    const planned = await recipients(input, job.heldBack !== undefined);
    // Remembered before the draft is made: a draft is not repeated like a send.
    if ("heldBack" in planned && !job.heldBack) await ctx.runMutation(internal.outbox.holdBack, { id, attempt, heldBack: planned.heldBack });
    const result = "status" in planned ? planned : await callPostyard(input, id, planned);
    await ctx.runMutation(internal.outbox.finish, { id, attempt, ...result });
    return null;
  },
});

export const claim = internalMutation({
  args: { id: v.id("outbox") },
  returns: v.union(v.object({ input, attempt: v.number(), heldBack: v.optional(heldBack) }), v.null()),
  handler: async (ctx, { id }) => {
    const found = await ctx.db.get(id);
    if (found?.status !== "pending") return null;
    const attempt = found.attempts + 1;
    await ctx.db.patch(id, { status: "running", attempts: attempt });
    await ctx.scheduler.runAfter(INTERRUPTED_MS, internal.outbox.watch, { id, attempts: attempt });
    return { input: found.input, attempt, heldBack: found.heldBack };
  },
});

export const holdBack = internalMutation({
  args: { id: v.id("outbox"), attempt: v.number(), heldBack },
  returns: v.null(),
  handler: async (ctx, { id, attempt, heldBack }) => {
    const found = await ctx.db.get(id);
    // Too late: the watchdog took over.
    if (found?.status !== "running" || found.attempts !== attempt) throw new Error("The attempt was given up");
    await ctx.db.patch(id, { heldBack });
    return null;
  },
});

export const finish = internalMutation({
  args: {
    id: v.id("outbox"),
    attempt: v.number(),
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("failed"), v.literal("unknown")),
    uncertain: v.optional(v.boolean()),
    waitMs: v.optional(v.number()),
    ...outcome,
  },
  returns: v.null(),
  handler: async (ctx, { id, attempt, status, waitMs, resultId, errorCode, errorMessage, ...args }) => {
    const found = await ctx.db.get(id);
    if (found?.status !== "running" || found.attempts !== attempt) return null;
    const uncertain = found.uncertain === true || args.uncertain === true;
    const again = status === "pending" && attempt < MAX_ATTEMPTS;
    const ended = status === "pending" ? "failed" : status;
    const last = ended === "failed" ? failedOr(uncertain) : ended;
    await ctx.db.patch(id, { status: again ? "pending" : last, uncertain, resultId, errorCode, errorMessage });
    if (again) await schedule(ctx, id, attempt, waitMs ?? 5_000 * 2 ** attempt);
    return null;
  },
});

/** Goes on with an entry whose attempt was lost, before it started or while it ran. */
export const watch = internalMutation({
  args: { id: v.id("outbox"), attempts: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, attempts }) => {
    const found = await ctx.db.get(id);
    if (!found || found.attempts !== attempts) return null;
    if (found.status === "running") {
      // Only a send has an idempotency key at Postyard: a draft that was interrupted may exist already.
      const repeatable = sends(found.input.kind) && found.heldBack === undefined && attempts < MAX_ATTEMPTS;
      const errorMessage = "Interrupted before an answer came";
      const status = repeatable ? "pending" : "unknown";
      await ctx.db.patch(id, { status, uncertain: true, errorCode: "interrupted", errorMessage });
      if (repeatable) await schedule(ctx, id, attempts, 0);
    } else if (found.status === "pending") {
      if (Date.now() - found._creationTime < DAY_MS) await schedule(ctx, id, attempts, 0);
      else await ctx.db.patch(id, { status: failedOr(found.uncertain === true), errorCode: "not_started", errorMessage: "Not started within a day" });
    }
    return null;
  },
});

/** `failed` promises that nothing was sent: not when one attempt may have been. */
function failedOr(uncertain: boolean) {
  return uncertain ? "unknown" : "failed";
}

function fingerprint(value: OutboxInput): string {
  return JSON.stringify(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}
