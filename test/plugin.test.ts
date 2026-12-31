import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { AgentToolContext, AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { loadState } from "../server/rooms.ts";
import { type Receipt, type RoomView, roomsAct, roomsWatch } from "../shared/rooms.ts";

const agents = ["alpha", "beta", "gamma", "delta"].map((title) => ({ id: "id-" + title, title }));
const start = { name: "Workshop", members: ["beta", "gamma", "delta"], message: "Opening #47" };

function tempHome(t: TestContext) {
  const home = mkdtempSync(path.join(tmpdir(), "rooms-test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

/** Exercise plugin registration, Zod inputs and outputs, the real atomic
 * writer and reload path, with no connection to a Paseo host or provider. */
async function mount(t: TestContext, home = tempHome(t)) {
  const file = path.join(home, "plugin-data", "paseo-rooms", "state.json");
  const state = () => loadState(readFileSync(file, "utf8"));
  const attempts: { to: string; text: string; source?: string; saved: number }[] = [];
  const notifications: { open: { params: { room: string; seq: string } } }[] = [];
  const events: RoomView[][] = [];
  const offline = new Set<string>();
  const paseo = {
    agents: {
      list: async () => ({ entries: agents.map((agent) => ({ agent })), pageInfo: { hasMore: false } }),
      ref: (to: string) => ({
        refresh: async () => ({ agent: agents.find((a) => a.id === to) }),
        send: async (text: string, options: { sourceAgentId?: string }) => {
          attempts.push({ to, text, source: options.sourceAgentId, saved: state().rooms[0].messages.length });
          if (offline.has(to)) throw new Error("offline");
        },
      }),
    },
  };
  type Handler = (input: unknown, context: unknown) => unknown;
  const handlers: Record<string, Handler> = {};
  const hooks: Record<string, (arg: unknown) => Promise<{ tools: AgentToolDefinition[] } | undefined>> = {};
  const old = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let dispose: ReturnType<typeof contribute>;
  try {
    dispose = contribute({
      handle({ name }: { name: string }, handler: Handler) {
        handlers[name] = handler;
      },
      addHook(name: string, hook: (typeof hooks)[string]) {
        hooks[name] = hook;
      },
      notifications: {
        send: async (input: (typeof notifications)[number]) => {
          notifications.push(input);
        },
      },
    } as unknown as PluginServerContext);
  } finally {
    if (old === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = old;
  }

  const ctrl = new AbortController();
  const close = async () => {
    ctrl.abort();
    await dispose();
  };
  t.after(close);
  handlers[roomsWatch.name](
    {},
    { signal: ctrl.signal, push: async (event: unknown) => events.push(roomsWatch.event.parse(event).rooms) },
  );
  const open = (background: boolean) => hooks["agent.open.before"]({ request: { background, tools: [] } });
  const active = await open(false);
  const tools = Object.fromEntries(active!.tools.map((tool) => [tool.name, tool]));
  const act = async (input: unknown) =>
    roomsAct.output.parse(await handlers[roomsAct.name](roomsAct.input.parse(input), { paseo }));
  const call = async (name: string, actor: number, input: unknown) => {
    const tool = tools[name];
    return tool.execute(tool.input.parse(input), {
      agent: agents[actor],
      paseo,
      signal: ctrl.signal,
    } as unknown as AgentToolContext);
  };
  return { file, state, attempts, notifications, events, offline, close, open, tools, act, call };
}

test("the registered room_reply requires a header number and wakes the author plus distinct mentions", async (t) => {
  const { open, tools, call, attempts, notifications, state, act } = await mount(t);
  assert.equal(await open(true), undefined);
  assert.deepEqual(Object.keys(tools).sort(), ["room_post", "room_read", "room_reply", "room_start"]);
  for (const replyTo of [undefined, "1", 0, -1, 1.5]) {
    assert.equal(tools.room_reply.input.safeParse({ message: "hello", replyTo }).success, false);
  }
  const opening = await call("room_start", 0, start);
  assert.equal((opening.structuredContent as Receipt).seq, 1);
  assert.equal(attempts.length, 3);
  assert.ok(attempts.every((a) => a.saved === 1 && a.source === "id-alpha"));
  assert.match(attempts[0].text, /Delivery triggered by \[#1\].*alpha/);
  assert.match(attempts[0].text, /room_reply.*replyTo/);
  attempts.length = 0;
  const reply = await call("room_reply", 1, { replyTo: 1, message: "yes @ALPHA @gamma @gamma @beta @human" });
  const receipt = reply.structuredContent as Receipt;
  assert.equal(receipt.seq, 2);
  assert.equal(receipt.replyTo, 1);
  assert.deepEqual(receipt.delivery, [
    { handle: "alpha", status: "accepted" },
    { handle: "gamma", status: "accepted" },
  ]);
  assert.deepEqual(
    attempts.map((d) => d.to),
    ["id-alpha", "id-gamma"],
  );
  assert.ok(attempts.every((d) => d.source === "id-beta" && d.saved === 2));
  assert.match(attempts[1].text, /In reply to \[#1\] @alpha: Opening #47/);
  assert.deepEqual(
    notifications.map((n) => n.open.params),
    [{ room: receipt.roomId, seq: "2" }],
  );
  assert.equal(state().rooms[0].messages[1].replyTo, 1);
  attempts.length = 0;
  await call("room_post", 2, { message: "old input still works", replyTo: 2 });
  assert.deepEqual(
    attempts.map((d) => d.to),
    ["id-beta"],
  );
  attempts.length = 0;
  const result = await act({ type: "post", roomId: receipt.roomId, replyTo: 1, text: "cc @delta" });
  assert.deepEqual(
    result.receipt?.delivery.map((d) => d.handle),
    ["alpha", "delta"],
  );
  assert.ok(attempts.every((d) => !d.source));
  const read = await call("room_read", 3, { seq: 1 });
  assert.match(read.text!, /\[#1\] @alpha: Opening #47/);
  assert.doesNotMatch(read.text!, /cc @delta/);
  await assert.rejects(call("room_reply", 1, { replyTo: 47, message: "wrong number" }), /retained history/);
});

test("an offline member gets a truthful opening receipt and a targeted retry after reload", async (t) => {
  const home = tempHome(t);
  const a = await mount(t, home);
  a.offline.add("id-beta");
  const result = await a.call("room_start", 0, { ...start, requestId: "start-1" });
  assert.match(result.text!, /@beta failed \(offline\).*@gamma accepted/);
  assert.doesNotMatch(result.text!, /woken/i);
  const { roomId, seq } = result.structuredContent as Receipt;
  assert.deepEqual(
    a.state().rooms[0].members.map((m) => m.cursor),
    [0, 0, 1, 1],
  );
  assert.deepEqual(a.events.at(-1)?.[0].messages[0].failed, ["beta"]);
  await a.close();
  const b = await mount(t, home);
  await b.call("room_start", 0, { ...start, requestId: "start-1" });
  assert.equal(b.attempts.length, 0);
  const retried = await b.act({ type: "retry", roomId, seq });
  assert.equal(
    retried.receipt?.delivery.every((d) => d.status === "accepted"),
    true,
  );
  assert.deepEqual(
    b.attempts.map((d) => d.to),
    ["id-beta"],
  );
  assert.match(b.attempts[0].text, /Opening #47/);
  assert.equal(b.attempts[0].source, "id-alpha");
  assert.equal(b.events.at(-1)?.[0].messages[0].failed, undefined);
  assert.deepEqual((await b.act({ type: "receipt", roomId, seq })).receipt, retried.receipt);
  assert.equal(b.attempts.length, 1);
  await assert.rejects(b.act({ type: "retry", roomId, seq }));
  assert.equal(b.attempts.length, 1);
});

test("a failed real write publishes nothing, triggers no tools or notifications, and can be safely retried", async (t) => {
  const home = tempHome(t);
  const a = await mount(t, home);
  t.mock.method(console, "error", () => {});
  mkdirSync(a.file + ".tmp");
  await assert.rejects(a.act({ type: "create", name: "Lost" }), /could not save/);
  await assert.rejects(a.call("room_start", 0, { ...start, message: "@human ping" }), /could not save/);
  assert.deepEqual(a.events, [[]]);
  assert.equal(a.attempts.length + a.notifications.length, 0);
  assert.equal(existsSync(a.file), false);
  rmdirSync(a.file + ".tmp");
  const { roomId } = (await a.call("room_start", 0, start)).structuredContent as Receipt;
  assert.equal(a.state().starts, 1);
  a.attempts.length = 0;
  const before = readFileSync(a.file, "utf8");
  const snapshots = a.events.length;
  mkdirSync(a.file + ".tmp");
  const body = { replyTo: 1, message: "@human answer", requestId: "q1" };
  const human = { type: "post", roomId, replyTo: 1, text: "reply", requestId: "q1" };
  await assert.rejects(a.call("room_reply", 1, body), /could not save/);
  await assert.rejects(a.act(human), /could not save/);
  await assert.rejects(a.act({ type: "remove", roomId }), /could not save/);
  assert.equal(a.events.length, snapshots);
  assert.equal(a.attempts.length + a.notifications.length, 0);
  assert.equal(readFileSync(a.file, "utf8"), before);
  rmdirSync(a.file + ".tmp");
  await a.call("room_reply", 1, body);
  await a.call("room_reply", 1, body);
  await a.act(human);
  assert.equal(a.attempts.length, 2);
  assert.equal(a.notifications.length, 1);
  await a.close();
  const b = await mount(t, home);
  const replay = await b.act(human);
  assert.equal(replay.receipt?.seq, 3);
  await assert.rejects(b.act({ ...human, text: "changed" }), /different post/);
  assert.equal(b.attempts.length, 0);
  assert.equal(b.state().rooms[0].messages.length, 3);
  assert.equal(b.state().starts, 0);
});
