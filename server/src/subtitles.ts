import { Cue } from "./types.js";
import { formatSrtTimestamp, stripHtml } from "./utils.js";

export function parseSubtitleText(text: string): Cue[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.includes("-->")) {
    return normalized.includes("WEBVTT") ? parseVtt(normalized) : parseSrt(normalized);
  }
  return parsePlain(normalized);
}

function parsePlain(text: string): Cue[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => stripHtml(line).trim())
    .filter(Boolean);
  return lines.map((line, index) => ({
    index: index + 1,
    start: index * 3,
    end: index * 3 + 2.5,
    text: line
  }));
}

export function parseVtt(vtt: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = vtt.replace(/\r/g, "").split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2 || lines[0] === "WEBVTT") continue;
    const timingLineIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingLineIndex === -1) continue;
    const [startRaw, endRaw] = lines[timingLineIndex].split("-->").map((part) => part.trim().split(" ")[0]);
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    const text = lines.slice(timingLineIndex + 1).map(stripHtml).join(" ").trim();
    if (!text) continue;
    cues.push({
      index: cues.length + 1,
      start,
      end,
      text
    });
  }
  return cues;
}

export function parseSrt(srt: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = srt.replace(/\r/g, "").split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex === -1) continue;
    const [startRaw, endRaw] = lines[timingIndex].split("-->").map((part) => part.trim().replace(",", "."));
    const start = parseTimestamp(startRaw);
    const end = parseTimestamp(endRaw);
    const text = lines.slice(timingIndex + 1).map(stripHtml).join(" ").trim();
    if (!text) continue;
    cues.push({
      index: cues.length + 1,
      start,
      end,
      text
    });
  }
  return cues;
}

export function cuesToSrt(cues: Cue[]): string {
  return cues
    .map((cue, index) => {
      const text = cue.translatedText?.trim() || cue.text.trim();
      return [
        String(index + 1),
        `${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}`,
        text
      ].join("\n");
    })
    .join("\n\n");
}

export function cuesToVtt(cues: Cue[]): string {
  const body = cues
    .map((cue) => {
      const text = cue.translatedText?.trim() || cue.text.trim();
      return [
        `${formatVttTimestamp(cue.start)} --> ${formatVttTimestamp(cue.end)}`,
        text
      ].join("\n");
    })
    .join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

function parseTimestamp(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length < 2 || parts.length > 3) return 0;
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) ? total : 0;
}

function formatVttTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.floor(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}
