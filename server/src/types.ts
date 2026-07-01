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

export type JobStatus = "queued" | "searching" | "analyzing" | "translating" | "rendering" | "done" | "error";

export type JobRecord = {
  id: string;
  status: JobStatus;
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

export type ProcessRequest = {
  candidate: VideoCandidate;
  renderVideo?: boolean;
};
