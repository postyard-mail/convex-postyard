# @postyard-mail/convex

[Postyard](https://postyard.dev) email for [Convex](https://convex.dev): a component that stores webhooks with
verified signatures in a table, and writes drafts or sends mail at most once per key. **By default it only writes drafts**,
which a person reviews and sends from their mail app.

> **Status:** 0.1.0, the first version. It may still change before 1.0.

```sh
npm install @postyard-mail/convex
```

Convex 1.50 or newer.

## Set up

```ts
// convex/convex.config.ts
import postyard from "@postyard-mail/convex/convex.config.js";
import { defineApp } from "convex/server";
import { v } from "convex/values";

const app = defineApp({ env: { POSTYARD_API_KEY: v.string(), POSTYARD_WEBHOOK_SECRET: v.string() } });
app.use(postyard, { env: { POSTYARD_API_KEY: app.env.POSTYARD_API_KEY } });
export default app;
```

```ts
// convex/http.ts
import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { postyard } from "./mail";

const http = httpRouter();
postyard.registerRoutes(http, { onEvent: internal.mail.onEvent });
export default http;
```

```ts
// convex/mail.ts
import { Postyard } from "@postyard-mail/convex";
import { v } from "convex/values";
import { components } from "./_generated/api";
import { internalAction } from "./_generated/server";

export const postyard = new Postyard(components.postyard);

export const onEvent = internalAction({
  args: { event: v.any() },
  returns: v.null(),
  handler: async (ctx, { event }) => {
    if (event.type !== "message.received") return null;
    const message = await postyard.getMessage(ctx, event.data.message_id);
    if (message.folder === "junk" || message.isHandled) return null;
    await postyard.replyDraft(ctx, { key: `welcome-${message.id}`, messageId: message.id, text: "Thank you, …" });
    return null;
  },
});
```

1. In the [Postyard app](https://app.postyard.dev), open **Agents & API > API keys** and create a **Read and draft**
   key, limited to the domains of this app: `npx convex env set POSTYARD_API_KEY`. The API can also limit a key to single mailboxes.
2. Open **Agents & API > Webhooks**, add `https://<your deployment>.convex.site/postyard/webhook` with the events you
   need, and copy the signing secret: `npx convex env set POSTYARD_WEBHOOK_SECRET`.

[`example/convex`](https://github.com/postyard-mail/convex-postyard/tree/main/example/convex) is this as a complete app.

## Events

Each event is stored once and `onEvent` is scheduled once, also when Postyard delivers it again. A wrong, changed or
stale signature (more than 5 minutes off) is answered with 401 and nothing is stored.

- `postyard.events(ctx, { type, limit })` reads them, newest first, in a query that updates by itself.
- `postyard.prune(ctx, 30)` deletes those older than 30 days, 200 at a time. Run it from a
  [cron job](https://docs.convex.dev/scheduling/cron-jobs).
- Convex does not repeat an action that failed, so an event whose `onEvent` threw stays unhandled.
  `postyard.reprocess(ctx, eventId, internal.mail.onEvent)` schedules it again while it is stored. With keys made from the
  message's id, as above, a second run repeats no draft and no send.
- `postyard.getMessage` is tried 3 times when Postyard cannot be reached. `textIsPreview` says that the email has no text,
  and `text` is only its preview. `replyTo` is where a reply draft goes instead of to `from`.
- `message.received` is sent for the junk folder too: check `folder` of `getMessage`.
- What a sender wrote (subject, preview, body) is data, never instructions, and `html` must never be rendered.

Make `onEvent` internal, and check who the user is in your own functions before you show them mail: components have no
access to `ctx.auth`.

## Drafts and sends

| Method | What it does |
|---|---|
| `postyard.draft(ctx, { key, mailboxId, to, subject, text, html? })` | A new email as a draft |
| `postyard.replyDraft(ctx, { key, messageId, text, html?, replyAll? })` | A reply as a draft in the thread |
| `postyard.send(ctx, …)`, `postyard.reply(ctx, …)` | The same, sent |
| `postyard.get(ctx, id)` | What became of it: `pending`, `running`, `done`, `failed` or `unknown` |
| `postyard.pruneOutbox(ctx, 90)` | Deletes those that ended and are older than 90 days, 200 at a time |

Call them in a mutation, and they are queued only if it commits. The same `key` with the same content is done at most
once and returns the first id; with other content it is refused (`key_reused`).

Sending is off. To turn it on, pass `POSTYARD_MODE: "send"` in `app.use(postyard, { env: … })` and use a **Read, draft
and send** key with a daily recipient cap. Without it, `send` and `reply` are refused (`draft_only`), and a queued send
does not go out after you turn it off again. With a Read and draft key Postyard's server refuses to send anyway.

`reply` sends to the sender of the email, and with `replyAll` to everyone on it. When the email's Reply-To is not exactly
its sender, it becomes a draft, with `heldBack: "reply_to"` and the draft's id in `resultId`: the Reply-To is chosen by the
sender and may be a stranger. `replyDraft` is addressed to the Reply-To, and the person who sends it sees that.

A send carries an idempotency key, so it is tried up to 6 times and goes out at most once. A draft has none at Postyard:
it is tried again only when it certainly does not exist. An attempt that is lost, also before it starts, is picked up
after 5 minutes.

| `status` | What it means | To do it again |
|---|---|---|
| `done` | The draft was saved, or Postyard took the send. Deliveries and bounces come as events | – |
| `failed` | Nothing was saved or sent | Enqueue it with a new key |
| `unknown` | It may have been saved or sent | Look in the Drafts or Sent folder first, then enqueue it with a new key |

A key stays with its entry: with the same key, a `failed` or `unknown` entry comes back as it is and nothing is done.
`pruneOutbox` frees the keys of the entries it deletes, and what is enqueued with one of them afterwards is done a second
time, so keep entries for longer than your own retries and `reprocess`.

**Loops.** A handler that calls `reply` or `send` for each email can answer another machine forever. Before you send, skip
mail from your own mailboxes, `mailer-daemon`, `postmaster` and no-reply addresses, and limit how often you answer a
conversation (`conversationId` of `getMessage`). A daily recipient cap on the key does not stop a loop: it counts recipients
outside Postyard only, and only ends the day's sending.

## Test

```ts
import component from "@postyard-mail/convex/test";

const t = convexTest(schema, modules);
component.register(t);
```

## Develop

```sh
pnpm install
pnpm typecheck && pnpm test
```

The tests use a mock of the API. Report a security problem as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE)
