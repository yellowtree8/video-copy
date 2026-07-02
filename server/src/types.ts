export type SearchRequest = {
  query: string;
  maxResults?: number;
  weightPopularity?: number;
  weightFreshness?: number;
};

export type VideoCandidate = {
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

export type Cue = {
  index: number;
  start: number;
  end: number;
  text: string;
  translatedText?: string;
};

export type JobStatus =
  | "queued"
  | "analyzing"
  | "ready"        // 分析完成，等待翻译或上传字幕
  | "translating"
  | "translated"   // 翻译完成，等待渲染
  | "rendering"
  | "done"
  | "error";

export type JobRecord = {
  id: string;
  status: JobStatus;
  query: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  message?: string;
  candidate?: VideoCandidate;
  cues?: Cue[];
  translatedCues?: Cue[];
  /** 用户上传的翻译字幕是否就绪 */
  subtitleReady?: boolean;
  artifacts?: {
    subtitleSrt?: string;
    subtitleVtt?: string;
    renderedVideo?: string;
  };
};

export type ProcessRequest = {
  candidate: VideoCandidate;
  renderVideo?: boolean;
  /** 跳过 LLM 翻译，job 在分析完成后停在 ready 状态 */
  skipTranslation?: boolean;
};

export type TranslateRequest = {
  /** 可选：仅重试 translation 阶段时使用 */
};

export type SubtitleUploadRequest = {
  /** SRT 格式的翻译字幕文本 */
  srtContent: string;
};