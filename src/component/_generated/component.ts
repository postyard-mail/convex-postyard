/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    events: {
      list: FunctionReference<
        "query",
        "internal",
        { limit?: number; type?: string },
        Array<{
          createdAt: string;
          data: Record<string, any>;
          eventId: string;
          organizationId: string;
          type: string;
        }>,
        Name
      >;
      prune: FunctionReference<
        "mutation",
        "internal",
        { before: number },
        number,
        Name
      >;
      record: FunctionReference<
        "mutation",
        "internal",
        {
          event: {
            createdAt: string;
            data: Record<string, any>;
            eventId: string;
            organizationId: string;
            type: string;
          };
          onEvent?: string;
        },
        boolean,
        Name
      >;
      reprocess: FunctionReference<
        "mutation",
        "internal",
        { eventId: string; onEvent: string },
        boolean,
        Name
      >;
    };
    messages: {
      get: FunctionReference<
        "action",
        "internal",
        { messageId: string },
        {
          cc: Array<string>;
          conversationId: string;
          direction: string;
          folder: string;
          from: string | null;
          fromName: string | null;
          html: string | null;
          id: string;
          isHandled: boolean;
          mailboxId: string;
          receivedAt: string;
          replyTo: Array<string>;
          subject: string;
          text: string | null;
          textIsPreview: boolean;
          to: Array<string>;
        },
        Name
      >;
    };
    outbox: {
      enqueue: FunctionReference<
        "mutation",
        "internal",
        {
          input:
            | {
                bcc?: Array<string>;
                cc?: Array<string>;
                html?: string;
                kind: "draft" | "send";
                mailboxId: string;
                subject: string;
                text: string;
                to: Array<string>;
              }
            | {
                html?: string;
                kind: "replyDraft" | "reply";
                messageId: string;
                replyAll?: boolean;
                text: string;
              };
          key: string;
        },
        string,
        Name
      >;
      get: FunctionReference<
        "query",
        "internal",
        { id: string },
        {
          attempts: number;
          errorCode?: string;
          errorMessage?: string;
          heldBack?: "reply_to";
          input:
            | {
                bcc?: Array<string>;
                cc?: Array<string>;
                html?: string;
                kind: "draft" | "send";
                mailboxId: string;
                subject: string;
                text: string;
                to: Array<string>;
              }
            | {
                html?: string;
                kind: "replyDraft" | "reply";
                messageId: string;
                replyAll?: boolean;
                text: string;
              };
          key: string;
          resultId?: string;
          status: "pending" | "running" | "done" | "failed" | "unknown";
        } | null,
        Name
      >;
      prune: FunctionReference<
        "mutation",
        "internal",
        { before: number },
        number,
        Name
      >;
    };
  };
