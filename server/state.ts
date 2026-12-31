import { z } from "zod";
import { HUMAN, mentions } from "../shared/mentions.ts";
import { KEEP, type Receipt, recipient, type RoomView } from "../shared/rooms.ts";

const member = z.object({
  agentId: z.string(),
  handle: z.string(),
  title: z.string(),
  /** Number of retained messages covered by accepted deliveries. */
  cursor: z.number().int().min(0),
});

const message = z.object({
  seq: z.number(),
  /** Absent on ordinary posts and in transcripts saved before discussions. */
  replyTo: z.number().int().positive().optional(),
  from: z.string(),
  /** The posting agent, or null for the user and for system lines. */
  agentId: z.string().nullable(),
  text: z.string(),
  at: z.string(),
  requestId: z.string().optional(),
  quiet: z.boolean().optional(),
  delivery: z.array(recipient.extend({ agentId: z.string() })).optional(),
});

const room = z.object({
  id: z.string(),
  name: z.string(),
  members: z.array(member),
  messages: z.array(message),
  /** On older paused rooms only, missing routing data requires a legacy catch-up. */
  pausedAt: z.number().int().nonnegative().optional(),
  paused: z.enum(["no", "manual", "budget"]),
  /** Agent-to-agent attempts since the user last posted or resumed. */
  deliveries: z.number(),
  /** Backwards compatible contiguous prefix plus individually seen mentions
   * beyond a gap (for example, a folded branch or a different date). */
  seen: z.number().default(0),
  seenMentions: z.array(z.number().int().positive()).optional(),
});

export type Member = z.infer<typeof member>;
export type Message = z.infer<typeof message>;
export type Room = z.infer<typeof room>;
export type Target = NonNullable<Message["delivery"]>[number];
export type State = { rooms: Room[]; starts: number };

export function loadState(json: string): State {
  return z
    .object({ rooms: z.array(room), starts: z.number().int().nonnegative().default(0) })
    .parse(JSON.parse(json));
}

export function parseState(json: string): Room[] {
  return loadState(json).rooms;
}

export function getRoom(state: State, id: string) {
  const room = state.rooms.find((r) => r.id === id);
  if (!room) throw new Error("That room no longer exists.");
  return room;
}

/** The writer replaces messages rather than mutating entries shared with
 * the last committed snapshot. Only the room being edited needs a copy. */
export function edit(state: State, id: string): Room {
  const source = getRoom(state, id);
  const room = { ...source, members: source.members.map((m) => ({ ...m })), messages: source.messages.slice() };
  state.rooms[state.rooms.indexOf(source)] = room;
  return room;
}

export function unreadMention(room: Room, message: Message) {
  return (
    !!message.agentId &&
    message.seq > room.seen &&
    !room.seenMentions?.includes(message.seq) &&
    mentions(message.text).has(HUMAN)
  );
}

export function asReceipt(room: Room, message: Message): Receipt {
  return {
    roomId: room.id,
    seq: message.seq,
    replyTo: message.replyTo,
    delivery: (message.delivery ?? []).map(({ agentId: _, ...result }) => result),
  };
}

export function view(rooms: Room[]): RoomView[] {
  return rooms.map((room) => {
    const messages = room.messages.map((message) => {
      const { seq, replyTo, agentId, from, text, at } = message;
      const failed = message.delivery?.filter((d) => d.status === "failed").map((d) => d.handle);
      return {
        seq,
        replyTo,
        agentId,
        from,
        text,
        at,
        kind: agentId ? ("agent" as const) : from === HUMAN ? ("human" as const) : ("system" as const),
        ...(unreadMention(room, message) ? { unreadMention: true } : {}),
        ...(message.delivery?.length ? { hasDelivery: true } : {}),
        ...(failed?.length ? { failed } : {}),
      };
    });
    return {
      id: room.id,
      name: room.name,
      paused: room.paused,
      messages,
      mentions: messages.filter((m) => m.unreadMention).length,
      members: room.members.map(({ agentId, handle, title }) => ({ agentId, handle, title })),
    };
  });
}

export function append(room: Room, from: string, agentId: string | null, text: string, replyTo?: number): Message {
  const seq = (room.messages.at(-1)?.seq ?? 0) + 1;
  const message: Message = {
    seq,
    from,
    agentId,
    text,
    delivery: [],
    at: new Date().toISOString(),
    ...(replyTo === undefined ? {} : { replyTo }),
  };
  room.messages.push(message);
  const extra = room.messages.length - KEEP;
  if (extra > 0) {
    room.messages.splice(0, extra);
    for (const m of room.members) m.cursor = Math.max(0, m.cursor - extra);
    if (room.seenMentions?.length) room.seenMentions = room.seenMentions.filter((s) => s >= room.messages[0].seq);
  }
  return message;
}
