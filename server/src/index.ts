import express from "express";
import path from "node:path";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { createProcessingJob, getJob, listJobs, fileForJob } from "./jobs.js";
import { searchVideos } from "./youtube.js";
import type { ProcessRequest, SearchRequest } from "./types.js";

const app = express();
const port = Number(process.env.PORT ?? 3000);
const rootDir = process.cwd();
const clientDist = path.join(rootDir, "dist", "client");

app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    jobs: listJobs().length
  });
});

app.post("/api/search", async (req, res) => {
  try {
    const body = req.body as SearchRequest;
    if (!body?.query?.trim()) {
      res.status(400).json({ error: "query 不能为空" });
      return;
    }
    const results = await searchVideos({
      query: body.query.trim(),
      maxResults: clampNumber(body.maxResults, 5, 1, 20),
      weightPopularity: clampNumber(body.weightPopularity, 0.7, 0, 1),
      weightFreshness: clampNumber(body.weightFreshness, 0.3, 0, 1)
    });
    res.json({ results });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "搜索失败" });
  }
});

app.post("/api/jobs", async (req, res) => {
  try {
    const body = req.body as ProcessRequest;
    if (!body?.candidate?.url) {
      res.status(400).json({ error: "candidate.url 不能为空" });
      return;
    }
    const job = await createProcessingJob({
      candidate: body.candidate,
      renderVideo: body.renderVideo ?? true
    });
    res.status(201).json({ job });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "创建任务失败" });
  }
});

app.get("/api/jobs/:id", (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: "job not found" });
    return;
  }
  res.json({ job });
});

app.get("/api/files/:jobId/:name", async (req, res) => {
  const { jobId, name } = req.params;
  const filePath = fileForJob(jobId, name);
  if (!filePath) {
    res.status(404).json({ error: "file not found" });
    return;
  }
  try {
    await fs.access(filePath);
    res.download(filePath);
  } catch {
    res.status(404).json({ error: "file not found" });
  }
});

if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

app.listen(port, () => {
  console.log(`Server listening on http://127.0.0.1:${port}`);
});

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
