import { type MessageView, Postyard, PostyardApiError, PostyardConnectionError, type ReplyInput } from "@postyard-mail/sdk";
import { ConvexError } from "convex/values";
import { env } from "./_generated/server.js";
import type { OutboxInput } from "./validators.js";

const TIMEOUT_MS = 30_000;

export type Outcome =
  | { status: "done"; resultId: string }
  | { status: "failed" | "unknown"; errorCode: string; errorMessage: string }
  /** To be repeated. `uncertain`: it may have been sent all the same. */
  | { status: "pending"; errorCode: string; errorMessage: string; uncertain: boolean; waitMs?: number | undefined };

/** Who gets it: a reply is sent to `overrideTo` when given, and drafted when it is held back. */
export type Plan = { overrideTo?: string[] | undefined } | { heldBack: "reply_to" };

export const notAllowed = { code: "draft_only", message: "The component only writes drafts. Set POSTYARD_MODE to send." };

/** Retries of drafts and sends are scheduled by the outbox, so that they survive a restart. */
export function client(maxRetries = 0): Postyard {
  if (!env.POSTYARD_API_KEY) throw new ConvexError({ code: "no_api_key", message: "Pass POSTYARD_API_KEY to the component" });
  return new Postyard({ apiKey: env.POSTYARD_API_KEY, baseUrl: env.POSTYARD_BASE_URL, maxRetries, timeoutMs: TIMEOUT_MS });
}

export const sends = (kind: OutboxInput["kind"]) => kind === "send" || kind === "reply";
export const mayWrite = (kind: OutboxInput["kind"]) => !sends(kind) || env.POSTYARD_MODE === "send";

/** A reply that is sent goes to the email's sender, and is held back when the sender asks for another address. */
export async function recipients(input: OutboxInput, heldBack: boolean): Promise<Plan | Outcome> {
  if (!mayWrite(input.kind)) return failed(notAllowed.code, notAllowed.message);
  if (heldBack) return { heldBack: "reply_to" };
  if (input.kind !== "reply") return {};
  try {
    const { message } = await client().messages.get(input.messageId);
    if (repliesElsewhere(message)) return { heldBack: "reply_to" };
    // To the sender only, also when the email's From has several addresses. Sent mail is answered to its recipients.
    const toSender = message.direction === "inbound" && input.replyAll !== true && message.from;
    return { overrideTo: toSender ? [toSender] : undefined };
  } catch (error) {
    return outcome(error, "read");
  }
}

/** Makes the draft or the send once. The key is the entry's id, so that a repeated send is one send. */
export async function deliver(input: OutboxInput, entryId: string, plan: Plan): Promise<Outcome> {
  const call = sends(input.kind) && !("heldBack" in plan) ? "send" : "draft";
  try {
    const { id } = await request(client(), input, plan, `convex-${entryId}`);
    return { status: "done", resultId: id };
  } catch (error) {
    return outcome(error, call);
  }
}

/** What an error means. A read changes nothing, a send is repeated with its key, and a draft has no key. */
function outcome(error: unknown, call: "read" | "send" | "draft"): Outcome {
  if (error instanceof ConvexError) return failed(error.data.code, error.data.message);
  let waitMs: number | undefined;
  if (error instanceof PostyardApiError) {
    waitMs = error.retryAfter === null ? undefined : error.retryAfter * 1000;
    if (error.status === 429 && error.code !== "limit_reached") {
      return { status: "pending", errorCode: error.code, errorMessage: error.message, uncertain: false, waitMs };
    }
    const certain = error.status < 500 && !["idempotency_in_flight", "unexpected_response"].includes(error.code);
    if (certain || error.code === "not_configured") return failed(error.code, error.message);
  } else if (!(error instanceof PostyardConnectionError)) {
    return failed("invalid", error instanceof Error ? error.message : String(error));
  }
  const details = { errorCode: error instanceof PostyardApiError ? error.code : "connection", errorMessage: error.message };
  return call === "draft" ? { status: "unknown", ...details } : { status: "pending", ...details, uncertain: call === "send", waitMs };
}

function request(postyard: Postyard, input: OutboxInput, plan: Plan, idempotencyKey: string): Promise<{ id: string }> {
  const body = { text: input.text, html: input.html };
  switch (input.kind) {
    case "draft":
    case "send": {
      const { mailboxId, to, cc, bcc, subject } = input;
      const email = { to, cc, bcc, subject, ...body };
      return input.kind === "send"
        ? postyard.messages.send(mailboxId, email, { idempotencyKey })
        : postyard.drafts.create(mailboxId, email);
    }
    case "replyDraft":
    case "reply": {
      const reply: ReplyInput = { reply_all: input.replyAll === true, ...body };
      if (input.kind === "replyDraft" || "heldBack" in plan) return postyard.drafts.createReply(input.messageId, reply);
      return postyard.messages.reply(input.messageId, { ...reply, override_to: plan.overrideTo }, { idempotencyKey });
    }
  }
}

/** Postyard answers Reply-To, which the sender chooses: several addresses, or someone else's. */
function repliesElsewhere({ from, reply_to }: MessageView): boolean {
  const normal = (address: string) => address.trim().toLowerCase();
  return reply_to.some((address) => normal(address) !== normal(from ?? ""));
}

function failed(errorCode: string, errorMessage: string): Outcome {
  return { status: "failed", errorCode, errorMessage };
}
