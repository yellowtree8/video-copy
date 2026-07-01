import { useEffect, useMemo, useState } from "react";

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
  candidate?: VideoCandidate;
  cues?: Cue[];
  translatedCues?: Cue[];
  artifacts?: {
    subtitleSrt?: string;
    subtitleVtt?: string;
    renderedVideo?: string;
  };
};

const statusLabels: Record<string, string> = {
  queued: "排队中",
  searching: "搜索中",
  analyzing: "抓字幕中",
  translating: "翻译中",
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

  async function handleRun(renderVideo: boolean) {
    if (!selected) return;
    setLoadingJob(true);
    try {
      const res = await fetch("/api/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate: selected,
          renderVideo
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
            <button onClick={() => handleRun(false)} disabled={!selected || loadingJob}>
              仅翻译字幕
            </button>
            <button onClick={() => handleRun(true)} disabled={!selected || loadingJob}>
              翻译并生成视频
            </button>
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
              {job.error ? <div className="error-box">{job.error}</div> : null}
              <div className="artifacts">
                {job.artifacts?.subtitleSrt ? (
                  <a href={job.artifacts.subtitleSrt} target="_blank" rel="noreferrer">
                    下载中文字幕 SRT
                  </a>
                ) : null}
                {job.artifacts?.subtitleVtt ? (
                  <a href={job.artifacts.subtitleVtt} target="_blank" rel="noreferrer">
                    下载中文字幕 VTT
                  </a>
                ) : null}
                {job.artifacts?.renderedVideo ? (
                  <a href={job.artifacts.renderedVideo} target="_blank" rel="noreferrer">
                    下载处理后视频
                  </a>
                ) : null}
              </div>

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
