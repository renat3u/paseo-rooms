import { mkdirSync, readFileSync, renameSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { type AgentToolContext, defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  type AgentInfo,
  MEMBERS_MAX,
  loadState,
  type Room,
  Rooms,
  resolveAgent,
  type Send,
} from "./server/rooms.ts";
import {
  MESSAGE_MAX,
  SAVE_ERROR,
  type Receipt,
  replyTo,
  requestId,
  roomsAct,
  roomsWatch,
  sequence,
} from "./shared/rooms.ts";

type Paseo = AgentToolContext["paseo"];

/** The saved rooms. A file that cannot be understood is moved aside, never overwritten. */
function load(file: string): { rooms: Room[]; starts: number; aside?: string } {
  let json: string;
  try {
    json = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { rooms: [], starts: 0 };
    throw error;
  }
  try {
    return loadState(json);
  } catch (error) {
    const aside = `${file}.damaged-${Date.now()}`;
    renameSync(file, aside);
    console.error(`paseo-rooms: state.json could not be read and was moved to ${aside}`, error);
    return { rooms: [], starts: 0, aside };
  }
}

// ponytail: a steer is real time but is lost if the recipient's turn is interrupted before
// it reads the message. Switch to "queue" if delivery must be guaranteed over being prompt.
const sender =
  (paseo: Paseo): Send =>
  async (agentId, text, fromAgentId) => {
    // With a source agent Paseo marks the message as coming from that agent. Without one it
    // is delivered as the user's own prompt, which is right only for the user's posts.
    await paseo.agents.ref(agentId).send(text, { activeTurnBehavior: "steer", sourceAgentId: fromAgentId });
  };

async function listAgents(paseo: Paseo): Promise<AgentInfo[]> {
  const all: AgentInfo[] = [];
  let cursor: string | null = null;
  do {
    const { entries, pageInfo } = await paseo.agents.list({
      page: cursor ? { limit: 200, cursor } : { limit: 200 },
    });
    for (const { agent } of entries) all.push({ id: agent.id, title: agent.title ?? null });
    cursor = (pageInfo.hasMore ? pageInfo.nextCursor : null) as string | null;
  } while (cursor);
  return all;
}

function outcome(receipt: Receipt) {
  const results = receipt.delivery.map(
    ({ handle, status, reason }) => `@${handle} ${status}${reason ? ` (${reason})` : ""}`,
  );
  const reference = receipt.replyTo ? ` in reply to #${receipt.replyTo}` : "";
  return [
    `Saved #${receipt.seq}${reference}.`,
    results.length ? `Paseo delivery: ${results.join(", ")}. Accepted does not imply read.` : "No agent targeted.",
    ...(receipt.warnings ?? []).map(
      (warning) =>
        ({
          author_left: "The original author has left this room.",
          unconfirmed: "Some delivery results could not be saved. Do not repost.",
          budget: "The room has insufficient remaining delivery budget.",
        })[warning],
    ),
  ]
    .filter(Boolean)
    .join(" ");
}

export default function contribute(server: PluginServerContext) {
  const listeners = new Set<() => void>();
  const dir = path.join(
    process.env.PASEO_HOME?.trim() || path.join(homedir(), ".paseo"),
    "plugin-data",
    "paseo-rooms",
  );
  const file = path.join(dir, "state.json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  const saved = load(file);
  if (saved.aside) {
    server.notifications
      .send({
        title: "Rooms could not read its saved rooms",
        body: `Rooms started empty. The old file was kept as ${path.basename(saved.aside)} in ${dir}.`,
        open: { type: "screen", screenId: "rooms", params: {} },
      })
      .catch((error) => console.error("paseo-rooms: could not notify", error));
  }
  const rooms: Rooms = new Rooms(
    saved.rooms,
    {
      async save(state) {
        try {
          await writeFile(`${file}.tmp`, JSON.stringify(state), { mode: 0o600, flush: true });
          await rename(`${file}.tmp`, file);
        } catch (error) {
          console.error("paseo-rooms: could not save state", error);
          throw new Error(SAVE_ERROR);
        }
      },
      changed() {
        for (const listener of listeners) listener();
      },
      async notify(room, title, body, seq) {
        try {
          await server.notifications.send({
            title,
            body,
            open: { type: "screen", screenId: "rooms", params: { room: room.id, seq: String(seq) } },
          });
        } catch (error) {
          console.error("paseo-rooms: could not notify", error);
        }
      },
    },
    saved.starts,
  );

  const retryKey = requestId.describe(
    "Optional unique ID for this post. Reuse only when retrying the exact same request.",
  );
  const roomName = z
    .string()
    .max(100)
    .optional()
    .describe("Room name or ID. Optional if you are in only one room.");
  const body = z.string().trim().min(1).max(MESSAGE_MAX);
  const roomStart = defineAgentTool({
    name: "room_start",
    description:
      "Start a room with other agents and the user. The opening message targets every invited member. Check the per-member delivery results.",
    input: z.object({
      name: z.string().trim().min(1).max(60).describe("Short room name"),
      members: z
        .array(z.string().min(1).max(200))
        .min(1)
        .max(MEMBERS_MAX - 1)
        .describe("Other agents by ID or title. A unique part of a title is enough."),
      message: body.describe("Opening message"),
      requestId: retryKey,
    }),
    async execute({ name, members, message, requestId }, { agent, paseo }) {
      const others = (await listAgents(paseo)).filter((a) => a.id !== agent.id);
      const picked = new Map(members.map((query) => resolveAgent(query, others)).map((a) => [a.id, a]));
      const { room, receipt } = await rooms.start(
        sender(paseo),
        name,
        [{ id: agent.id, title: agent.title }, ...picked.values()],
        message,
        requestId,
      );
      const handles = room.members.slice(1).map((m) => `@${m.handle} (${m.title})`);
      return {
        text: `Started room "${room.name}". You are @${room.members[0].handle}. Members: ${handles.join(", ")}. ${outcome(receipt)} Use room_reply to answer a specific post or room_read to check the room. The user is @human.`,
        structuredContent: receipt,
      };
    },
  });

  const postInput = z.object({
    room: roomName,
    message: body,
    replyTo: replyTo.describe("For compatibility. Prefer room_reply to answer a specific message."),
    requestId: retryKey,
  });
  const post = async (
    { room: ref, message, replyTo, requestId }: z.infer<typeof postInput>,
    { agent, paseo }: AgentToolContext,
  ) => {
    const { room } = rooms.forAgent(agent.id, ref);
    const { receipt, missed } = await rooms.post(sender(paseo), room.id, agent.id, message, {
      replyTo,
      requestId,
    });
    return {
      text: [`Room "${room.name}". ${outcome(receipt)}`, ...(missed ? ["Posted before yours:", missed] : [])].join(
        "\n",
      ),
      structuredContent: receipt,
    };
  };
  const roomPost = defineAgentTool({
    name: "room_post",
    description:
      "Start a new discussion. Mention @handle or @all to wake agents, @human to notify the user. An unaddressed new post wakes nobody. For an answer, use room_reply. Legacy replyTo also wakes the original agent.",
    input: postInput,
    execute: post,
  });
  const roomReply = defineAgentTool({
    name: "room_reply",
    description:
      "Answer a specific room message. Automatically wakes its original agent without an @. Mention additional @handles to wake them too, @all for everyone else, or @human to notify the user. Never wakes yourself. Use room_read to find the message number.",
    input: postInput.extend({
      replyTo: sequence.describe(
        "Required room message number from a [#N] header, e.g. 12 for [#12]. Do not use numbers in the message body.",
      ),
    }),
    execute: post,
  });
  const roomRead = defineAgentTool({
    name: "room_read",
    description:
      "Read member handles and recent room messages, or look up one by seq. Use the [#N] header as replyTo in room_reply.",
    input: z.object({
      room: roomName,
      limit: z.number().int().min(1).max(200).optional().describe("Messages to return. Default 30."),
      seq: sequence.optional().describe("Return this one retained message instead of the latest page."),
    }),
    execute({ room: ref, limit, seq }, { agent }) {
      const { room, member } = rooms.forAgent(agent.id, ref);
      return { text: rooms.read(room, member, limit, seq) };
    },
  });

  // Every agent that is not a background agent gets the tools, so joining a room never needs
  // a session reopen.
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    return { ...request, tools: [...request.tools, roomStart, roomPost, roomReply, roomRead] };
  });

  server.addHook("agent.archive.after", async ({ agent }) => {
    for (const room of rooms.rooms) await rooms.removeMember(room.id, agent.id);
  });

  server.handle(roomsWatch, (_input, { push, signal }) => {
    const listener = async () => {
      try {
        await push({ rooms: rooms.view() });
      } catch (error) {
        if (!signal.aborted) console.error("paseo-rooms: subscription failed", error);
      }
    };
    listeners.add(listener);
    signal.addEventListener("abort", () => listeners.delete(listener));
    listener();
  });

  server.handle(roomsAct, async (input, { paseo }) => {
    const send = sender(paseo);
    switch (input.type) {
      case "create":
        return { ok: true as const, roomId: (await rooms.create(input.name)).id };
      case "remove":
        await rooms.remove(input.roomId);
        break;
      case "addMember": {
        // Looked up by ID instead of in the list, so a pasted ID works however many agents the host has.
        const id = input.agentId.trim();
        const got = await paseo.agents
          .ref(id)
          .refresh()
          .catch(() => null);
        if (!got) throw new Error(`No agent on this host has the ID "${id}".`);
        if (got.agent.archivedAt) throw new Error(`"${got.agent.title ?? id}" is archived.`);
        const receipt = await rooms.addMember(send, input.roomId, {
          id: got.agent.id,
          title: got.agent.title ?? null,
        });
        return { ok: true as const, receipt };
      }
      case "removeMember":
        await rooms.removeMember(input.roomId, input.agentId);
        break;
      case "post": {
        const { receipt } = await rooms.post(send, input.roomId, null, input.text, input);
        return { ok: true as const, receipt };
      }
      case "receipt":
        return { ok: true as const, receipt: rooms.receipt(input.roomId, input.seq) };
      case "retry":
        return { ok: true as const, receipt: await rooms.retry(send, input.roomId, input.seq) };
      case "setPaused":
        await rooms.setPaused(send, input.roomId, input.paused);
        break;
      case "seen":
        await rooms.markSeen(input.roomId, input.seqs);
        break;
    }
    return { ok: true as const };
  });

  return async () => {
    listeners.clear();
    await rooms.drain();
  };
}
