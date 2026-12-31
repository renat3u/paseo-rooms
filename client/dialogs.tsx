import { useRpc } from "@getpaseo/plugin/client";
import { copyText, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { type RefObject, useState } from "react";
import { Text, View } from "react-native";
import { type Receipt, type RoomMember, type RoomMessage, type RoomView, roomsAct } from "../shared/rooms";
import type { ComposeActions } from "./composer";
import { author, excerpt, mentionsMe, sender } from "./discussions";
import { AgentPicker, Members } from "./members";
import { type Act, Action, Badge, flex, row, Sheet, useSurface } from "./ui";

export type Dialog =
  | "create"
  | "mentions"
  | "members"
  | "add"
  | "menu"
  | "delete"
  | { member: RoomMember; confirm?: boolean }
  | { message: RoomMessage };

function Create({ act, done }: { act: Act; done(): void }) {
  const ui = useSurface();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (!name.trim() || pending) return;
    setPending(true);
    if (await act({ type: "create", name })) done();
    else setPending(false);
  };
  return (
    <>
      <TextInput
        style={ui.field}
        value={name}
        onChangeText={setName}
        accessibilityLabel="房间名称"
        autoFocus
        placeholder="房间名称"
        placeholderTextColor={ui.muted}
        maxLength={60}
        onSubmitEditing={submit}
      />
      <Action label="创建" tone="primary" onPress={submit} disabled={!name.trim() || pending} />
    </>
  );
}

function Mentions({ rooms, open }: { rooms: RoomView[]; open(id: string, seq: number): void }) {
  const ui = useSurface();
  const entries = rooms
    .flatMap((r) => r.messages.filter(mentionsMe).map((message) => ({ r, message })))
    .sort((a, b) => b.message.at.localeCompare(a.message.at));
  if (!entries.length) return <Text style={{ color: ui.muted }}>最近的消息中没有提到你。</Text>;
  return (
    <ScrollView style={{ maxHeight: 400 }}>
      {entries.map(({ r, message }) => (
        <Action
          key={`${r.id}-${message.seq}`}
          label={`查看 ${r.name} 的消息 #${message.seq}`}
          onPress={() => open(r.id, message.seq)}
          style={{ justifyContent: "flex-start", gap: 10, paddingVertical: 10 }}
        >
          <Badge id={message.agentId ?? message.from} size={24} />
          <View style={flex}>
            <Text style={{ color: ui.ink, fontWeight: "600" }} numberOfLines={1}>
              {message.unreadMention ? "● " : ""}
              {r.name} · {author(r, message)}
            </Text>
            <Text style={{ color: ui.muted, fontSize: ui.small }} numberOfLines={2}>
              {excerpt(message)}
            </Text>
          </View>
        </Action>
      ))}
    </ScrollView>
  );
}

function DeliveryDetails({ roomId, seq, fail }: { roomId: string; seq: number; fail(reason: string): void }) {
  const ui = useSurface();
  const call = useRpc(roomsAct);
  const [receipt, setReceipt] = useState<Receipt>();
  const [loading, setLoading] = useState(false);
  const check = async () => {
    setLoading(true);
    try {
      const result = await call({ type: "receipt", roomId, seq });
      setReceipt(result.receipt);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <Action
        label={receipt ? "刷新投递详情" : "投递详情"}
        icon="Info"
        text
        disabled={loading}
        onPress={() => void check()}
      />
      {receipt && (
        <ScrollView style={{ maxHeight: 180 }}>
          {receipt.delivery.map(({ handle, status, reason }) => {
            const detail =
              status === "accepted"
                ? "Paseo 已接收"
                : status === "pending"
                  ? "尚未确认"
                  : status === "failed"
                    ? `投递失败 · ${reason ?? "原因未知"}`
                    : reason === "left"
                      ? "已离开"
                      : reason === "budget"
                        ? "已暂停，唤醒额度不足"
                        : "已暂停";
            return (
              <Text
                key={handle}
                selectable
                style={{ fontSize: ui.small, color: status === "failed" ? ui.danger : ui.muted, marginBottom: 5 }}
              >
                @{handle} · {detail}
              </Text>
            );
          })}
        </ScrollView>
      )}
    </>
  );
}

export function Dialogs({
  dialog,
  change,
  room,
  rooms,
  hostId,
  open,
  navigate,
  composer,
  act,
  error,
  fail,
}: {
  dialog: Dialog;
  change(next?: Dialog): void;
  room?: RoomView;
  rooms: RoomView[];
  hostId: string;
  open(id: string, seq: number): void;
  navigate?: (id: string) => void;
  composer: RefObject<ComposeActions | null>;
  act: Act;
  error: string | null;
  fail(reason: string): void;
}) {
  const ui = useSurface();
  const close = () => change();
  const props = { error, onClose: close };
  const [pending, setPending] = useState(false);
  const finish = async (input: Parameters<Act>[0]) => {
    if (pending) return;
    setPending(true);
    if (await act(input)) close();
    setPending(false);
  };
  if (dialog === "create")
    return (
      <Sheet title="新建房间" {...props}>
        <Create act={act} done={close} />
      </Sheet>
    );
  if (dialog === "mentions")
    return (
      <Sheet title="提到我" {...props}>
        <Mentions rooms={rooms} open={open} />
      </Sheet>
    );
  if (!room) return null;
  const roomId = room.id;
  const members = () => change("members");
  const add = () => change("add");
  if (dialog === "members")
    return (
      <Sheet title={`房间成员（${room.members.length}）`} {...props}>
        <Action label="添加 Agent" icon="UserPlus" text onPress={add} />
        <Members room={room} select={(member) => change({ member })} />
      </Sheet>
    );
  if (dialog === "add")
    return (
      <Sheet title="添加 Agent" {...props}>
        <AgentPicker room={room} act={act} done={close} hostId={hostId} />
      </Sheet>
    );
  if (dialog === "menu")
    return (
      <Sheet title={room.name} {...props}>
        <Text style={{ color: ui.muted }}>
          {room.members.length} 个成员 · {room.messages.length} 条消息
        </Text>
        <Action icon="Users" label="查看成员" text onPress={members} />
        <Action icon="UserPlus" label="添加 Agent" text onPress={add} />
        <Action
          icon={room.paused === "no" ? "Pause" : "Play"}
          label={room.paused === "no" ? "暂停房间" : "恢复房间"}
          text
          disabled={pending}
          onPress={() => void finish({ type: "setPaused", roomId, paused: room.paused === "no" })}
        />
        <Action icon="Trash2" label="删除房间" text tone="danger" onPress={() => change("delete")} />
      </Sheet>
    );
  if (dialog === "delete")
    return (
      <Sheet title="删除房间" {...props}>
        <Text style={{ color: ui.ink }}>将永久删除「{room.name}」及其所有消息。此操作不会删除 Agent。</Text>
        <Action
          label="确认删除"
          tone="danger"
          disabled={pending}
          onPress={() => void finish({ type: "remove", roomId })}
        />
        <Action label="取消" onPress={close} />
      </Sheet>
    );
  if ("member" in dialog) {
    const m = room.members.find((m) => m.agentId === dialog.member.agentId);
    if (!m)
      return (
        <Sheet title="房间成员" {...props}>
          <Text style={{ color: ui.muted }}>该成员已离开房间。</Text>
        </Sheet>
      );
    return (
      <Sheet title={m.title} {...props}>
        <View style={{ ...row, justifyContent: "center", gap: 9 }}>
          <Badge id={m.agentId} />
          <Text style={{ color: ui.muted }}>@{m.handle}</Text>
        </View>
        {dialog.confirm ? (
          <>
            <Text style={{ color: ui.ink }}>
              将 @{m.handle} 移出「{room.name}」？历史消息会保留。
            </Text>
            <Action
              label="确认移出"
              tone="danger"
              disabled={pending}
              onPress={() => void finish({ type: "removeMember", roomId, agentId: m.agentId })}
            />
            <Action label="取消" onPress={close} />
          </>
        ) : (
          <>
            <Action
              icon="AtSign"
              label="在输入框提及"
              text
              onPress={() => {
                close();
                composer.current?.mention(m.handle);
              }}
            />
            {!!navigate && (
              <Action
                icon="ArrowUpRight"
                label="打开 Agent"
                text
                onPress={() => {
                  close();
                  navigate(m.agentId);
                }}
              />
            )}
            <Action
              icon="UserMinus"
              text
              label="移出房间"
              tone="danger"
              onPress={() => change({ member: m, confirm: true })}
            />
          </>
        )}
      </Sheet>
    );
  }
  const m = dialog.message;
  const who = sender(room, m);
  const copy = async () => {
    try {
      await copyText(m.text);
      close();
    } catch {
      fail("复制失败，请选择消息正文后复制。");
    }
  };
  return (
    <Sheet title={`${author(room, m)} · #${m.seq}`} {...props}>
      <Text numberOfLines={3} style={{ color: ui.muted }}>
        {excerpt(m)}
      </Text>
      <Action
        icon="Reply"
        text
        label="回复消息"
        onPress={() => {
          close();
          composer.current?.reply(m);
        }}
      />
      {typeof copyText === "function" && <Action icon="Copy" text label="复制消息" onPress={copy} />}
      {m.hasDelivery && <DeliveryDetails roomId={room.id} seq={m.seq} fail={fail} />}
      {who && <Action icon="UserRound" text label="成员详情" onPress={() => change({ member: who })} />}
    </Sheet>
  );
}
