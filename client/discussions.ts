import type { RoomMember, RoomMessage, RoomView } from "../shared/rooms";

import { HUMAN, mentions, scanMentions } from "../shared/mentions.ts";

export type Order = "discussion" | "time";

export type Row = {
  message: RoomMessage;
  // Indent a discussion only once, even when one reply answers another reply.
  parent?: RoomMessage;
  root: number;
  replies: number;
  last: boolean;
};

export function dayKey(at: string | Date): string {
  const date = new Date(at);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join("-");
}

export function dayLabel(key: string): string {
  if (key === dayKey(new Date())) return "今天";
  const [year, month, day] = key.split("-");
  return `${year} 年 ${month} 月 ${day} 日`;
}

/**
 * Keep the transcript immutable. In discussion order, collect descendants in
 * arrival order. Missing, filtered-out or invalid parents never hide a post.
 */
export function arrange(messages: RoomMessage[], order: Order, day?: string) {
  const bySeq = new Map<number, RoomMessage>();
  const byRoot = new Map<number, Row[]>();
  const roots = new Map<number, number>();
  const days = new Set<string>();
  for (const message of messages) {
    const { seq, replyTo, kind } = message;
    const key = dayKey(message.at);
    days.add(key);
    const parent = replyTo === undefined ? undefined : bySeq.get(replyTo);
    bySeq.set(seq, message);
    if (day && day !== key) continue;

    const root =
      order === "discussion" && parent && parent.kind !== "system" && kind !== "system"
        ? (roots.get(parent.seq) ?? seq)
        : seq;
    roots.set(seq, root);
    const row: Row = { message, parent, root, replies: 0, last: false };
    const group = byRoot.get(root);
    if (group) group.push(row);
    else byRoot.set(root, [row]);
  }
  const rows: Row[] = [];
  for (const group of byRoot.values()) {
    group[0].replies = group.length - 1;
    group[group.length - 1].last = true;
    rows.push(...group);
  }
  return { rows, roots, days: Array.from(days).reverse() };
}

export function sender(room: RoomView, message: RoomMessage): RoomMember | undefined {
  if (message.kind !== "agent") return;
  return room.members.find((member) =>
    message.agentId ? member.agentId === message.agentId : member.handle === message.from,
  );
}

export function author(room: RoomView, message: RoomMessage) {
  if (message.kind === "human") return "你";
  if (message.kind === "system") return "系统";
  const member = sender(room, message);
  return member ? displayName(room, member) : `@${message.from}`;
}

export function displayName(room: RoomView, member: RoomMember) {
  const duplicate = room.members.some((m) => m.agentId !== member.agentId && m.title === member.title);
  return duplicate ? `${member.title} · @${member.handle}` : member.title;
}

export function mentionsMe(message: RoomMessage) {
  return message.kind === "agent" && mentions(message.text).has(HUMAN);
}

export function excerpt(message: RoomMessage) {
  const line = message.text.trim().split(/\r?\n/, 1)[0];
  const plain = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const first = scanMentions(line)[0];
  const trimmed = first?.start === 0 && first.handle ? plain.slice(first.end).trimStart() : plain;
  return (trimmed || plain || line).slice(0, 180);
}

// The pair of glyph and hue follows the ID across rooms and reorders. Use the
// original handle for messages from older hosts that lack an ID.
export function badgeKey(agentId: string) {
  let h = 5381;
  for (const c of agentId) h = Math.imul(33, h) ^ c.charCodeAt(0);
  return h & 255;
}

/** Eight hues × 32 glyphs. Prefer existing assignments when a new ID collides. */
export function assignBadges(rooms: RoomView[], previous = new Map<string, number>()) {
  const membership = new Map<string, Set<number>[]>();
  for (const room of rooms) {
    const taken = new Set<number>();
    for (const { agentId } of room.members) {
      const slots = membership.get(agentId) ?? [];
      slots.push(taken);
      membership.set(agentId, slots);
    }
  }
  const badges = new Map<string, number>();
  const ids = [...membership.keys()].sort(
    (a, b) => Number(previous.has(b)) - Number(previous.has(a)) || a.localeCompare(b),
  );
  for (const id of ids) {
    const taken = membership.get(id)!;
    let slot = previous.get(id) ?? badgeKey(id);
    // Odd stride visits every slot and changes both hue and shape.
    for (let i = 0; i < 256 && taken.some((set) => set.has(slot)); i++) slot = (slot + 73) & 255;
    badges.set(id, slot);
    for (const set of taken) set.add(slot);
  }
  return badges;
}

export function mentionOptions(room: RoomView, partial: string) {
  const everyone = { handle: "all", title: "房间所有成员" };
  const members = room.members.map(({ handle, title }) => ({ handle, title }));
  const options = partial ? [...members, everyone] : [everyone, ...members];
  const rank = (m: typeof everyone) =>
    m.handle === partial ? 0 : m.handle.startsWith(partial) ? 1 : m.title.toLowerCase().includes(partial) ? 2 : -1;
  return options
    .filter((m) => rank(m) >= 0)
    .sort((a, b) => rank(a) - rank(b))
    .reverse();
}
