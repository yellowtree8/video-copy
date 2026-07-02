import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Cue, JobRecord, ProcessRequest, SubtitleUploadRequest } from "./types.js";
import { ensureDir } from "./utils.js";
import { TranslatorV2 } from "./translator_v2.js";
import { analyzeVideo, renderVideoWithSubtitles } from "./youtube.js";
import { cuesToSrt, cuesToVtt, parseSubtitleText } from "./subtitles.js";

const DATA_DIR = path.resolve(process.cwd(), "data");
const JOBS_DIR = path.join(DATA_DIR, "jobs");

const translator = new TranslatorV2();
const jobs = new Map<string, JobRecord & { dir?: string }>();

export function listJobs(): JobRecord[] {
  return [...jobs.values()].map(({ dir, ...job }) => job);
}

export function getJob(id: string): JobRecord | undefined {
  const job = jobs.get(id);
  if (!job) return undefined;
  const { dir, ...record } = job;
  return record;
}

// ========== 阶段 1：创建任务 + 分析视频（提取原始字幕）==========

export async function createProcessingJob(input: ProcessRequest): Promise<JobRecord> {
  await ensureDir(JOBS_DIR);
  const id = randomUUID();
  const dir = path.join(JOBS_DIR, id);
  await ensureDir(dir);

  const job: JobRecord & { dir: string } = {
    id,
    dir,
    status: "queued",
    query: input.candidate.title,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    candidate: input.candidate
  };
  jobs.set(id, job);
  void analyzePhase(job, input.skipTranslation ?? false);
  return stripDir(job);
}

/** 阶段 1：下载字幕，分析完成后：
 *  - 若 skipTranslation，停在 "ready" 等待用户操作
 *  - 否则自动进入 LLM 翻译阶段
 */
async function analyzePhase(job: JobRecord & { dir: string }, skipTranslation: boolean): Promise<void> {
  try {
    updateJob(job.id, { status: "analyzing", message: "Downloading subtitles" });
    const analysis = await analyzeVideo(job.candidate!);
    const cues = analysis.cues as Cue[];

    const originalSrtPath = await writeArtifact(job.dir, "original.srt", analysis.subtitleSrt);
    const originalVttPath = await writeArtifact(job.dir, "original.vtt", analysis.subtitleVtt);

    updateJob(job.id, {
      status: skipTranslation ? "ready" : "translating",
      cues,
      artifacts: {
        subtitleSrt: fileUrl(job.id, originalSrtPath),
        subtitleVtt: fileUrl(job.id, originalVttPath),
      },
      message: skipTranslation
        ? `Subtitle extraction complete. ${cues.length} cues. Ready for translation or subtitle upload.`
        : `Subtitle extraction complete. ${cues.length} cues found. Starting LLM translation...`,
    });

    if (!skipTranslation) {
      void translatePhase(job, cues);
    }
  } catch (error) {
    updateJob(job.id, {
      status: "error",
      error: error instanceof Error ? error.message : "Unknown error",
      message: "Analysis failed.",
    });
  }
}

// ========== 阶段 2：LLM 翻译（可独立调用）==========

export async function startTranslation(jobId: string): Promise<JobRecord | null> {
  const entry = jobs.get(jobId);
  if (!entry?.dir || !entry.cues?.length) return null;
  if (entry.status !== "ready") return null;
  const job = entry as typeof entry & { dir: string; cues: Cue[] };

  void translatePhase(job, job.cues);
  return stripDir(job);
}

async function translatePhase(job: JobRecord & { dir: string }, cues: Cue[]): Promise<void> {
  try {
    updateJob(job.id, { status: "translating", message: "Sending subtitle batches to LLM" });

    const translatedCues = await translator.translateCues(cues, (progress) => {
      updateJob(job.id, {
        status: "translating",
        translatedCues: progress.batchTranslatedCues,
        message: `Translating batch ${progress.batchIndex}/${progress.batchCount} (${progress.cueCount} cues)`,
      });
    });

    const translatedSrt = cuesToSrt(translatedCues);
    const translatedVtt = cuesToVtt(translatedCues);
    const translatedSrtPath = await writeArtifact(job.dir, "translated.srt", translatedSrt);
    const translatedVttPath = await writeArtifact(job.dir, "translated.vtt", translatedVtt);

    updateJob(job.id, {
      status: "translated",
      translatedCues,
      artifacts: {
        ...job.artifacts,
        subtitleSrt: fileUrl(job.id, translatedSrtPath),
        subtitleVtt: fileUrl(job.id, translatedVttPath),
      },
      message: `Translation complete. ${translatedCues.length} cues translated. Ready for rendering.`,
    });
  } catch (error) {
    updateJob(job.id, {
      status: "error",
      error: error instanceof Error ? error.message : "Unknown error",
      message: "LLM translation failed. You can retry translation or upload your own subtitle file.",
    });
  }
}

// ========== 阶段 2b：用户上传自己的翻译字幕 ==========

export async function uploadSubtitle(
  jobId: string,
  input: SubtitleUploadRequest
): Promise<JobRecord | null> {
  const entry = jobs.get(jobId);
  if (!entry?.dir) return null;
  if (entry.status !== "ready" && entry.status !== "error") return null;
  const job = entry as typeof entry & { dir: string };

  const srtContent = input.srtContent.trim();
  if (!srtContent) throw new Error("srtContent 不能为空");

  // 解析用户上传的 SRT
  const userCues = parseSubtitleText(srtContent);
  if (!userCues.length) throw new Error("无法解析上传的字幕文件，请检查格式");

  // 将原始文本映射到上传的翻译文本（按顺序对齐）
  const originalCues = job.cues ?? [];
  const maxLen = Math.min(originalCues.length, userCues.length);
  const translatedCues: Cue[] = originalCues.map((cue, i) => ({
    ...cue,
    translatedText: i < maxLen ? userCues[i].text : undefined,
  }));

  const translatedSrt = cuesToSrt(translatedCues);
  const translatedVtt = cuesToVtt(translatedCues);
  const translatedSrtPath = await writeArtifact(job.dir, "translated.srt", translatedSrt);
  const translatedVttPath = await writeArtifact(job.dir, "translated.vtt", translatedVtt);

  updateJob(job.id, {
    status: "translated",
    translatedCues,
    subtitleReady: true,
    artifacts: {
      ...job.artifacts,
      subtitleSrt: fileUrl(job.id, translatedSrtPath),
      subtitleVtt: fileUrl(job.id, translatedVttPath),
    },
    message: `${translatedCues.length} cues loaded from uploaded subtitle. Ready for rendering.`,
  });

  return stripDir(job);
}

// ========== 阶段 3：渲染视频（可独立调用）==========

export async function startRender(jobId: string): Promise<JobRecord | null> {
  const entry = jobs.get(jobId);
  if (!entry?.dir || !entry.candidate) return null;
  if (entry.status !== "translated" && entry.status !== "done") return null;
  const job = entry as typeof entry & { dir: string };

  void renderPhase(job);
  return stripDir(job);
}

async function renderPhase(job: JobRecord & { dir: string }): Promise<void> {
  try {
    updateJob(job.id, { status: "rendering", message: "Burning subtitles into video" });

    const srtPath = path.join(job.dir, "translated.srt");
    try {
      await fs.access(srtPath);
    } catch {
      throw new Error("translated.srt not found. Please translate or upload subtitles first.");
    }

    const rendered = await renderVideoWithSubtitles({
      candidate: job.candidate!,
      subtitleSrtPath: srtPath,
    });

    const renderedVideo = rendered.renderedVideo;
    if (renderedVideo) {
      updateJob(job.id, {
        status: "done",
        artifacts: {
          ...job.artifacts,
          renderedVideo: fileUrl(job.id, renderedVideo),
        },
        message: "Rendered video is ready.",
      });
    } else {
      updateJob(job.id, { status: "done", message: "Render complete (no video produced)." });
    }
  } catch (error) {
    updateJob(job.id, {
      status: "error",
      error: error instanceof Error ? error.message : "Unknown error",
      message: "Rendering failed. You can retry render.",
    });
  }
}

// ========== 辅助函数 ==========

async function writeArtifact(dir: string, name: string, content: string): Promise<string> {
  const filePath = path.join(dir, name);
  await fs.writeFile(filePath, content, "utf8");
  return filePath;
}

function updateJob(id: string, patch: Partial<JobRecord>): void {
  const job = jobs.get(id);
  if (!job) return;
  const next = {
    ...job,
    ...patch,
    updatedAt: new Date().toISOString(),
    artifacts: patch.artifacts ? { ...job.artifacts, ...patch.artifacts } : job.artifacts,
  };
  // Ensure cues/translatedCues are preserved if not in patch
  if (!patch.cues) (next as any).cues = job.cues;
  if (!patch.translatedCues) (next as any).translatedCues = job.translatedCues;
  jobs.set(id, next as JobRecord & { dir: string });
}

function stripDir(job: JobRecord & { dir: string }): JobRecord {
  const { dir, ...rest } = job;
  return rest;
}

export function fileForJob(jobId: string, filename: string): string | null {
  const job = jobs.get(jobId);
  if (!job?.dir) return null;
  return path.join(job.dir, path.basename(filename));
}

function fileUrl(jobId: string, filename: string): string {
  return `/api/files/${encodeURIComponent(jobId)}/${encodeURIComponent(filename)}`;
}