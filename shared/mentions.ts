export const HUMAN = "human";

export type Mention = { start: number; end: number; handle: string };

function endOfCode(text: string, start: number, delimiter: string) {
  const from = start + delimiter.length;
  const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  if (delimiter.length >= 3 && /^[ \t]*(?:>[ \t]*)*$/.test(before)) {
    // A matching run in a string inside a fence does not end the block.
    const closing = new RegExp(
      "^[ \\t]*(?:>[ \\t]*)*" + delimiter[0] + "{" + delimiter.length + ",}[ \\t]*\\r?$",
      "gm",
    );
    closing.lastIndex = from;
    if (closing.test(text)) return closing.lastIndex;
    const firstLine = text.indexOf("\n", from);
    if (firstLine !== -1 && !text.slice(from, firstLine).includes(delimiter)) return text.length;
  }
  const runs = delimiter[0] === "`" ? /`+/g : /~+/g;
  runs.lastIndex = from;
  for (let close; (close = runs.exec(text));) {
    if (close[0] === delimiter) return runs.lastIndex;
  }
  return text.length;
}

/** Ranges in the original string, also used for highlighting and completion.
 * An empty handle is an unfinished @, never a recipient. */
export function scanMentions(text: string): Mention[] {
  const found: Mention[] = [];
  if (!text.includes("@")) return found;
  // Consume literal spans before looking for handles. Keep unmatched code
  // delimiters literal through the end while the user is still typing.
  const tokens =
    /\\[\s\S]|`+|~{3,}|!?\[[^\[\]\n]*\](?:\(|\[)|<[^<>\n]*>|(?:\b[a-z][a-z0-9+.-]{0,30}:\/\/|www\.|mailto:)\S+|@[a-z0-9_-]*/gi;
  for (let match; (match = tokens.exec(text));) {
    const [token] = match;
    const start = match.index;
    if (token[0] === "`" || token[0] === "~") {
      tokens.lastIndex = endOfCode(text, start, token);
      continue;
    }
    if (token.startsWith("[") || token.startsWith("![")) {
      const open = token.at(-1);
      const close = open === "(" ? ")" : "]";
      let depth = 1;
      while (depth && tokens.lastIndex < text.length) {
        const next = text[tokens.lastIndex++];
        if (next === "\\") tokens.lastIndex++;
        else if (next === open) depth++;
        else if (next === close) depth--;
      }
      continue;
    }
    if (token[0] !== "@") continue;
    const end = tokens.lastIndex;
    // Do not match the domain of an email, part of a path, package name
    // or a prefix of a longer identifier. Allow adjacent CJK punctuation.
    if (/[a-z0-9_.+%/@#=-]/i.test(text[start - 1] ?? "")) continue;
    if (/^(?:[\/@]|\.[a-z0-9])/i.test(text.slice(end, end + 2))) continue;
    const handle = token.slice(1).toLowerCase();
    if (handle && !/^[a-z0-9][a-z0-9-]*$/.test(handle)) continue;
    found.push({ start, end, handle });
  }
  return found;
}

export function mentions(text: string): Set<string> {
  return new Set(
    scanMentions(text)
      .map((token) => token.handle)
      .filter(Boolean),
  );
}

export function completion(text: string): string | undefined {
  const last = scanMentions(text).at(-1);
  return last?.end === text.length ? last.handle : undefined;
}

type Member = { agentId: string; handle: string };
type Options = {
  parent?: { agentId?: string | null; from: string };
  quiet?: boolean;
  wakeAll?: boolean;
};

/** Shared by the composer and the authoritative server-side routing decision. */
export function audience<T extends Member>(
  members: T[],
  authorId: string | null,
  text: string,
  { parent, quiet, wakeAll }: Options = {},
) {
  const names = new Set(scanMentions(text).map((token) => token.handle));
  const known = new Set([HUMAN, "all", ...members.map((m) => m.handle)]);
  const unknown = quiet ? [] : [...names].filter((name) => !known.has(name));
  const original = parent?.agentId;
  const departed = !!original && !members.some((m) => m.agentId === original);
  // A literal @ (e.g. in an example) or a reply never falls back to a broadcast.
  const all = wakeAll || names.has("all") || (!authorId && !parent && !text.includes("@"));
  const targets =
    quiet || unknown.length
      ? []
      : members.filter((m) => m.agentId !== authorId && (all || m.agentId === original || names.has(m.handle)));
  return { targets, unknown, departed, notifyHuman: !!authorId && !quiet && names.has(HUMAN) };
}
