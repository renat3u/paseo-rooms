import { randomUUID } from "node:crypto";
import { audience, HUMAN } from "../shared/mentions.ts";
import type { Receipt } from "../shared/rooms.ts";
import { Deliveries, envelope, header, instructions, line, outstanding, UNREAD_CAP } from "./delivery.ts";
import {
  append,
  asReceipt,
  edit,
  getRoom,
  type Member,
  type Message,
  type Room,
  type State,
  type Target,
  unreadMention,
  view,
} from "./state.ts";

export { HUMAN, mentions } from "../shared/mentions.ts";
export { KEEP } from "../shared/rooms.ts";
export { loadState, parseState, type Member, type Message, type Room } from "./state.ts";

export interface AgentInfo {
  id: string;
  title: string | null;
}

/**
 * Delivers text to an agent: steers a running turn, wakes an idle agent. `fromAgentId` is the
 * agent whose post caused the delivery; without it the text arrives as the user's own prompt.
 */
export type Send = (agentId: string, text: string, fromAgentId?: string) => Promise<void>;

export interface RoomsDeps {
  save?(state: State): Promise<void>;
  changed(): void;
  notify(room: Room, title: string, body: string, seq: number): void;
}

export const BUDGET = 30;
export const MEMBERS_MAX = 30;
const ROOMS_MAX = 50;
export const STARTS = 10;

export function slug(title: string | null): string {
  const base = (title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/, "");
  return base || "agent";
}

/** Finds the one agent a name or ID refers to, or throws with the candidates. */
export function resolveAgent(query: string, agents: AgentInfo[]): AgentInfo {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  const title = (a: AgentInfo) => (a.title ?? "").toLowerCase();
  const tiers: ((a: AgentInfo) => boolean)[] = [
    (a) => a.id.toLowerCase() === q,
    (a) => q.length >= 6 && a.id.toLowerCase().startsWith(q),
    (a) => title(a) === q,
    (a) => q.length > 0 && title(a).includes(q),
  ];
  const describe = (list: AgentInfo[]) =>
    list
      .slice(0, 20)
      .map((a) => `${a.id} "${a.title ?? "untitled"}"`)
      .join("; ");
  for (const tier of tiers) {
    const hits = agents.filter(tier);
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      throw new Error(`"${query}" matches several agents: ${describe(hits)}. Use an agent ID.`);
    }
  }
  throw new Error(`No agent matches "${query}". Agents: ${describe(agents) || "none"}.`);
}

type Confirmation = { roomId: string; seq: number; result: Target; selected: Set<number> };
type PostOptions = { replyTo?: number; requestId?: string; quiet?: boolean; recipients?: string[] };
type PostResult = { receipt: Receipt; missed?: string; room: Room };

export class Rooms {
  private state: State;
  private deps: RoomsDeps;
  private writing = Promise.resolve();
  private queue = new Deliveries();
  private batch?: { items: Confirmation[]; done: Promise<void> };

  constructor(rooms: Room[], deps: RoomsDeps, starts = 0) {
    this.state = { rooms, starts };
    this.deps = deps;
  }

  get rooms() {
    return this.state.rooms;
  }

  /** Serialize only durable edits. Host calls run outside the write queue.
   * A rejected save discards the draft and leaves the next operation usable. */
  private write<T>(change: (draft: State) => T, publish: (value: T) => boolean = () => true): Promise<T> {
    const result = this.writing.then(async () => {
      const draft = { rooms: this.rooms.slice(), starts: this.state.starts };
      const value = change(draft);
      if (
        draft.starts === this.state.starts &&
        draft.rooms.length === this.rooms.length &&
        draft.rooms.every((room, i) => room === this.rooms[i])
      )
        return value;
      await this.deps.save?.(draft);
      this.state = draft;
      if (publish(value)) this.deps.changed();
      return value;
    });
    this.writing = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async drain() {
    await this.writing;
    await this.queue.drain();
    await this.writing;
  }

  view() {
    return view(this.rooms);
  }

  byId(roomId: string): Room {
    return getRoom(this.state, roomId);
  }

  /** The room an agent means: by name or ID, or its only room when it names none. */
  forAgent(agentId: string, ref?: string): { room: Room; member: Member } {
    const mine = this.rooms.filter((r) => r.members.some((m) => m.agentId === agentId));
    const q = ref?.trim().toLowerCase();
    const picked = q ? mine.filter((r) => r.id === q || r.name.toLowerCase() === q) : mine;
    if (picked.length !== 1) {
      const names = mine.map((r) => `"${r.name}"`).join(", ") || "none";
      throw new Error(
        q
          ? `You are not in a room called "${ref}". Your rooms: ${names}.`
          : `Name the room. Your rooms: ${names}.`,
      );
    }
    const room = picked[0];
    return { room, member: room.members.find((m) => m.agentId === agentId)! };
  }

  create(name: string, agents: AgentInfo[] = [], by: "user" | "agent" = "user") {
    return this.write((draft) => this.createIn(draft, name, agents, by));
  }

  private createIn(draft: State, name: string, agents: AgentInfo[], by: "user" | "agent"): Room {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("A room needs a name.");
    // The name is quoted in what agents are sent, so it must not be able to end the quote or the line.
    if (/[\p{Cc}\u2028\u2029"]/u.test(trimmed)) {
      throw new Error("A room name cannot contain line breaks or double quotes.");
    }
    if (draft.rooms.length >= ROOMS_MAX) {
      throw new Error(`There are already ${ROOMS_MAX} rooms. The user must delete one first.`);
    }
    if (by === "agent" && draft.starts >= STARTS) {
      throw new Error(
        `Agents have started ${STARTS} rooms with no message from @${HUMAN}. Ask the user to post in a room, then try again.`,
      );
    }
    if (draft.rooms.some((r) => r.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`A room called "${trimmed}" already exists.`);
    }
    const room: Room = {
      id: randomUUID(),
      name: trimmed,
      members: [],
      messages: [],
      paused: "no",
      deliveries: 0,
      seen: 0,
    };
    for (const agent of agents) this.join(room, agent);
    draft.rooms.push(room);
    if (by === "agent") draft.starts++;
    return room;
  }

  markSeen(roomId: string, seqs: number[]) {
    return this.write((draft) => {
      const current = getRoom(draft, roomId);
      const visible = new Set(seqs);
      const unread = current.messages.filter((m) => unreadMention(current, m));
      const shown = unread.filter((m) => visible.has(m.seq));
      if (!shown.length) return;
      const room = edit(draft, roomId);
      const gap = unread.find((m) => !visible.has(m.seq));
      room.seen = gap ? gap.seq - 1 : room.messages.at(-1)!.seq;
      room.seenMentions = [...(room.seenMentions ?? []), ...shown.map((m) => m.seq)].filter((s) => s > room.seen);
    });
  }

  remove(roomId: string) {
    return this.write((draft) => {
      draft.rooms = draft.rooms.filter((r) => r.id !== roomId);
    });
  }

  async addMember(send: Send, roomId: string, agent: AgentInfo) {
    const added = await this.write((draft) => {
      if (getRoom(draft, roomId).members.some((m) => m.agentId === agent.id)) return;
      const room = edit(draft, roomId);
      const member = this.join(room, agent);
      const message = append(room, "system", null, `@${HUMAN} added @${member.handle}.`);
      message.delivery = [this.target(room, member)];
      return { room, message };
    });
    if (added) return this.dispatch(send, added.room, added.message);
  }

  removeMember(roomId: string, agentId: string) {
    return this.write((draft) => {
      const member = getRoom(draft, roomId).members.find((m) => m.agentId === agentId);
      if (!member) return;
      const room = edit(draft, roomId);
      room.members = room.members.filter((m) => m.agentId !== agentId);
      room.messages = room.messages.map((message) =>
        !outstanding(message, agentId)
          ? message
          : {
              ...message,
              delivery: message.delivery?.map((d) =>
                d.agentId !== agentId ? d : { ...d, status: "skipped" as const, reason: "left" },
              ),
            },
      );
      append(room, "system", null, `@${member.handle} left.`);
    });
  }

  private target(room: Room, { agentId, handle }: Member): Target {
    return room.paused === "no"
      ? { agentId, handle, status: "pending" }
      : { agentId, handle, status: "skipped", reason: room.paused };
  }

  private reserve(room: Room, count: number): Message | undefined {
    if (room.paused !== "no" || !count) return;
    if (room.deliveries + count <= BUDGET) {
      room.deliveries += count;
      return;
    }
    room.paused = "budget";
    room.pausedAt = room.messages.at(-1)?.seq ?? 0;
    return append(
      room,
      "system",
      null,
      `Paused: ${count} agent deliveries requested with ${Math.max(0, BUDGET - room.deliveries)} of ${BUDGET} left. Post or resume to continue.`,
    );
  }

  /** Commit a new room and its opening post together. */
  start(send: Send, name: string, agents: AgentInfo[], text: string, requestId?: string) {
    return this.submit(send, { name, agents }, agents[0].id, text, { requestId });
  }

  post(send: Send, roomId: string, authorId: string | null, text: string, options: PostOptions = {}) {
    return this.submit(send, roomId, authorId, text, options);
  }

  private async submit(
    send: Send,
    ref: string | { name: string; agents: AgentInfo[] },
    authorId: string | null,
    text: string,
    options: PostOptions,
  ): Promise<PostResult> {
    const { requestId, replyTo, quiet, recipients } = options;
    const plan = await this.write((draft) => {
      const opening = typeof ref !== "string";
      const current = opening
        ? draft.rooms.find((r) => r.name.toLowerCase() === ref.name.trim().toLowerCase())
        : getRoom(draft, ref);
      const previous =
        requestId && current?.messages.find((m) => m.requestId === requestId && m.agentId === authorId);
      if (current && previous) {
        if (previous.text !== text || previous.replyTo !== replyTo || !!previous.quiet !== !!quiet)
          throw new Error("This request ID already belongs to a different post.");
        return { room: current, message: previous, replay: true as const };
      }
      const room = opening ? this.createIn(draft, ref.name, ref.agents, "agent") : edit(draft, ref);
      const author = room.members.find((m) => m.agentId === authorId);
      if (authorId !== null && !author) throw new Error("You are no longer a member of this room.");
      const parent = room.messages.find((m) => m.seq === replyTo);
      if (replyTo !== undefined && !parent)
        throw new Error(`Message #${replyTo} is not in this room's retained history.`);
      if (parent && !parent.agentId && parent.from !== HUMAN) throw new Error("Cannot reply to a system event.");
      const { targets, unknown, departed, notifyHuman } = audience(room.members, authorId, text, {
        parent,
        quiet,
        wakeAll: opening,
      });
      if (unknown.length)
        throw new Error(
          `Unknown or incomplete mention: ${unknown.map((h) => "@" + h).join(", ")}. Check the handle or use inline code for literal text.`,
        );
      if (
        recipients &&
        (targets.length !== recipients.length || targets.some((m) => !recipients.includes(m.agentId)))
      ) {
        throw new Error("房间成员有变动，请核对收件人后重试。");
      }

      const missed = author ? this.unread(room, author) : undefined;
      if (!author) {
        draft.starts = 0;
        room.deliveries = 0;
        if (room.paused === "budget") {
          room.paused = "no";
          delete room.pausedAt;
        }
      }
      const message = append(room, author?.handle ?? HUMAN, authorId, text, replyTo);
      if (requestId) message.requestId = requestId;
      if (quiet) message.quiet = true;
      const pause = author ? this.reserve(room, targets.length) : undefined;
      message.delivery = targets.map((m) => this.target(room, m));
      return { room, message, missed, pause, notifyHuman, departed, replay: false as const };
    });

    const { room, message } = plan;
    if (plan.replay) return { room, receipt: asReceipt(room, message) };
    if (plan.pause) this.deps.notify(room, `Room "${room.name}" paused`, plan.pause.text, plan.pause.seq);
    if (plan.notifyHuman) this.deps.notify(room, `@${message.from} in "${room.name}"`, text, message.seq);
    const receipt = await this.dispatch(send, room, message);
    if (plan.departed && !quiet) receipt.warnings = [...(receipt.warnings ?? []), "author_left"];
    return { room, receipt, missed: plan.missed };
  }

  receipt(roomId: string, seq: number): Receipt {
    const room = this.byId(roomId);
    const message = room.messages.find((m) => m.seq === seq);
    if (!message) throw new Error("该消息已超出房间保留范围。");
    return asReceipt(room, message);
  }

  /** A retry never creates a post, re-notifies @human or re-sends to a member
   * whose delivery was already accepted or is still in flight. */
  async retry(send: Send, roomId: string, seq: number) {
    const { room, message, pause, failedIds } = await this.write((draft) => {
      const room = edit(draft, roomId);
      if (room.paused !== "no") throw new Error("请先恢复房间，再重试投递。");
      const index = room.messages.findIndex((m) => m.seq === seq);
      const post = room.messages[index];
      const failed = post?.delivery?.filter((d) => d.status === "failed");
      if (!failed?.length) throw new Error("这条消息没有需要重试的投递。");
      const pause = post.agentId ? this.reserve(room, failed.length) : undefined;
      if (pause) return { room, message: post, pause };
      const message = {
        ...post,
        delivery: post.delivery!.map((d) =>
          d.status !== "failed" ? d : { agentId: d.agentId, handle: d.handle, status: "pending" as const },
        ),
      };
      room.messages[index] = message;
      return { room, message, failedIds: new Set(failed.map((d) => d.agentId)) };
    });
    if (pause) {
      this.deps.notify(room, `Room "${room.name}" paused`, pause.text, pause.seq);
      return { ...asReceipt(room, message), warnings: ["budget" as const] };
    }
    return this.dispatch(send, room, message, failedIds);
  }

  async setPaused(send: Send, roomId: string, paused: boolean) {
    const { room, jobs } = await this.write((draft) => {
      const current = getRoom(draft, roomId);
      const jobs: { trigger: Message; target: Target }[] = [];
      if ((current.paused !== "no") === paused) return { room: current, jobs };
      const room = edit(draft, roomId);
      room.paused = paused ? "manual" : "no";
      if (paused) room.pausedAt = room.messages.at(-1)?.seq ?? 0;
      else {
        const legacy = room.pausedAt === undefined;
        delete room.pausedAt;
        draft.starts = 0;
        room.deliveries = 0;
        // Coalesce paused posts to one catch-up per intended recipient.
        // Old transcripts without routing data retain their original catch-up behavior.
        for (const member of room.members) {
          const missed = room.messages.slice(member.cursor);
          const trigger = missed.findLast(
            (m) =>
              m.agentId !== member.agentId &&
              ((legacy && m.delivery === undefined) ||
                m.delivery?.some(
                  (d) => d.agentId === member.agentId && d.status === "skipped" && d.reason !== "left",
                )),
          );
          if (trigger) jobs.push({ trigger, target: this.target(room, member) });
        }
      }
      return { room, jobs };
    });
    await Promise.all(jobs.map(({ trigger, target }) => this.enqueue(send, room.id, trigger, target)));
  }

  /** A history query does not acknowledge messages outside its page or
   * consume a wake-up that the host has not yet accepted. */
  read(room: Room, member: Member, limit = UNREAD_CAP, seq?: number): string {
    const messages = seq === undefined ? room.messages.slice(-limit) : room.messages.filter((m) => m.seq === seq);
    if (seq !== undefined && !messages.length) throw new Error(`Message #${seq} is not in the retained history.`);
    return [header(room, member), ...messages.map(line), "---", instructions(room)].join("\n");
  }

  unread(room: Room, member: Member): string | undefined {
    const since = Math.max(member.cursor, room.messages.findLastIndex((m) => m.agentId === member.agentId) + 1);
    const fresh = room.messages.slice(since);
    if (!fresh.length) return;
    const omitted = fresh.length - UNREAD_CAP;
    return [
      ...(omitted > 0 ? [`(${omitted} earlier messages omitted. Call room_read to see them.)`] : []),
      ...fresh.slice(-UNREAD_CAP).map(line),
    ].join("\n");
  }

  private join(room: Room, agent: AgentInfo): Member {
    if (room.members.length >= MEMBERS_MAX) {
      throw new Error(`A room holds at most ${MEMBERS_MAX} agents.`);
    }
    const taken = new Set([HUMAN, "all", "system", ...room.members.map((m) => m.handle)]);
    const base = slug(agent.title);
    let handle = base;
    for (let n = 2; taken.has(handle); n++) handle = `${base}-${n}`;
    const member: Member = {
      agentId: agent.id,
      handle,
      title: (agent.title ?? agent.id).replace(/\p{Cc}+/gu, " ").slice(0, 80),
      cursor: 0,
    };
    room.members.push(member);
    return member;
  }

  private async dispatch(send: Send, room: Room, message: Message, only?: Set<string>): Promise<Receipt> {
    const receipt = asReceipt(room, message);
    const outcomes = await Promise.all(
      (message.delivery ?? []).map(async (target) =>
        target.status === "pending" && (!only || only.has(target.agentId))
          ? this.enqueue(send, room.id, message, target)
          : { target },
      ),
    );
    receipt.delivery = outcomes.map(({ target: { agentId: _, ...result } }) => result);
    if (outcomes.some((outcome) => "unsaved" in outcome)) {
      receipt.warnings = ["unconfirmed"];
    }
    return receipt;
  }

  private enqueue(send: Send, roomId: string, trigger: Message, target: Target) {
    const { agentId, handle } = target;
    return this.queue.enqueue(roomId, agentId, async () => {
      const room = this.rooms.find((r) => r.id === roomId);
      const member = room?.members.find((m) => m.agentId === agentId);
      const message = room?.messages.find((m) => m.seq === trigger.seq);
      const previous = message?.delivery?.find((d) => d.agentId === agentId);
      if (!room || !member || !message || previous?.reason === "left") {
        return { target: { ...target, status: "skipped" as const, reason: "left" } };
      }
      if (previous?.status === "accepted") return { target: previous };
      const { text, selected } = envelope(room, member, message);
      let outcome: Target;
      if (room.paused === "manual") {
        outcome = { ...target, status: "skipped", reason: "manual" };
      } else {
        try {
          await send(agentId, text, message.agentId ?? undefined);
          outcome = { agentId, handle, status: "accepted" };
        } catch (error) {
          const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
          outcome = { agentId, handle, status: "failed", reason };
        }
      }
      try {
        await this.record(roomId, trigger.seq, outcome, selected);
        return { target: outcome };
      } catch (error) {
        // The original post is durable and send() may already have succeeded.
        // Never tell the caller to repeat the post in this case.
        console.error("paseo-rooms: could not persist delivery result", error);
        return { target: outcome, unsaved: true };
      }
    });
  }

  /** Collect results that arrive together in one durable write. Jobs on the
   * same lane still wait for this commit before sending the next message. */
  private record(roomId: string, seq: number, result: Target, selected: Set<number>) {
    const confirmation = { roomId, seq, result, selected };
    if (this.batch) {
      this.batch.items.push(confirmation);
      return this.batch.done;
    }
    const items = [confirmation];
    const done = this.write(
      (draft) => {
        this.batch = undefined;
        const edits = new Map<string, Room>();
        let visible = false;
        for (const item of items) {
          const current = draft.rooms.find((r) => r.id === item.roomId);
          if (!current?.members.some((m) => m.agentId === item.result.agentId)) continue;
          const trigger = current.messages.find((m) => m.seq === item.seq);
          if (!trigger || trigger.delivery?.some((d) => d.agentId === item.result.agentId && d.reason === "left"))
            continue;
          const room = edits.get(item.roomId) ?? edit(draft, item.roomId);
          edits.set(item.roomId, room);
          if (applyResult(room, item)) visible = true;
        }
        return visible;
      },
      (visible) => visible,
    ).then(() => {});
    this.batch = { items, done };
    return done;
  }
}

/** Acknowledge through the trigger only. Other posts can arrive or trim
 * history while send() runs. Private cursor changes need no UI refresh. */
function applyResult(room: Room, { seq, result, selected }: Confirmation) {
  const { agentId, status } = result;
  if (status === "accepted") {
    const member = room.members.find((m) => m.agentId === agentId)!;
    member.cursor = Math.max(member.cursor, room.messages.findLastIndex((m) => m.seq <= seq) + 1);
  }
  let visible = status === "failed";
  room.messages = room.messages.map((m) => {
    if (!(status === "accepted" ? selected.has(m.seq) : m.seq === seq)) return m;
    const previous = m.delivery?.find((d) => d.agentId === agentId);
    if (previous?.status === "failed") visible = true;
    if (!previous && m.seq === seq) {
      // Paused rooms saved before v0.4 have no delivery list.
      return { ...m, delivery: [...(m.delivery ?? []), result] };
    }
    if (!outstanding(m, agentId)) return m;
    return { ...m, delivery: m.delivery!.map((d) => (d.agentId === agentId ? result : d)) };
  });
  return visible;
}
