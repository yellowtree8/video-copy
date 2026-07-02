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
  const ytDlp = getYtDlpCommand();
  const searchExpr = `ytsearch${params.maxResults}:${params.query}`;
  const { stdout } = await spawnAsync(ytDlp.command, [...ytDlp.args, "-J", "--flat-playlist", searchExpr]);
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
  const ytDlp = getYtDlpCommand();
  const outTemplate = "%(title).80s.%(ext)s";
  const metadata = await fetchVideoMetadata(candidate.url, ytDlp);
  const subtitleAttempts = buildSubtitleLanguageAttempts(metadata);
  let lastError: string | undefined;

  for (const subtitleLang of subtitleAttempts) {
    try {
      await spawnAsync(
        ytDlp.command,
        [
          ...ytDlp.args,
          "--skip-download",
          "--write-auto-subs",
          "--write-subs",
          "--sub-format",
          "vtt/srt",
          "--sleep-subtitles",
          "2",
          "--sleep-requests",
          "1",
          "--retries",
          "5",
          ...(subtitleLang ? ["--sub-langs", subtitleLang] : []),
          "-o",
          outTemplate,
          candidate.url
        ],
        { cwd: jobDir }
      );
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (!shouldRetrySubtitleFetch(lastError)) {
        throw error;
      }
    }
  }

  const subtitleFile = await findSubtitleFile(jobDir);
  if (!subtitleFile) {
    throw new Error(
      `No subtitles found. Tried: ${subtitleAttempts.map((value) => value ?? "auto").join(", ")}. Last error: ${lastError ?? "unknown"}`
    );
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
  const ytDlp = getYtDlpCommand();
  const ffmpeg = process.env.FFMPEG_BIN ?? "ffmpeg";
  const outputTemplate = `${safeSlug(params.candidate.title)}.%(ext)s`;

  const ffmpegArgs: string[] = [];
  if (process.env.FFMPEG_BIN) {
    ffmpegArgs.push("--ffmpeg-location", process.env.FFMPEG_BIN);
  }

  await spawnAsync(ytDlp.command, [
    ...ytDlp.args,
    ...ffmpegArgs,
    "-f",
    "bv*+ba/b",
    "--merge-output-format",
    "mp4",
    "-o",
    outputTemplate,
    params.candidate.url
  ], { cwd: jobDir });

  // 查找实际下载的视频文件（yt-dlp 可能因格式限制产生不同扩展名）
  const files = await fs.readdir(jobDir);
  const videoExtensions = [".mp4", ".webm", ".mkv"];
  const videoFile = files.find(
    (f) => f.startsWith(safeSlug(params.candidate.title)) && videoExtensions.some((ext) => f.endsWith(ext))
  );
  if (!videoFile) {
    const allFiles = files.join(", ");
    throw new Error(`视频下载后未找到文件。目录内容: ${allFiles}`);
  }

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

function getYtDlpCommand(): { command: string; args: string[] } {
  const command = process.env.YTDLP_BIN?.trim() || "yt-dlp";
  const args = [
    ...parseArgs(process.env.YTDLP_ARGS),
    ...parseJsRuntimeArgs(process.env.YTDLP_JS_RUNTIMES)
  ];
  return { command, args };
}

function parseArgs(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

async function fetchVideoMetadata(url: string, ytDlp: { command: string; args: string[] }): Promise<VideoMetadata> {
  const { stdout } = await spawnAsync(ytDlp.command, [...ytDlp.args, "-J", "--skip-download", url]);
  return JSON.parse(stdout) as VideoMetadata;
}

function buildSubtitleLanguageAttempts(metadata: VideoMetadata): Array<string | null> {
  const available = normalizeAvailableLanguages(metadata);
  const preferred = ["en", "en-us", "en-gb"];
  const attempts: Array<string | null> = [];

  for (const lang of preferred) {
    const match = findMatchingLanguage(available, lang);
    if (match && !attempts.includes(match)) {
      attempts.push(match);
    }
  }

  for (const lang of available) {
    if (!attempts.includes(lang)) {
      attempts.push(lang);
    }
  }

  if (!attempts.length) {
    attempts.push(null);
  }

  return attempts;
}

function parseJsRuntimeArgs(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return ["--js-runtimes", raw.trim()];
}

function normalizeAvailableLanguages(metadata: VideoMetadata): string[] {
  return [
    ...Object.keys(metadata.subtitles ?? {}),
    ...Object.keys(metadata.automatic_captions ?? {})
  ].map((lang) => lang.toLowerCase());
}

function findMatchingLanguage(available: string[], preferred: string): string | null {
  if (available.includes(preferred)) return preferred;
  for (const candidate of available) {
    if (candidate.startsWith(`${preferred}-`) || candidate.startsWith(`${preferred}_`)) {
      return candidate;
    }
  }
  return null;
}

function shouldRetrySubtitleFetch(message: string): boolean {
  return /429|Too Many Requests|HTTP Error 429|no subtitles|subtitle/i.test(message);
}

type VideoMetadata = {
  subtitles?: Record<string, unknown>;
  automatic_captions?: Record<string, unknown>;
};
