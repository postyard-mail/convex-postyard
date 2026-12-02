import postyard from "@postyard-mail/convex/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";

const app = defineApp({
  env: {
    POSTYARD_API_KEY: v.string(),
    POSTYARD_WEBHOOK_SECRET: v.string(),
    POSTYARD_BASE_URL: v.optional(v.string()),
  },
});

// Without POSTYARD_MODE, the component only writes drafts.
app.use(postyard, {
  env: { POSTYARD_API_KEY: app.env.POSTYARD_API_KEY, POSTYARD_BASE_URL: app.env.POSTYARD_BASE_URL },
});

export default app;
