/**
 * Where and when text is burned: segment captions at the top, subtitle cues at the bottom.
 * Pure: returns the images and their placement in whole frames.
 */
import type { FitResult } from "./fit.ts";
import type { Cue } from "./srt.ts";
import { type TextImage, maxCharsPerLine, renderTextBox, wrapText } from "./text.ts";

export type PlacedText = {
  kind: "caption" | "subtitle";
  image: TextImage;
  x: number;
  y: number;
  /** First frame shown, and the frame after the last one. */
  startFrame: number;
  endFrame: number;
};

const CAPTION_LINES = 2;
const SUBTITLE_LINES = 3;

export function placeTexts(
  fit: FitResult,
  cues: readonly Cue[],
  frame: { width: number; height: number },
  fps: number,
): PlacedText[] {
  const scale = frame.height >= 720 ? 4 : 3;
  const sideMargin = even(Math.round(frame.width * 0.05));
  const edgeMargin = even(Math.round(frame.height * 0.06));
  const maxChars = maxCharsPerLine(frame.width, scale, sideMargin);
  const centred = (image: TextImage): number => Math.max(0, even(Math.floor((frame.width - image.width) / 2)));
  const placed: PlacedText[] = [];

  let start = 0;
  for (const segment of fit.segments) {
    if (segment.caption) {
      const image = renderTextBox(wrapText(segment.caption, maxChars, CAPTION_LINES), scale);
      placed.push({
        kind: "caption",
        image,
        x: centred(image),
        y: edgeMargin,
        startFrame: start,
        endFrame: start + segment.outFrames,
      });
    }
    start += segment.outFrames;
  }

  for (const cue of cues) {
    const startFrame = Math.max(0, Math.round(cue.start * fps));
    const endFrame = Math.min(fit.totalFrames, Math.round(cue.end * fps));
    if (endFrame <= startFrame) continue;
    const image = renderTextBox(wrapText(cue.text, maxChars, SUBTITLE_LINES), scale);
    placed.push({
      kind: "subtitle",
      image,
      x: centred(image),
      y: Math.max(0, even(frame.height - image.height - edgeMargin)),
      startFrame,
      endFrame,
    });
  }
  return placed;
}

function even(n: number): number {
  return n - (n % 2);
}
