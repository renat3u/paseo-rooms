import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const MESSAGE_MAX = 8000;
export const KEEP = 500;
export const SAVE_ERROR = "Rooms could not save the change. Check the data directory and try again.";
const id = z.string().max(100);
export const requestId = id.min(1).optional();

/** Sequence numbers are local to a room. Only an explicit reference creates a reply. */
export const sequence = z.number().int().positive();
export const replyTo = sequence.optional();

export const recipient = z.object({
  handle: z.string(),
  status: z.enum(["pending", "accepted", "failed", "skipped"]),
  reason: z.string().optional(),
});
const receipt = z.object({
  roomId: id,
  seq: sequence,
  replyTo,
  delivery: z.array(recipient),
  warnings: z.array(z.enum(["author_left", "unconfirmed", "budget"])).optional(),
});
export type Receipt = z.infer<typeof receipt>;

const message = z.object({
  seq: sequence,
  replyTo,
  /** Handles can be reused after a member leaves. */
  agentId: z.string().nullable().optional(),
  /** A member handle, "human", or "system". */
  from: z.string(),
  kind: z.enum(["agent", "human", "system"]),
  text: z.string(),
  at: z.string(),
  unreadMention: z.boolean().optional(),
  hasDelivery: z.boolean().optional(),
  /** Only confirmed failures can be explicitly retried. */
  failed: z.array(z.string()).optional(),
});

const room = z.object({
  id: z.string(),
  name: z.string(),
  members: z.array(z.object({ agentId: z.string(), handle: z.string(), title: z.string() })),
  messages: z.array(message),
  /** "budget": paused by the plugin after too many agent-to-agent wake-ups. */
  paused: z.enum(["no", "manual", "budget"]),
  mentions: z.number(),
});

export type RoomView = z.infer<typeof room>;
export type RoomMessage = RoomView["messages"][number];
export type RoomMember = RoomView["members"][number];

export const roomsWatch = defineSubscription({
  name: "rooms.watch",
  input: z.object({}),
  event: z.object({ rooms: z.array(room) }),
});

export const roomsAct = defineRpc({
  name: "rooms.act",
  input: z.discriminatedUnion("type", [
    z.object({ type: z.literal("create"), name: z.string().trim().min(1).max(60) }),
    z.object({ type: z.literal("remove"), roomId: id }),
    z.object({ type: z.literal("addMember"), roomId: id, agentId: id }),
    z.object({ type: z.literal("removeMember"), roomId: id, agentId: id }),
    z.object({
      type: z.literal("post"),
      roomId: id,
      text: z.string().trim().min(1).max(MESSAGE_MAX),
      replyTo,
      requestId,
      quiet: z.boolean().optional(),
      recipients: z.array(id).max(30).optional(),
    }),
    z.object({ type: z.literal("receipt"), roomId: id, seq: sequence }),
    z.object({ type: z.literal("retry"), roomId: id, seq: sequence }),
    z.object({ type: z.literal("setPaused"), roomId: id, paused: z.boolean() }),
    z.object({ type: z.literal("seen"), roomId: id, seqs: z.array(sequence).max(KEEP).default([]) }),
  ]),
  output: z.object({ ok: z.literal(true), roomId: id.optional(), receipt: receipt.optional() }),
});
