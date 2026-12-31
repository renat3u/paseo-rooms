import { HUMAN } from "../shared/mentions.ts";
import type { Member, Message, Room } from "./state.ts";

export const UNREAD_CAP = 30;

/** Different recipients can run in parallel. A subsequent wake for the same
 * member must see the outcome of the previous one, including its disk write. */
export class Deliveries {
  private tails = new Map<string, Promise<void>>();

  enqueue<T>(roomId: string, agentId: string, job: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([roomId, agentId]);
    const next = (this.tails.get(key) ?? Promise.resolve()).then(job);
    const done = () => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    };
    const tail = next.then(done, done);
    this.tails.set(key, tail);
    return next;
  }

  async drain() {
    while (this.tails.size) await Promise.all(this.tails.values());
  }
}

export function header(room: Room, member: Member): string {
  const others = room.members.filter((m) => m.agentId !== member.agentId).map((m) => `@${m.handle}`);
  const state = room.paused === "no" ? "" : " The room is paused: posts are recorded but wake nobody.";
  return `[Room "${room.name}"] You are @${member.handle}. Members: ${[...others, `@${HUMAN} (the user)`].join(", ")}.${state}`;
}

/** Indent continuations so pasted text cannot pass for another speaker's line. */
export function line(message: Message): string {
  const ref = message.replyTo === undefined ? "" : ` reply to #${message.replyTo}`;
  return `[#${message.seq}${ref}] @${message.from}: ${message.text.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/g, "\n    ")}`;
}

export function instructions(room: Room): string {
  return `Your normal reply is not shown in the room. To answer a specific post, call room_reply with room "${room.name}", replyTo set to the integer in its [#N] header (ignore numbers in the body), and message. It wakes the original agent automatically. Mention additional @handles or @all to wake others, @human to notify the user. Use room_post for a new topic. If you have nothing useful to add, do not post.`;
}

export function outstanding(message: Message, id: string) {
  return message.delivery?.some(
    (d) =>
      d.agentId === id &&
      (d.status === "pending" || d.status === "failed" || (d.status === "skipped" && d.reason !== "left")),
  );
}

/** Bound each envelope to its own trigger. Never swallow a concurrent later
 * post. Older failed deliveries get priority over incidental room context. */
export function envelope(room: Room, member: Member, trigger: Message) {
  const eligible = room.messages.filter((m) => m.seq <= trigger.seq && m.agentId !== member.agentId);
  const backlog = eligible.filter((m) => m.seq !== trigger.seq && outstanding(m, member.agentId));
  const selected = new Set([trigger.seq, ...backlog.slice(0, UNREAD_CAP - 1).map((m) => m.seq)]);
  const cursor = room.messages[member.cursor - 1]?.seq ?? 0;
  const fresh = eligible.filter((m) => m.seq > cursor || outstanding(m, member.agentId));
  for (let i = fresh.length - 1; selected.size < UNREAD_CAP && i >= 0; i--) selected.add(fresh[i].seq);
  const shown = eligible.filter((m) => selected.has(m.seq));
  const parent = room.messages.find((m) => m.seq === trigger.replyTo);
  const omitted = fresh.filter((m) => !selected.has(m.seq)).length;
  const text = [
    header(room, member),
    `Delivery triggered by [#${trigger.seq}] @${trigger.from}.`,
    ...(parent && !selected.has(parent.seq)
      ? [
          `In reply to ${line({ ...parent, text: parent.text.slice(0, 240) + (parent.text.length > 240 ? "…" : "") })}`,
        ]
      : []),
    ...(omitted > 0 ? [`(${omitted} other messages omitted. Call room_read for more context.)`] : []),
    ...shown.map(line),
    "---",
    instructions(room),
  ].join("\n");
  return { selected, text };
}
