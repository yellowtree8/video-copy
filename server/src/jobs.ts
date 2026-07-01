import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Cue, JobRecord, ProcessRequest, VideoCandidate } from "./types.js";
import { ensureDir } from "./utils.js";
import { Translator } from "./translator.js";
import { analyzeVideo, renderVideoWithSubtitles } from "./youtube.js";
import { cuesToSrt, cuesToVtt } from "./subtitles.js";

const DATA_DIR = path.resolve(process.cwd(), "data");
const JOBS_DIR = path.join(DATA_DIR, "jobs");

const translator = new Translator();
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
  void runJob(job, input.renderVideo ?? true);
  return stripDir(job);
}

async function runJob(job: JobRecord & { dir: string }, renderVideo: boolean): Promise<void> {
  try {
    updateJob(job.id, { status: "searching" });
    updateJob(job.id, { status: "analyzing" });
    const analysis = await analyzeVideo(job.candidate!);
    const cues = analysis.cues as Cue[];
    updateJob(job.id, {
      cues,
      artifacts: {
        subtitleSrt: fileUrl(job.id, await writeArtifact(job.dir, "original.srt", analysis.subtitleSrt)),
        subtitleVtt: fileUrl(job.id, await writeArtifact(job.dir, "original.vtt", analysis.subtitleVtt))
      }
    });

    updateJob(job.id, { status: "translating" });
    const translatedCues = await translator.translateCues(cues);
    const translatedSrt = cuesToSrt(translatedCues);
    const translatedVtt = cuesToVtt(translatedCues);
    updateJob(job.id, {
      translatedCues,
      artifacts: {
        ...jobs.get(job.id)?.artifacts,
        subtitleSrt: fileUrl(job.id, await writeArtifact(job.dir, "translated.srt", translatedSrt)),
        subtitleVtt: fileUrl(job.id, await writeArtifact(job.dir, "translated.vtt", translatedVtt))
      }
    });

    if (renderVideo) {
      updateJob(job.id, { status: "rendering" });
      const rendered = await renderVideoWithSubtitles({
        candidate: job.candidate!,
        subtitleSrtPath: path.join(job.dir, "translated.srt")
      });
      const renderedVideo = rendered.renderedVideo;
      if (renderedVideo) {
        updateJob(job.id, {
          artifacts: {
            ...jobs.get(job.id)?.artifacts,
            renderedVideo: fileUrl(job.id, renderedVideo)
          }
        });
      }
    }

    updateJob(job.id, { status: "done" });
  } catch (error) {
    updateJob(job.id, {
      status: "error",
      error: error instanceof Error ? error.message : "未知错误"
    });
  }
}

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
    artifacts: patch.artifacts ? { ...job.artifacts, ...patch.artifacts } : job.artifacts
  };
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
