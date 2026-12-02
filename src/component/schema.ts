import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { entry, eventFields } from "./validators.js";

export default defineSchema({
  events: defineTable(eventFields).index("eventId", ["eventId"]).index("type", ["type"]),
  /** `uncertain`: one of the attempts may have been sent. */
  outbox: defineTable(entry.extend({ uncertain: v.optional(v.boolean()) })).index("key", ["key"]).index("status", ["status"]),
});
