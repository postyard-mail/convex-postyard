import type { FunctionHandle } from "convex/server";
import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { event } from "./validators.js";

const MAX_LIMIT = 200;

/**
 * Stores a verified event once, and then schedules `onEvent` once. Both happen in one transaction, so
 * a repeated delivery does neither again. Returns whether the event is new.
 */
export const record = mutation({
  args: { event, onEvent: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { event, onEvent }) => {
    const known = await ctx.db
      .query("events")
      .withIndex("eventId", (q) => q.eq("eventId", event.eventId))
      .first();
    if (known) return false;
    await ctx.db.insert("events", event);
    if (onEvent) {
      const handle = onEvent as FunctionHandle<"mutation" | "action", { event: typeof event }>;
      await ctx.scheduler.runAfter(0, handle, { event });
    }
    return true;
  },
});

/** Schedules `onEvent` again for a stored event. Returns whether it is still stored. */
export const reprocess = mutation({
  args: { eventId: v.string(), onEvent: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { eventId, onEvent }) => {
    const found = await ctx.db
      .query("events")
      .withIndex("eventId", (q) => q.eq("eventId", eventId))
      .first();
    if (!found) return false;
    const { _id, _creationTime, ...event } = found;
    const handle = onEvent as FunctionHandle<"mutation" | "action", { event: typeof event }>;
    await ctx.scheduler.runAfter(0, handle, { event });
    return true;
  },
});

/** Newest first, at most 200. */
export const list = query({
  args: { type: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.array(event),
  handler: async (ctx, { type, limit }) => {
    const events = ctx.db.query("events");
    const matching = type === undefined ? events : events.withIndex("type", (q) => q.eq("type", type));
    const found = await matching.order("desc").take(Math.min(Math.max(Math.trunc(limit ?? 50), 1), MAX_LIMIT));
    return found.map(({ _id, _creationTime, ...fields }) => fields);
  },
});

/**
 * Deletes events stored before `before` (milliseconds), at most 200 at a time, and returns how many.
 * A pruned event that Postyard delivers again counts as new: keep them for a day at least.
 */
export const prune = mutation({
  args: { before: v.number() },
  returns: v.number(),
  handler: async (ctx, { before }) => {
    const old = await ctx.db
      .query("events")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", before))
      .take(MAX_LIMIT);
    for (const { _id } of old) await ctx.db.delete(_id);
    return old.length;
  },
});
