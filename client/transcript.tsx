import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import type { RoomMember, RoomMessage, RoomView } from "../shared/rooms";
import { arrange, dayKey, dayLabel, type Order } from "./discussions";
import { Post } from "./post";
import { longPost, type Position, visibleMentions } from "./visibility";
import { type Act, Action, flex, row, Sheet, useSurface } from "./ui";

export type Destination = { roomId: string; seq: number };

export function Transcript({
  room,
  order,
  changeOrder,
  destination,
  act,
  active,
  reply,
  more,
  select,
}: {
  room: RoomView;
  order: Order;
  changeOrder(mode: Order): void;
  destination?: Destination;
  act: Act;
  active: boolean;
  reply(message: RoomMessage): void;
  more(message: RoomMessage): void;
  select(member: RoomMember): void;
}) {
  const ui = useSurface();
  const [day, setDay] = useState<string>();
  const [pickingDate, pickDate] = useState(false);
  const [collapsed, setCollapsed] = useState(new Set<number>());
  const [highlight, setHighlight] = useState<{ seq: number }>();
  const [unread, setUnread] = useState<number>();
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const positions = useRef(new Map<number, Position>());
  const viewport = useRef<Position>({ y: 0, height: 0 });
  const progress = useRef(new Map<number, Position>());
  const [expanded, setExpanded] = useState(new Set<number>());
  const [foreground, setForeground] = useState(
    () => !AppState?.currentState || AppState.currentState === "active",
  );
  const inFlight = useRef(new Set<number>());
  const checkVisibility = useRef<() => void>(() => {});
  const following = useRef(true);
  const visited = useRef<Destination | undefined>(undefined);
  const pending = useRef<number | undefined>(undefined);
  const last = room.messages.at(-1);
  const latest = useRef(last?.seq);
  const { rows, roots, days } = useMemo(() => arrange(room.messages, order, day), [room.messages, order, day]);

  const visible = useMemo(
    () => rows.filter(({ message, root }) => message.seq === root || !collapsed.has(root)),
    [rows, collapsed],
  );

  useEffect(() => {
    const subscription = AppState?.addEventListener?.("change", (s) => setForeground(s === "active"));
    return () => subscription?.remove();
  }, []);

  useEffect(() => {
    const rendered = new Set(visible.map((r) => r.message.seq));
    for (const seq of positions.current.keys()) {
      if (!rendered.has(seq)) positions.current.delete(seq);
    }
    const mentions = visible.map((r) => r.message).filter((m) => m.unreadMention);
    for (const seq of progress.current.keys()) {
      if (!mentions.some((m) => m.seq === seq)) progress.current.delete(seq);
    }
    if (!active || !foreground || pickingDate || !mentions.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Wait for the scroll position to settle. A later subscription event,
    // filter, fold, modal, or room switch cancels the previous observation.
    const observe = () =>
      visibleMentions(mentions, positions.current, viewport.current, expanded, progress.current);
    checkVisibility.current = () => {
      clearTimeout(timer);
      if (!observe().length) return;
      timer = setTimeout(() => {
        const seqs = observe().filter((s) => !inFlight.current.has(s));
        if (!seqs.length) return;
        for (const s of seqs) inFlight.current.add(s);
        void act({ type: "seen", roomId: room.id, seqs }).finally(() => {
          for (const s of seqs) inFlight.current.delete(s);
        });
      }, 400);
    };
    checkVisibility.current();
    return () => {
      clearTimeout(timer);
      checkVisibility.current = () => {};
    };
  }, [active, foreground, pickingDate, visible, expanded, room.id, act]);

  const scrollTo = useCallback((seq: number) => {
    const y = positions.current.get(seq)?.y;
    if (y !== undefined) scroller.current?.scrollTo({ y: Math.max(0, y - 12), animated: false });
  }, []);
  const reveal = useCallback(
    (seq: number) => {
      const message = room.messages.find((m) => m.seq === seq);
      if (!message) return;
      if (longPost(message.text)) setExpanded((prev) => new Set(prev).add(seq));
      pending.current = seq;
      following.current = false;
      setUnread(undefined);
      // A jump should not reset unrelated folds or discard a matching date.
      const visibleRoot = roots.get(seq);
      if (visibleRoot === undefined) setDay(undefined);
      const root = visibleRoot ?? arrange(room.messages, order).roots.get(seq);
      if (root !== undefined && root !== seq) {
        setCollapsed((previous) => {
          if (!previous.has(root)) return previous;
          const next = new Set(previous);
          next.delete(root);
          return next;
        });
      }
      setHighlight({ seq });
    },
    [roots, room.messages, order],
  );
  useEffect(() => {
    if (destination?.roomId === room.id && destination !== visited.current) {
      visited.current = destination;
      reveal(destination.seq);
    }
  }, [destination, room.id, reveal]);
  useEffect(() => {
    if (highlight === undefined) return;
    // Layout events also handle a parent that was hidden by a date or fold.
    scrollTo(highlight.seq);
    const timer = setTimeout(() => {
      pending.current = undefined;
      setHighlight(undefined);
    }, 1600);
    return () => clearTimeout(timer);
  }, [highlight, scrollTo]);

  useEffect(() => {
    if (!last || latest.current === last.seq) return;
    latest.current = last.seq;
    if (last.kind === "human") {
      if (day && day !== dayKey(last.at)) setDay(undefined);
      if (last.replyTo !== undefined && order === "discussion") reveal(last.seq);
      else {
        following.current = true;
        scroller.current?.scrollToEnd({ animated: false });
      }
      return;
    }
    // New replies can appear in the middle. Avoid pulling a reader away
    // from an older message or silently burying a reply in a folded branch.
    if (!following.current || !roots.has(last.seq) || roots.get(last.seq) !== last.seq) setUnread(last.seq);
  }, [last, roots, day, order, reveal]);

  const chooseDay = (value?: string) => {
    pickDate(false);
    setDay(value);
    setHighlight(undefined);
    pending.current = undefined;
    following.current = true;
    setCollapsed(new Set());
  };
  const fold = (seq: number) => {
    following.current = false;
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };
  const followEnd = () => {
    if (following.current && pending.current === undefined) scroller.current?.scrollToEnd({ animated: false });
  };
  const toggleBody = (seq: number) => {
    // Expanding a long response changes the scroll range, not the latest post.
    following.current = false;
    pending.current = undefined;
    const start = positions.current.get(seq)?.y;
    if (start !== undefined && start < viewport.current.y) scrollTo(seq);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };
  const selectedDay = day ?? (days.length === 1 ? days[0] : undefined);
  const tab = (mode: Order, title: string, icon: string) => (
    <Action
      label={title}
      icon={icon}
      tone="quiet"
      active={order === mode}
      text
      style={{ paddingHorizontal: ui.compact ? 6 : 10, gap: ui.compact ? 4 : 7 }}
      onPress={() => changeOrder(mode)}
    />
  );

  return (
    <View style={flex}>
      <View style={{ ...row, marginHorizontal: ui.pad, minHeight: ui.compact ? 54 : 66, gap: ui.compact ? 4 : 7 }}>
        <Text style={{ color: ui.ink, fontSize: ui.base + 3, fontWeight: "600" }}>消息</Text>
        <View style={{ width: 1, height: 14, marginHorizontal: ui.compact ? 4 : 10, backgroundColor: ui.line }} />
        {tab("time", "按时间", "Clock")}
        {tab("discussion", "按讨论", "ListTree")}
        <View style={flex} />
        <Action label="选择日期" tone="quiet" onPress={() => pickDate(true)} style={{ flexShrink: 1 }}>
          {!ui.compact && <Icon name="Calendar" size={15} color={ui.muted} />}
          <Text style={{ fontSize: ui.small, color: ui.muted, flexShrink: 1 }} numberOfLines={1}>
            {selectedDay ? dayLabel(selectedDay) : "全部日期"}
          </Text>
          <Icon name="ChevronDown" size={12} color={ui.muted} />
        </Action>
      </View>
      <ScrollView
        ref={scroller}
        style={flex}
        contentContainerStyle={{ paddingHorizontal: ui.pad, paddingBottom: 10 }}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={80}
        onScroll={({ nativeEvent: e }) => {
          viewport.current = { y: e.contentOffset.y, height: e.layoutMeasurement.height };
          checkVisibility.current();
          following.current = e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 44;
        }}
        onLayout={({ nativeEvent: { layout } }) => {
          viewport.current.height = layout.height;
          followEnd();
          checkVisibility.current();
        }}
        onContentSizeChange={() => {
          followEnd();
          checkVisibility.current();
        }}
      >
        {rows.length === 0 && (
          <Text style={{ marginVertical: 20, color: ui.muted }}>
            {day
              ? "这一天没有消息。"
              : room.members.length
                ? "还没有消息。给房间发消息，或用 @ 提及某位成员。"
                : "先添加 Agent，再发消息开始讨论。"}
          </Text>
        )}
        {visible.map((item) => {
          const { message, root } = item;
          return (
            <Post
              key={message.seq}
              item={item}
              room={room}
              collapsed={collapsed.has(root)}
              highlighted={highlight?.seq === message.seq}
              onToggle={() => fold(root)}
              expanded={expanded.has(message.seq)}
              onExpand={() => toggleBody(message.seq)}
              retry={() => void act({ type: "retry", roomId: room.id, seq: message.seq })}
              onJump={reveal}
              onReply={() => reply(message)}
              onMore={() => more(message)}
              onMember={select}
              onPosition={(y, height) => {
                positions.current.set(message.seq, { y, height });
                checkVisibility.current();
                if (pending.current === message.seq) scrollTo(message.seq);
              }}
            />
          );
        })}
      </ScrollView>
      {unread !== undefined && (
        <View style={{ position: "absolute", bottom: 8, alignSelf: "center" }}>
          <Action text icon="ArrowDown" label="查看新消息" tone="primary" onPress={() => reveal(unread)} />
        </View>
      )}
      {pickingDate && (
        <Sheet title="选择日期" onClose={() => pickDate(false)}>
          <Action label="全部日期" active={!day} onPress={() => chooseDay()} />
          {days.map((key) => (
            <Action key={key} label={dayLabel(key)} active={day === key} onPress={() => chooseDay(key)} />
          ))}
        </Sheet>
      )}
    </View>
  );
}
