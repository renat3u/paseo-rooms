import { type PluginScreenProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import { type RoomView, roomsAct, roomsWatch, SAVE_ERROR } from "../shared/rooms";
import { type ComposeActions, Composer } from "./composer";
import { type Dialog, Dialogs } from "./dialogs";
import { assignBadges, type Order } from "./discussions";
import { Sidebar } from "./sidebar";
import { type Destination, Transcript } from "./transcript";
import { type Act, Action, flex, row, surface, Surface, useSurface } from "./ui";

const NO_INPUT = {};

function Header({
  room,
  act,
  show,
  back,
  expand,
}: {
  room: RoomView;
  act: Act;
  show(dialog: Dialog): void;
  back(): void;
  expand?: () => void;
}) {
  const ui = useSurface();
  const paused = room.paused !== "no";
  return (
    <>
      <View
        style={{
          ...row,
          gap: ui.compact ? 5 : 8,
          paddingHorizontal: ui.compact ? 10 : 24,
          minHeight: 56,
          borderBottomWidth: 1,
          borderColor: ui.line,
        }}
      >
        {ui.compact ? (
          <Action label="返回房间列表" icon="ChevronLeft" onPress={back} />
        ) : (
          <>
            {expand && <Action label="展开侧栏" icon="ChevronsRight" onPress={expand} tone="quiet" />}
            <Icon name="Inbox" color={ui.muted} size={17} />
            <Text style={{ color: ui.muted, fontSize: ui.base }}>房间</Text>
            <Icon name="ChevronRight" color={ui.muted} size={13} />
          </>
        )}
        <Icon name="Hash" color={ui.muted} size={16} />
        <Text numberOfLines={1} style={{ ...flex, color: ui.ink, fontSize: ui.base, fontWeight: "600" }}>
          {room.name}
        </Text>
        <Action icon="Users" tone="quiet" label="查看房间成员" onPress={() => show("members")}>
          <Text style={{ color: ui.muted, fontSize: ui.small }}>{room.members.length}</Text>
        </Action>
        {(!ui.compact || paused) && (
          <>
            <View style={{ height: 13, width: 1, backgroundColor: ui.line }} />
            <Action
              icon={paused ? "Play" : "Pause"}
              label={paused ? "恢复" : "暂停"}
              tone="quiet"
              text
              onPress={() => void act({ type: "setPaused", roomId: room.id, paused: !paused })}
            />
          </>
        )}
        <Action label="房间操作" icon="Ellipsis" tone="quiet" onPress={() => show("menu")} />
      </View>
      {paused && (
        <View style={{ paddingVertical: 9, paddingHorizontal: ui.pad, backgroundColor: ui.panel }}>
          <Text style={{ color: ui.muted, fontSize: ui.small }}>
            {room.paused === "budget"
              ? "Agent 互相唤醒的剩余额度不足。发消息或点击「恢复」继续讨论。"
              : "房间已暂停。消息仍会保存，恢复后才会唤醒成员。"}
          </Text>
        </View>
      )}
    </>
  );
}

export function RoomsScreen({ theme, host, layout, navigation, params }: PluginScreenProps) {
  const [narrow, setNarrow] = useState(false);
  const compact = layout.compact || narrow;
  const [state, setState] = useState<{ rooms: RoomView[]; badges: Map<string, number> }>();
  const rooms = state?.rooms;
  const ui = useMemo(() => surface(theme, compact, state?.badges ?? new Map()), [theme, compact, state?.badges]);
  const [picked, setPicked] = useState<string | null>(params.room ?? null);
  const [collapsed, setCollapsed] = useState(false);
  const [order, setOrder] = useState<Order>("discussion");
  const [destination, jump] = useState<Destination>();
  const [sheet, setSheet] = useState<{ dialog: Dialog; owner?: string }>();
  const [error, setError] = useState<string | null>(null);
  const composer = useRef<ComposeActions>(null);
  const watch = useSubscription(roomsWatch, NO_INPUT, ({ rooms }) => {
    setState((prev) => ({ rooms, badges: assignBadges(rooms, prev?.badges) }));
  });
  const call = useRpc(roomsAct);
  const room = rooms?.find((r) => r.id === picked) ?? (compact ? undefined : rooms?.[0]);
  const problem = error ?? (watch.status === "error" ? watch.error.message : null);
  const dialog = sheet && sheet.owner === room?.id ? sheet.dialog : undefined;

  const open = useCallback((id: string | null, seq?: number) => {
    setPicked(id);
    jump(id && seq !== undefined ? { roomId: id, seq } : undefined);
    setSheet(undefined);
    setError(null);
  }, []);
  const show = (next?: Dialog) => {
    setSheet(next ? { dialog: next, owner: room?.id } : undefined);
    setError(null);
  };
  const act: Act = useCallback(
    async (input) => {
      if (input.type !== "seen") setError(null);
      try {
        const result = await call(input);
        if (input.type === "create" && result.roomId) open(result.roomId);
        if (input.type === "remove") open(null);
        if (result.receipt) {
          const { delivery, warnings = [], seq } = result.receipt;
          const failed = delivery.filter((d) => d.status === "failed").map((d) => "@" + d.handle);
          const pending = delivery.some((d) => d.status === "pending");
          if (warnings.includes("unconfirmed"))
            setError(`消息 #${seq} 已保存，部分投递结果未能保存。请勿重复发送。`);
          else if (warnings.includes("budget")) setError("本次重试未执行，唤醒额度不足。请先恢复房间。");
          else if (failed.length)
            setError(`消息 #${seq} 已保存，${failed.join("、")} 投递失败，可在原消息处重试。`);
          else if (pending) setError(`消息 #${seq} 已保存，部分投递尚未确认，请勿重复发送。`);
          else if (warnings.includes("author_left")) setError(`消息 #${seq} 已保存，原作者已离开，未向其投递。`);
        }
        return true;
      } catch (failure) {
        const reason = failure instanceof Error ? failure.message : String(failure);
        setError(
          reason.includes(SAVE_ERROR)
            ? input.type === "post"
              ? "保存失败，消息未发出。草稿已保留，请检查数据目录后重试。"
              : "保存失败，未更改房间。请检查数据目录后重试。"
            : reason,
        );
        return false;
      }
    },
    [call, open],
  );

  useEffect(() => {
    const seq = Number(params.seq);
    open(params.room ?? null, Number.isSafeInteger(seq) && seq > 0 ? seq : undefined);
  }, [params.room, params.seq, open]);
  const engage = () => {
    if (room && picked !== room.id) setPicked(room.id);
  };

  return (
    <Surface.Provider value={ui}>
      <View
        style={{ ...flex, backgroundColor: ui.canvas }}
        onLayout={(e) => setNarrow(e.nativeEvent.layout.width < 740)}
      >
        {problem && !dialog && (
          <View style={{ ...row, gap: 8, paddingHorizontal: ui.pad, backgroundColor: ui.panel }}>
            <Text style={{ ...flex, color: ui.danger, fontSize: ui.small }}>{problem}</Text>
            <Action icon="X" label="关闭错误提示" tone="quiet" onPress={() => setError(null)} />
          </View>
        )}
        <View style={{ ...flex, flexDirection: "row" }}>
          {rooms && (compact ? !room : !collapsed || !rooms.length) && (
            <Sidebar
              rooms={rooms}
              room={room}
              open={open}
              collapse={() => setCollapsed(true)}
              create={() => show("create")}
              showMentions={() => show("mentions")}
              add={() => show("add")}
              select={(member) => show({ member })}
            />
          )}
          {room ? (
            <View key={room.id} style={flex} onPointerDown={engage} onTouchStart={engage}>
              <Header
                room={room}
                act={act}
                show={show}
                back={() => open(null)}
                expand={collapsed ? () => setCollapsed(false) : undefined}
              />
              <Transcript
                room={room}
                order={order}
                changeOrder={setOrder}
                destination={destination}
                act={act}
                active={picked === room.id && !dialog}
                reply={(message) => composer.current?.reply(message)}
                more={(message) => show({ message })}
                select={(member) => show({ member })}
              />
              <Composer room={room} act={act} ref={composer} />
            </View>
          ) : (
            (!rooms || !compact) && (
              <View style={{ ...flex, alignItems: "center", justifyContent: "center", gap: 14 }}>
                <Icon name="MessagesSquare" size={28} color={ui.muted} />
                <Text style={{ color: ui.muted, fontSize: ui.base }}>
                  {rooms ? "创建房间，邀请 Agent 一起讨论。" : "正在加载房间…"}
                </Text>
                {rooms && <Action label="创建第一个房间" tone="primary" onPress={() => show("create")} />}
              </View>
            )
          )}
        </View>
        {dialog && (
          <Dialogs
            dialog={dialog}
            change={show}
            room={room}
            rooms={rooms ?? []}
            hostId={host.id}
            open={open}
            navigate={navigation ? (agentId) => navigation.openAgent({ agentId }) : undefined}
            composer={composer}
            act={act}
            error={error}
            fail={setError}
          />
        )}
      </View>
    </Surface.Provider>
  );
}
