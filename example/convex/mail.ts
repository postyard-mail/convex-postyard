import { Postyard } from "@postyard-mail/convex";
import { v } from "convex/values";
import { components } from "./_generated/api.js";
import { internalAction, internalQuery } from "./_generated/server.js";

export const postyard = new Postyard(components.postyard);

/** Writes a reply draft for each new email, for a person to review. */
export const onEvent = internalAction({
  args: {
    event: v.object({
      eventId: v.string(),
      type: v.string(),
      createdAt: v.string(),
      organizationId: v.string(),
      data: v.record(v.string(), v.any()),
    }),
  },
  returns: v.null(),
  handler: async (ctx, { event }) => {
    if (event.type !== "message.received") return null;
    const message = await postyard.getMessage(ctx, event.data.message_id);
    if (message.folder === "junk" || message.isHandled) return null;
    await postyard.replyDraft(ctx, {
      key: `welcome-${message.id}`,
      messageId: message.id,
      text: "Thank you, we have received your email.",
    });
    return null;
  },
});

export const recent = internalQuery({
  args: {},
  returns: v.array(v.object({ type: v.string(), createdAt: v.string() })),
  handler: async (ctx) => {
    const events = await postyard.events(ctx, { limit: 20 });
    return events.map(({ type, createdAt }) => ({ type, createdAt }));
  },
});

/** For trying it out: `npx convex run mail:trySend` is refused, because this app only drafts. */
export const trySend = internalAction({
  args: { mailboxId: v.string(), to: v.string() },
  returns: v.string(),
  handler: async (ctx, { mailboxId, to }) =>
    postyard.send(ctx, { key: `try-${to}`, mailboxId, to: [to], subject: "Hello", text: "Hello" }),
});
