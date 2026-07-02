import { useEffect, useMemo, useRef, useState } from "react";

type VideoCandidate = {
  id: string;
  title: string;
  url: string;
  channel: string;
  thumbnail: string;
  durationSeconds: number | null;
  viewCount: number;
  publishedAt: string | null;
  score: number;
  description?: string;
  language?: string;
};

type Cue = {
  index: number;
  start: number;
  end: number;
  text: string;
  translatedText?: string;
};

type Job = {
  id: string;
  status: string;
  query: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  message?: string;
  candidate?: VideoCandidate;
  cues?: Cue[];
  translatedCues?: Cue[];
  subtitleReady?: boolean;
  artifacts?: {
    subtitleSrt?: string;
    subtitleVtt?: string;
    renderedVideo?: string;
  };
};

const statusLabels: Record<string, string> = {
  queued: "排队中",
  analyzing: "抓字幕中",
  ready: "待翻译",
  translating: "翻译中",
  translated: "已翻译",
  rendering: "生成视频中",
  done: "已完成",
  error: "出错"
};

export default function App() {
  const [query, setQuery] = useState("AI coding");
  const [maxResults, setMaxResults] = useState(8);
  const [weightPopularity, setWeightPopularity] = useState(0.7);
  const [weightFreshness, setWeightFreshness] = useState(0.3);
  const [results, setResults] = useState<VideoCandidate[]>([]);
  const [selected, setSelected] = useState<VideoCandidate | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [loadingSearch, setLoadingSearch] = useState(false);
  const [loadingJob, setLoadingJob] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 轮询 job 状态
  useEffect(() => {
    if (!job?.id) return;
    const timer = window.setInterval(async () => {
      const res = await fetch(`/api/jobs/${job.id}`);
      if (!res.ok) return;
      const data = await res.json();
      setJob(data.job);
      if (data.job.status === "done" || data.job.status === "error") {
        window.clearInterval(timer);
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [job?.id]);

  const sortedCues = useMemo(() => job?.translatedCues ?? job?.cues ?? [], [job]);

  async function handleSearch() {
    setLoadingSearch(true);
    setSearchError(null);
    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          maxResults,
          weightPopularity,
          weightFreshness
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "搜索失败");
      setResults(data.results);
      setSelected(data.results[0] ?? null);
    } catch (error) {
      setSearchError(error instanceof Error ? error.message : "搜索失败");
    } finally {
      setLoadingSearch(false);
    }
  }

  /** 创建任务：仅分析字幕，停在 ready 状态 */
  async function handleExtractSubtitles() {
    if (!selected) return;
    setLoadingJob(true);
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate: selected,
          skipTranslation: true
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "创建任务失败");
      setJob(data.job);
    } catch (error) {
      setJob((current) =>
        current
          ? { ...current, status: "error", error: error instanceof Error ? error.message : "创建任务失败" }
          : null
      );
    } finally {
      setLoadingJob(false);
    }
  }

  /** 创建任务：自动走完分析 + LLM 翻译（原有行为） */
  async function handleExtractAndTranslate() {
    if (!selected) return;
    setLoadingJob(true);
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate: selected,
          skipTranslation: false
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "创建任务失败");
      setJob(data.job);
    } catch (error) {
      setJob((current) =>
        current
          ? { ...current, status: "error", error: error instanceof Error ? error.message : "创建任务失败" }
          : null
      );
    } finally {
      setLoadingJob(false);
    }
  }

  /** 对 ready 状态的 job 触发 LLM 翻译 */
  async function handleTranslate() {
    if (!job?.id) return;
    setLoadingJob(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/translate`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "翻译失败");
      setJob(data.job);
    } catch (error) {
      setJob((current) =>
        current
          ? { ...current, status: "error", error: error instanceof Error ? error.message : "翻译失败" }
          : null
      );
    } finally {
      setLoadingJob(false);
    }
  }

  /** 上传翻译字幕文件 */
  async function handleUploadSubtitle(file: File) {
    if (!job?.id) return;
    setUploadError(null);
    try {
      const text = await file.text();
      const res = await fetch(`/api/jobs/${job.id}/subtitle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ srtContent: text })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "上传字幕失败");
      setJob(data.job);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "上传字幕失败");
    }
  }

  /** 对 translated 状态的 job 触发视频渲染 */
  async function handleRender() {
    if (!job?.id) return;
    setLoadingJob(true);
    try {
      const res = await fetch(`/api/jobs/${job.id}/render`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "渲染失败");
      setJob(data.job);
    } catch (error) {
      setJob((current) =>
        current
          ? { ...current, status: "error", error: error instanceof Error ? error.message : "渲染失败" }
          : null
      );
    } finally {
      setLoadingJob(false);
    }
  }

  /** 快速流程：创建任务→抓字幕→上传用户翻译→渲染 */
  async function handleQuickRender(file: File) {
    if (!selected) return;
    setLoadingJob(true);
    setUploadError(null);
    const srtContent = await file.text();

    try {
      // 1. 创建任务，skipTranslation
      const createRes = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidate: selected, skipTranslation: true }),
      });
      const createData = await createRes.json();
      if (!createRes.ok) throw new Error(createData.error ?? "创建任务失败");

      let currentJob: Job = createData.job;
      setJob(currentJob);

      // 2. 轮询等待 ready 状态
      while (
        currentJob.status !== "ready" &&
        currentJob.status !== "error" &&
        currentJob.status !== "done"
      ) {
        await delay(1500);
        const pollRes = await fetch(`/api/jobs/${currentJob.id}`);
        if (!pollRes.ok) throw new Error("轮询 job 失败");
        currentJob = (await pollRes.json()).job;
        setJob(currentJob);
      }

      if (currentJob.status === "error") {
        throw new Error(currentJob.error ?? "字幕提取失败");
      }

      // 3. 上传用户翻译字幕
      const subRes = await fetch(`/api/jobs/${currentJob.id}/subtitle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ srtContent }),
      });
      const subData = await subRes.json();
      if (!subRes.ok) throw new Error(subData.error ?? "上传字幕失败");
      currentJob = subData.job;
      setJob(currentJob);

      // 4. 触发生成视频
      const renderRes = await fetch(`/api/jobs/${currentJob.id}/render`, {
        method: "POST",
      });
      const renderData = await renderRes.json();
      if (!renderRes.ok) throw new Error(renderData.error ?? "渲染失败");
      setJob(renderData.job);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "快速渲染失败");
    } finally {
      setLoadingJob(false);
    }
  }

  /** 根据当前 job 状态重试下一步 */
  function handleRetryCurrentJob() {
    if (!job?.id) return;
    if (job.status === "ready") handleTranslate();
    else if (job.status === "translated") handleRender();
  }

  const isBusy = job?.status === "queued" || job?.status === "analyzing" ||
    job?.status === "translating" || job?.status === "rendering";

  return (
    <div className="shell">
      <aside className="panel hero">
        <div className="eyebrow">YouTube to Bilibili MVP</div>
        <h1>领域驱动的字幕翻译与视频处理台</h1>
        <p className="lede">
          先按领域搜索候选视频，再对高热度/新鲜度作品拉字幕、翻译成中文，并在可用时导出烧录字幕的视频。
        </p>

        <div className="form">
          <label>
            领域 / 关键词
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="例如：AI coding / 量子计算 / 产品设计" />
          </label>
          <div className="grid-2">
            <label>
              候选数量
              <input type="number" min={1} max={20} value={maxResults} onChange={(e) => setMaxResults(Number(e.target.value))} />
            </label>
            <label>
              热度权重
              <input type="range" min={0} max={1} step={0.05} value={weightPopularity} onChange={(e) => setWeightPopularity(Number(e.target.value))} />
              <span>{weightPopularity.toFixed(2)}</span>
            </label>
            <label>
              时间权重
              <input type="range" min={0} max={1} step={0.05} value={weightFreshness} onChange={(e) => setWeightFreshness(Number(e.target.value))} />
              <span>{weightFreshness.toFixed(2)}</span>
            </label>
          </div>
          <div className="actions">
            <button className="primary" onClick={handleSearch} disabled={loadingSearch}>
              {loadingSearch ? "搜索中..." : "搜索并排序"}
            </button>
            <button onClick={handleExtractAndTranslate} disabled={!selected || loadingJob}>
              提取并翻译
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".srt,.vtt,.txt"
              style={{ display: "none" }}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) await handleQuickRender(file);
                e.target.value = "";
              }}
            />
            <button onClick={() => fileInputRef.current?.click()} disabled={!selected || loadingJob}>
              📁 上传字幕并生成视频
            </button>
            {job?.status === "error" && (
              <button onClick={handleRetryCurrentJob}>
                🔄 重试当前任务
              </button>
            )}
          </div>
        </div>
      </aside>

      <main className="content">
        <section className="panel results">
          <div className="section-head">
            <h2>候选作品</h2>
            {searchError ? <span className="error">{searchError}</span> : <span>{results.length} 条结果</span>}
          </div>
          <div className="card-list">
            {results.map((item) => (
              <button
                key={item.id}
                className={`card ${selected?.id === item.id ? "selected" : ""}`}
                onClick={() => setSelected(item)}
              >
                <img src={item.thumbnail} alt="" />
                <div className="card-body">
                  <div className="card-title">{item.title}</div>
                  <div className="card-meta">
                    <span>{item.channel}</span>
                    {item.durationSeconds != null && <span>{formatTime(item.durationSeconds)}</span>}
                    <span>{formatViews(item.viewCount)}</span>
                    <span>分数 {item.score.toFixed(2)}</span>
                  </div>
                  {item.publishedAt ? <div className="card-meta">{new Date(item.publishedAt).toLocaleDateString()}</div> : null}
                </div>
              </button>
            ))}
          </div>
        </section>

        <section className="panel preview">
          <div className="section-head">
            <h2>处理预览</h2>
            <span className={`badge ${job?.status ?? "idle"}`}>{statusLabels[job?.status ?? "queued"] ?? "等待中"}</span>
          </div>

          {selected ? (
            <div className="selected-box">
              <h3>{selected.title}</h3>
              <p>{selected.description || "暂无描述"}</p>
              <a href={selected.url} target="_blank" rel="noreferrer">
                打开原视频
              </a>
            </div>
          ) : (
            <div className="empty">先搜索并选中一个视频</div>
          )}

          {job ? (
            <div className="job-block">
              <div className="job-row">
                <span>任务 ID</span>
                <code>{job.id}</code>
              </div>
              {job.message ? <div className="job-message">{job.message}</div> : null}
              {job.error ? <div className="error-box">{job.error}</div> : null}
              {uploadError ? <div className="error-box">{uploadError}</div> : null}

              {/* ---------- 阶段操作按钮 ---------- */}

              <div className="stage-actions">
                {/* ready 状态：可触发 LLM 翻译 或 上传自己的翻译 */}
                {job.status === "ready" && (
                  <>
                    <button className="primary" onClick={handleTranslate} disabled={loadingJob}>
                      🤖 LLM 翻译
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".srt,.vtt,.txt"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleUploadSubtitle(file);
                        e.target.value = "";
                      }}
                    />
                    <button onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
                      📁 上传翻译字幕
                    </button>
                  </>
                )}

                {/* translated 状态：可触发渲染 */}
                {job.status === "translated" && (
                  <button className="primary" onClick={handleRender} disabled={loadingJob}>
                    🎬 生成视频
                  </button>
                )}

                {/* 出错后可重试 */}
                {job.status === "error" && (
                  <>
                    <button onClick={handleTranslate} disabled={loadingJob}>
                      🔄 重试 LLM 翻译
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".srt,.vtt,.txt"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleUploadSubtitle(file);
                        e.target.value = "";
                      }}
                    />
                    <button onClick={() => fileInputRef.current?.click()} disabled={isBusy}>
                      📁 上传翻译字幕
                    </button>
                  </>
                )}
              </div>

              {/* ---------- 产物下载链接 ---------- */}
              <div className="artifacts">
                {job.artifacts?.subtitleSrt ? (
                  <a href={job.artifacts.subtitleSrt} target="_blank" rel="noreferrer">
                    下载字幕 SRT
                  </a>
                ) : null}
                {job.artifacts?.subtitleVtt ? (
                  <a href={job.artifacts.subtitleVtt} target="_blank" rel="noreferrer">
                    下载字幕 VTT
                  </a>
                ) : null}
                {job.artifacts?.renderedVideo ? (
                  <a href={job.artifacts.renderedVideo} target="_blank" rel="noreferrer">
                    下载处理后视频
                  </a>
                ) : null}
              </div>

              {/* ---------- 字幕预览 ---------- */}
              <div className="subtitle-preview">
                {sortedCues.slice(0, 12).map((cue) => (
                  <div key={cue.index} className="cue">
                    <div className="cue-time">
                      {formatTime(cue.start)} - {formatTime(cue.end)}
                    </div>
                    <div className="cue-original">{cue.text}</div>
                    {cue.translatedText ? <div className="cue-translation">{cue.translatedText}</div> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      </main>
    </div>
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatViews(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

function formatTime(seconds: number): string {
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((part) => String(part).padStart(2, "0")).join(":");
}