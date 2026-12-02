import { type Infer, v } from "convex/values";

export const eventFields = {
  /** The same for every delivery of the event. */
  eventId: v.string(),
  type: v.string(),
  createdAt: v.string(),
  organizationId: v.string(),
  data: v.record(v.string(), v.any()),
};
export const event = v.object(eventFields);
export type PostyardEvent = Infer<typeof event>;

const body = { text: v.string(), html: v.optional(v.string()) };

export const input = v.union(
  v.object({
    kind: v.union(v.literal("draft"), v.literal("send")),
    mailboxId: v.string(),
    to: v.array(v.string()),
    cc: v.optional(v.array(v.string())),
    bcc: v.optional(v.array(v.string())),
    subject: v.string(),
    ...body,
  }),
  v.object({
    kind: v.union(v.literal("replyDraft"), v.literal("reply")),
    messageId: v.string(),
    replyAll: v.optional(v.boolean()),
    ...body,
  }),
);
export type OutboxInput = Infer<typeof input>;

export const status = v.union(
  v.literal("pending"),
  v.literal("running"),
  v.literal("done"),
  v.literal("failed"),
  /** It may or may not have been made or sent. Look in the Drafts or Sent folder before you enqueue it again. */
  v.literal("unknown"),
);

/** Why a reply to be sent was drafted: the email's Reply-To is not exactly its sender. */
export const heldBack = v.literal("reply_to");

export const outcome = {
  /** The id of the draft, or of the send. */
  resultId: v.optional(v.string()),
  errorCode: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
};

export const entry = v.object({ key: v.string(), input, status, attempts: v.number(), heldBack: v.optional(heldBack), ...outcome });
export type OutboxEntry = Infer<typeof entry>;
