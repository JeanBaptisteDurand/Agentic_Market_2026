/**
 * SRT subtitles: a strict, small parser. Cue times are on the promo's timeline.
 */
import { LIMITS } from "../limits.ts";
import { WorkerError } from "./errors.ts";
import { toDisplayText } from "./text.ts";

export type Cue = {
  /** Seconds. */
  start: number;
  end: number;
  /** Display text (printable ASCII, lines separated by "\n"). */
  text: string;
};

const TIME_LINE =
  /^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})(?:\s.*)?$/;

/** Parses SRT text into cues sorted by start time. Throws BAD_SUBTITLES. */
export function parseSrt(input: string): Cue[] {
  if (Buffer.byteLength(input, "utf8") > LIMITS.maxSubtitlesBytes) {
    throw new WorkerError("BAD_SUBTITLES", `subtitles: more than ${LIMITS.maxSubtitlesBytes} bytes`);
  }
  const text = input.replace(/^\u{FEFF}/u, "").replace(/\r\n?/g, "\n");
  const blocks = text.split(/\n[ \t]*\n/).map((block) => block.trim()).filter((block) => block.length > 0);
  const cues: Cue[] = [];
  blocks.forEach((block, index) => {
    const where = `subtitles: cue ${index + 1}`;
    const lines = block.split("\n").map((line) => line.trim());
    let cursor = 0;
    if (/^\d+$/.test(lines[0] ?? "")) cursor = 1;
    const match = TIME_LINE.exec(lines[cursor] ?? "");
    if (!match) throw new WorkerError("BAD_SUBTITLES", `${where}: missing or malformed time line`);
    const start = toSeconds(match.slice(1, 5), where);
    const end = toSeconds(match.slice(5, 9), where);
    if (end <= start) throw new WorkerError("BAD_SUBTITLES", `${where}: end is not after start`);
    const body = lines
      .slice(cursor + 1)
      .join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/\{\\[^}]*\}/g, "");
    const display = toDisplayText(body);
    if (display.length === 0) return;
    cues.push({ start, end, text: display });
  });
  if (cues.length > LIMITS.maxSubtitleCues) {
    throw new WorkerError("BAD_SUBTITLES", `subtitles: more than ${LIMITS.maxSubtitleCues} cues`);
  }
  return cues
    .map((cue, order) => ({ cue, order }))
    .sort((a, b) => a.cue.start - b.cue.start || a.order - b.order)
    .map(({ cue }) => cue);
}

/** [hours, minutes, seconds, fraction] as matched; "1,5" is 1.5 s. */
function toSeconds(parts: (string | undefined)[], where: string): number {
  const [h, m, s, fraction] = parts;
  if (h === undefined || m === undefined || s === undefined || fraction === undefined) {
    throw new WorkerError("BAD_SUBTITLES", `${where}: malformed time`);
  }
  const minutes = Number(m);
  const seconds = Number(s);
  if (minutes > 59 || seconds > 59) throw new WorkerError("BAD_SUBTITLES", `${where}: malformed time`);
  return Number(h) * 3600 + minutes * 60 + seconds + Number(fraction.padEnd(3, "0")) / 1000;
}
