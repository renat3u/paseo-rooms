import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  type ComponentProps,
  type ComponentRef,
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Text, View } from "react-native";
import { audience, completion } from "../shared/mentions";
import { MESSAGE_MAX, type RoomMessage, type RoomView } from "../shared/rooms";
import { author, excerpt, mentionOptions } from "./discussions";
import { type Act, Action, flex, row, useSurface } from "./ui";

export type ComposeActions = {
  reply(message: RoomMessage): void;
  mention(handle: string): void;
};

const itemHeight = 38;
const windowHeight = 5 * itemHeight;

export const Composer = forwardRef<ComposeActions, { room: RoomView; act: Act }>(function Composer(
  { room, act },
  ref,
) {
  const ui = useSurface();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const menu = useRef<ComponentRef<typeof ScrollView>>(null);
  const [reply, setReply] = useState<RoomMessage | null>(null);
  const [draft, setDraft] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const [choice, setChoice] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const request = useRef<{ signature: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const part = quiet ? undefined : completion(draft);
  const { targets, unknown, departed } = audience(room.members, null, draft, {
    parent: reply ?? undefined,
    quiet,
  });
  const expired = !!reply && !room.messages.some((m) => m.seq === reply.seq);
  const problem = expired
    ? "原消息已过期，请重新选择或取消回复"
    : unknown.length
      ? `请确认提及 ${unknown.map((m) => "@" + m).join("、")}`
      : null;
  const names =
    targets.length === room.members.length && targets.length > 1
      ? `全部 ${targets.length} 位成员`
      : targets.map((m) => "@" + m.handle).join("、");
  const destination = !names
    ? departed && !quiet
      ? "原作者已离开，不唤醒成员"
      : "不唤醒成员"
    : `${room.paused === "manual" ? "恢复后唤醒" : "将唤醒"} ${names}`;
  const options = dismissed || part === undefined ? [] : mentionOptions(room, part);
  const selected = Math.min(choice ?? options.length - 1, options.length - 1);
  const update = (value: string) => {
    setDraft(value);
    setChoice(null);
    setDismissed(false);
  };
  const mention = (handle: string) => {
    if (inFlight.current) return;
    setQuiet(false);
    const prefix = draft && !/\s$/.test(draft) ? `${draft} ` : draft;
    update(`${prefix}@${handle}${handle ? " " : ""}`);
    field.current?.focus();
  };
  useImperativeHandle(ref, () => ({
    reply(message) {
      if (inFlight.current) return;
      setReply(message);
      setQuiet(false);
      setDismissed(true);
      field.current?.focus();
    },
    mention,
  }));
  useEffect(() => {
    if (selected >= 0)
      menu.current?.scrollTo({ y: Math.max(0, (selected + 1) * itemHeight - windowHeight), animated: false });
  }, [selected]);

  const complete = (handle: string) => {
    update(`${draft.slice(0, draft.length - (part?.length ?? 0))}${handle} `);
    field.current?.focus();
  };
  const send = async () => {
    if (inFlight.current || problem || !draft.trim() || draft.length > MESSAGE_MAX) return;
    const signature = JSON.stringify([room.id, draft.trim(), reply?.seq, quiet]);
    if (request.current?.signature !== signature) {
      request.current = { signature, id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` };
    }
    inFlight.current = true;
    setSending(true);
    try {
      const ok = await act({
        type: "post",
        roomId: room.id,
        text: draft,
        replyTo: reply?.seq,
        quiet,
        recipients: targets.map((m) => m.agentId),
        requestId: request.current.id,
      });
      if (ok) {
        request.current = null;
        update("");
        setReply(null);
        setQuiet(false);
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };
  const submit = () => {
    if (selected >= 0) complete(options[selected].handle);
    else void send();
  };
  const keyPress: ComponentProps<typeof TextInput>["onKeyPress"] = (event) => {
    const key = event.nativeEvent.key;
    if (sending) return;
    if (key === "Escape") {
      if (selected >= 0) setDismissed(true);
      else if (reply) setReply(null);
      else return;
    } else if (selected < 0) return;
    else if (key === "ArrowUp" || key === "ArrowDown") {
      setChoice((selected + options.length + (key === "ArrowUp" ? -1 : 1)) % options.length);
    } else if (key === "Tab") complete(options[selected].handle);
    else return;
    event.preventDefault();
  };
  const small = { color: ui.muted, fontSize: ui.small };
  const horizontal = ui.compact ? 11 : 15;
  return (
    <View style={{ paddingHorizontal: ui.pad, paddingTop: 8, paddingBottom: ui.compact ? 13 : 22 }}>
      {options.length > 0 && (
        <ScrollView
          ref={menu}
          style={{
            position: "absolute",
            bottom: "100%",
            left: ui.pad,
            right: ui.pad,
            maxHeight: windowHeight,
            backgroundColor: ui.canvas,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: ui.line,
          }}
          keyboardShouldPersistTaps="handled"
        >
          {options.map((opt, i) => (
            <Action
              key={opt.handle}
              label={`提及 @${opt.handle}，${opt.title}`}
              onPress={() => complete(opt.handle)}
              active={i === selected}
              style={{ height: itemHeight, justifyContent: "flex-start", paddingHorizontal: 12 }}
            >
              <Icon name="AtSign" size={15} color={ui.muted} />
              <Text numberOfLines={1} style={{ color: ui.ink, fontSize: ui.base }}>
                {opt.handle}
              </Text>
              <Text numberOfLines={1} style={{ ...small, flexShrink: 1 }}>
                {opt.title}
              </Text>
            </Action>
          ))}
        </ScrollView>
      )}
      {draft.length > MESSAGE_MAX && <Text style={{ color: ui.danger }}>消息最多 {MESSAGE_MAX} 字符</Text>}
      <View
        style={{
          paddingHorizontal: horizontal,
          backgroundColor: ui.canvas,
          borderColor: focused ? ui.muted : ui.line,
          borderWidth: 1,
          borderRadius: 13,
          shadowColor: ui.ink,
          shadowOffset: { width: 0, height: 2 },
          shadowRadius: 5,
          shadowOpacity: 0.07,
        }}
      >
        {reply && (
          <View style={{ borderBottomColor: ui.line, borderBottomWidth: 1, paddingVertical: ui.compact ? 5 : 4 }}>
            <View style={{ ...row, gap: 6 }}>
              <Icon name="Reply" size={15} color={ui.muted} />
              <Text style={small}>回复</Text>
              <Text
                style={{ ...small, color: ui.ink, fontWeight: "600", maxWidth: ui.compact ? "60%" : "38%" }}
                numberOfLines={1}
              >
                {author(room, reply)}
              </Text>
              {!ui.compact && (
                <View style={{ backgroundColor: ui.line, width: 1, height: 13, marginHorizontal: 5 }} />
              )}
              <View style={flex}>
                {!ui.compact && (
                  <Text style={small} numberOfLines={1}>
                    {excerpt(reply)}
                  </Text>
                )}
              </View>
              <Action icon="X" tone="quiet" label="取消回复" disabled={sending} onPress={() => setReply(null)} />
            </View>
            {ui.compact && (
              <Text style={[small, { paddingBottom: 3 }]} numberOfLines={2}>
                {excerpt(reply)}
              </Text>
            )}
          </View>
        )}
        <View style={{ ...row, gap: 8, minHeight: ui.compact ? 54 : 58 }}>
          <TextInput
            ref={field}
            editable={!sending}
            accessibilityLabel="给房间发消息"
            value={draft}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onChangeText={update}
            onSubmitEditing={submit}
            onKeyPress={keyPress}
            placeholderTextColor={ui.muted}
            placeholder={ui.compact ? "发消息，@ 提及成员" : "给房间发消息，@ 指定唤醒的成员"}
            style={{
              ...flex,
              color: ui.ink,
              fontSize: ui.compact ? ui.base : ui.base + 1,
              paddingVertical: 8,
              outlineWidth: 0,
              outlineStyle: "solid",
              outlineColor: "transparent",
            }}
            submitBehavior="submit"
            blurOnSubmit={false}
          />
          <Action icon="AtSign" label="提及成员" tone="quiet" disabled={sending} onPress={() => mention("")} />
          <Action
            icon="ArrowUp"
            label="发送"
            tone="primary"
            disabled={sending || !draft.trim() || draft.length > MESSAGE_MAX || (!!problem && selected < 0)}
            style={{ minWidth: 33, minHeight: 33, borderRadius: 9 }}
            onPress={submit}
          />
        </View>
        {(reply || draft.trim().length > 0) && (
          <View style={{ ...row, gap: 8, paddingBottom: 6 }}>
            <Text style={{ ...small, ...flex, color: problem && selected < 0 ? ui.danger : ui.muted }}>
              {problem ?? destination}
            </Text>
            <Action
              label="仅发送，不唤醒"
              icon={quiet ? "SquareCheck" : "Square"}
              tone="quiet"
              text
              active={quiet}
              disabled={sending || expired}
              onPress={() => {
                setQuiet(!quiet);
                setDismissed(true);
              }}
              style={{ paddingHorizontal: 4, minHeight: 28 }}
            />
          </View>
        )}
      </View>
    </View>
  );
});
