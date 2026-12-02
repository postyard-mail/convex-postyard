import { defineComponent } from "convex/server";
import { v } from "convex/values";

export default defineComponent("postyard", {
  env: {
    /** Needed to draft, send and read. A `read_draft` key cannot send, whatever the mode is. */
    POSTYARD_API_KEY: v.optional(v.string()),
    /** Only `send` lets the component send. Without it, it only writes drafts. */
    POSTYARD_MODE: v.optional(v.union(v.literal("draft"), v.literal("send"))),
    /** Default `https://api.postyard.dev`. */
    POSTYARD_BASE_URL: v.optional(v.string()),
  },
});
