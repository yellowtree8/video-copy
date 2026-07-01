import path from "node:path";
import fs from "node:fs/promises";
import { VideoCandidate } from "./types.js";
import { ensureDir, parseDuration, parseUploadDate, safeSlug, scoreVideo, spawnAsync } from "./utils.js";
import { cuesToSrt, cuesToVtt, parseSubtitleText } from "./subtitles.js";

const ROOT_DATA_DIR = path.resolve(process.cwd(), "data");

export async function searchVideos(params: {
  query: string;
  maxResults: number;
  weightPopularity: number;
  weightFreshness: number;
}): Promise<VideoCandidate[]> {
  const bin = process.env.YTDLP_BIN ?? "yt-dlp";
  const searchExpr = `ytsearch${params.maxResults}:${params.query}`;
  const { stdout } = await spawnAsync(bin, ["-J", "--flat-playlist", searchExpr]);
  const payload = JSON.parse(stdout) as {
    entries?: Array<Record<string, unknown>>;
  };

  const entries = payload.entries ?? [];
  const candidates: VideoCandidate[] = entries
    .map((entry) => normalizeEntry(entry, params.weightPopularity, params.weightFreshness))
    .filter((item): item is VideoCandidate => Boolean(item));

  return candidates.sort((a, b) => b.score - a.score).slice(0, params.maxResults);
}

export async function analyzeVideo(candidate: VideoCandidate): Promise<{
  cues: ReturnType<typeof parseSubtitleText>;
  subtitleSrt: string;
  subtitleVtt: string;
  sourcePath?: string;
  title: string;
}> {
  const jobDir = await createJobDir(candidate);
  const bin = process.env.YTDLP_BIN ?? "yt-dlp";
  const outTemplate = "%(title).80s.%(ext)s";

  await spawnAsync(bin, [
    "--skip-download",
    "--write-auto-subs",
    "--write-subs",
    "--sub-langs",
    "en.*,en,ja.*,ja,zh.*,zh",
    "--sub-format",
    "vtt/srt",
    "-o",
    outTemplate,
    candidate.url
  ], { cwd: jobDir });

  const subtitleFile = await findSubtitleFile(jobDir);
  if (!subtitleFile) {
    throw new Error("未找到可用字幕。该视频可能没有公开字幕。");
  }

  const subtitleText = await fs.readFile(subtitleFile, "utf8");
  const cues = parseSubtitleText(subtitleText);
  const subtitleSrt = cuesToSrt(cues);
  const subtitleVtt = cuesToVtt(cues);
  return { cues, subtitleSrt, subtitleVtt, sourcePath: subtitleFile, title: candidate.title };
}

export async function renderVideoWithSubtitles(params: {
  candidate: VideoCandidate;
  subtitleSrtPath: string;
}): Promise<{ renderedVideo?: string }> {
  const jobDir = path.dirname(params.subtitleSrtPath);
  const ytDlp = process.env.YTDLP_BIN ?? "yt-dlp";
  const ffmpeg = process.env.FFMPEG_BIN ?? "ffmpeg";
  const videoFile = `${safeSlug(params.candidate.title)}.mp4`;

  await spawnAsync(ytDlp, [
    "-f",
    "bv*+ba/b",
    "-o",
    videoFile,
    params.candidate.url
  ], { cwd: jobDir });

  const renderedFile = `${safeSlug(params.candidate.title)}.zh.mp4`;
  await spawnAsync(ffmpeg, [
    "-y",
    "-i",
    videoFile,
    "-vf",
    `subtitles=${path.basename(params.subtitleSrtPath)}`,
    "-c:v",
    "libx264",
    "-crf",
    "20",
    "-preset",
    "veryfast",
    "-c:a",
    "copy",
    renderedFile
  ], { cwd: jobDir });

  return { renderedVideo: renderedFile };
}

async function createJobDir(candidate: VideoCandidate): Promise<string> {
  const dir = path.join(ROOT_DATA_DIR, "jobs", `${safeSlug(candidate.id)}-${Date.now()}`);
  await ensureDir(dir);
  return dir;
}

async function findSubtitleFile(dir: string): Promise<string | undefined> {
  const files = await fs.readdir(dir);
  const preferred = files.find((file) => /\.vtt$/i.test(file) || /\.srt$/i.test(file));
  return preferred ? path.join(dir, preferred) : undefined;
}

function normalizeEntry(entry: Record<string, unknown>, popularityWeight: number, freshnessWeight: number): VideoCandidate | null {
  const id = String(entry.id ?? entry.url ?? "");
  const title = String(entry.title ?? "").trim();
  const url = entry.webpage_url ? String(entry.webpage_url) : `https://www.youtube.com/watch?v=${id}`;
  if (!id || !title) return null;

  const viewCount = Number(entry.view_count ?? entry.views ?? 0) || 0;
  const publishedAt = formatDateFromUploadDate(entry.upload_date ? String(entry.upload_date) : undefined);
  const durationSeconds = parseDuration(entry.duration ? String(entry.duration) : undefined);
  const score = scoreVideo({
    viewCount,
    publishedAt,
    weightPopularity: popularityWeight,
    weightFreshness: freshnessWeight
  });

  return {
    id,
    title,
    url,
    channel: String(entry.channel ?? entry.uploader ?? entry.channel_id ?? "Unknown"),
    thumbnail: String(entry.thumbnail ?? `https://i.ytimg.com/vi/${id}/hqdefault.jpg`),
    durationSeconds,
    viewCount,
    publishedAt,
    score,
    description: typeof entry.description === "string" ? entry.description : undefined,
    language: typeof entry.language === "string" ? entry.language : undefined
  };
}

function formatDateFromUploadDate(raw: string | undefined): string | null {
  const date = parseUploadDate(raw);
  return date ? date.toISOString() : null;
}
