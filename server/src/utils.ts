import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

export function safeSlug(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[^\w\s.-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80) || "item";
}

export function formatSeconds(total: number): string {
  const secs = Math.max(0, Math.floor(total));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return [h, m, s]
    .map((part, index) => (index === 0 ? String(part).padStart(2, "0") : String(part).padStart(2, "0")))
    .join(":");
}

export function parseDuration(raw: string | undefined): number | null {
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) return null;
  const total = Number(raw);
  return Number.isFinite(total) ? total : null;
}

export function parseUploadDate(raw: string | undefined): Date | null {
  if (!raw || !/^\d{8}$/.test(raw)) return null;
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(4, 6)) - 1;
  const day = Number(raw.slice(6, 8));
  const date = new Date(Date.UTC(year, month, day));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function scoreVideo(params: {
  viewCount: number;
  publishedAt: string | null;
  weightPopularity: number;
  weightFreshness: number;
}): number {
  const popularityScore = Math.log10(Math.max(1, params.viewCount + 1));
  const freshnessScore = params.publishedAt ? freshnessFromDate(params.publishedAt) : 0.2;
  return params.weightPopularity * popularityScore + params.weightFreshness * freshnessScore;
}

function freshnessFromDate(dateLike: string): number {
  const date = new Date(dateLike);
  if (Number.isNaN(date.getTime())) return 0;
  const daysOld = Math.max(0, (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(0, 1 - Math.min(1, daysOld / 365));
}

export function ensureDir(dir: string): Promise<void> {
  return fs.mkdir(dir, { recursive: true }).then(() => undefined);
}

export function readJsonLines<T>(text: string): T[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

export function spawnAsync(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      windowsHide: true
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        reject(new Error(`找不到可执行命令: ${command}。请在 .env 里配置正确的 YTDLP_BIN，或者安装 yt-dlp 并加入 PATH。`));
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(`${command} exited with code ${code}\n${stderr}`));
    });
  });
}

export function formatSrtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.floor(seconds * 1000));
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function stripHtml(input: string): string {
  return input.replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

export function resolveFileUrl(filePath: string): string {
  return `/api/files/${encodeURIComponent(path.basename(path.dirname(filePath)))}/${encodeURIComponent(path.basename(filePath))}`;
}
