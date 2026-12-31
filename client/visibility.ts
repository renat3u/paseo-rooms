import type { RoomMessage } from "../shared/rooms";

export type Position = { y: number; height: number };
export function longPost(text: string) {
  return text.length > 1400 || text.split("\n", 29).length > 28;
}

/** Only rows actually present in the chosen order, filter and fold state
 * may be acknowledged. For a tall message require continuous coverage from
 * its start to its end, since Markdown does not expose mention coordinates. */
export function visibleMentions(
  messages: RoomMessage[],
  positions: Map<number, Position>,
  viewport: Position,
  expanded: Set<number>,
  progress: Map<number, Position>,
) {
  const seen: number[] = [];
  if (viewport.height <= 0) return seen;
  for (const message of messages) {
    const { seq, text, unreadMention } = message;
    if (!unreadMention) continue;
    const row = positions.get(seq);
    if (!row || row.height <= 0 || (longPost(text) && !expanded.has(seq))) {
      progress.delete(seq);
      continue;
    }
    const top = Math.max(0, viewport.y - row.y);
    const bottom = Math.min(row.height, viewport.y + viewport.height - row.y);
    if (bottom <= top) continue;
    if (row.height <= viewport.height) {
      if (top <= 2 && bottom >= row.height - 2) seen.push(seq);
      continue;
    }
    const previous = progress.get(seq);
    const covered = previous?.height === row.height ? previous.y : 0;
    if (top > covered + 2) continue;
    progress.set(seq, { y: Math.max(covered, bottom), height: row.height });
    if (bottom >= row.height - 2) seen.push(seq);
  }
  return seen;
}
