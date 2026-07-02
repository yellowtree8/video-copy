import pLimit from "p-limit";
import { Cue } from "./types.js";

type TranslationItem = {
  index: number;
  text: string;
};

type TranslationPayload = {
  items: TranslationItem[];
};

const DEFAULT_CONCURRENCY = 3;
const MAX_RETRIES = 3;
const BASE_DELAY_MS = 1000;

export class Translator {
  async translateCues(
    cues: Cue[],
    onProgress?: (progress: { batchIndex: number; batchCount: number; cueCount: number }) => void
  ): Promise<Cue[]> {
    if (!cues.length) return cues;
    if (!process.env.TRANSLATION_API_KEY) {
      throw new Error("TRANSLATION_API_KEY is not configured.");
    }

    const batchSize = getBatchSize();
    const batches = chunk(cues, batchSize);
    const concurrency = getConcurrency();
    const limit = pLimit(concurrency);

    // 为每个批次分配原始索引，保证最终结果顺序正确
    const indexedBatches = batches.map((batch, index) => ({ batch, index }));
    const results: Array<{ index: number; cues: Cue[] }> = [];

    let completed = 0;
    const total = batches.length;

    const tasks = indexedBatches.map(({ batch, index }) =>
      limit(async () => {
        const translation = await this.translateBatch(batch, index + 1, total);
        results.push({ index, cues: translation });
        completed += 1;
        onProgress?.({ batchIndex: completed, batchCount: total, cueCount: batch.length });
        return translation;
      })
    );

    await Promise.all(tasks);

    // 按原始批次顺序重新组装结果
    results.sort((a, b) => a.index - b.index);
    const translated: Cue[] = [];
    for (const r of results) {
      translated.push(...r.cues);
    }
    return translated;
  }

  private async translateBatch(cues: Cue[], batchIndex: number, batchCount: number): Promise<Cue[]> {
    const baseUrl = process.env.TRANSLATION_API_BASE ?? "https://api.deepseek.com";
    const model = process.env.TRANSLATION_MODEL ?? "deepseek-v4-pro";
    const prompt = [
      "Translate the following subtitles into Simplified Chinese.",
      "Return JSON only in this shape: {\"items\":[{\"index\":1,\"text\":\"...\"}]}",
      "Do not add markdown, explanations, or extra keys.",
      "Keep every item in the same order. Keep line breaks as \\n inside JSON strings if needed.",
      "",
      cues.map((cue, index) => `${index + 1}. ${cue.text}`).join("\n")
    ].join("\n");

    const requestBody = {
      model,
      temperature: 0,
      max_tokens: estimateMaxTokens(cues),
      response_format: { type: "json_object" as const },
      messages: [
        { role: "system", content: "You translate subtitles into Simplified Chinese and output only JSON." },
        { role: "user", content: prompt }
      ]
    };

    // 带重试的首次 JSON 模式请求
    const first = await postChatCompletionsWithRetry(baseUrl, requestBody, batchIndex, batchCount);
    const content = first.content;
    if (!content?.trim()) {
      // Fallback：去掉 json_object 约束重试
      const fallbackBody = {
        ...requestBody,
        response_format: undefined,
        messages: [
          { role: "system", content: "You translate subtitles into Simplified Chinese." },
          {
            role: "user",
            content: [
              "Translate the subtitles below into Simplified Chinese.",
              "Return valid JSON object only with key items.",
              "Example: {\"items\":[{\"index\":1,\"text\":\"你好\"}]}",
              "",
              cues.map((cue, index) => `${index + 1}. ${cue.text}`).join("\n")
            ].join("\n")
          }
        ]
      };

      const fallback = await postChatCompletionsWithRetry(baseUrl, fallbackBody, batchIndex, batchCount);
      if (!fallback.content?.trim()) {
        throw new Error(`Translation API returned empty content at batch ${batchIndex}/${batchCount}.`);
      }
      return parseTranslatedCues(cues, fallback.content);
    }

    return parseTranslatedCues(cues, content);
  }
}

async function postChatCompletions(
  baseUrl: string,
  body: Record<string, unknown>,
  batchIndex: number,
  batchCount: number
): Promise<{ content?: string }> {
  const timeoutMs = Number(process.env.TRANSLATION_TIMEOUT_MS ?? 120000);
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 120000;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Translation batch ${batchIndex}/${batchCount} timed out after ${timeout}ms`)),
    timeout
  );

  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.TRANSLATION_API_KEY}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!response.ok) {
      const text = await response.text();
      const status = response.status;
      const error: NodeJS.ErrnoException = new Error(
        `Translation API failed: ${status} ${text}`
      );
      ((error as unknown) as Record<string, unknown>).status = status;
      throw error;
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return { content: data.choices?.[0]?.message?.content };
  } catch (error) {
    if ((error as Error).name === "AbortError") {
      throw new Error(`Translation request timed out at batch ${batchIndex}/${batchCount}.`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function postChatCompletionsWithRetry(
  baseUrl: string,
  body: Record<string, unknown>,
  batchIndex: number,
  batchCount: number
): Promise<{ content?: string }> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await postChatCompletions(baseUrl, body, batchIndex, batchCount);
    } catch (error) {
      lastError = error;
      const status = ((error as unknown) as Record<string, unknown>).status as number | undefined;

      // 不可重试的错误：4xx（除了 429）直接抛出
      if (status && status >= 400 && status < 500 && status !== 429) {
        throw error;
      }

      // 最后一次尝试也失败，抛出
      if (attempt === MAX_RETRIES) {
        throw error;
      }

      // 指数退避：1s, 2s, 4s...
      const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1);
      console.warn(
        `[translator] Batch ${batchIndex}/${batchCount} attempt ${attempt}/${MAX_RETRIES} failed, retrying in ${delay}ms...`
      );
      await sleep(delay);
    }
  }

  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseTranslatedCues(cues: Cue[], content: string): Cue[] {
  const payload = parseTranslationPayload(content);
  const translatedMap = new Map<number, string>();
  for (const item of payload.items) {
    if (Number.isInteger(item.index) && typeof item.text === "string") {
      translatedMap.set(item.index, item.text);
    }
  }

  return cues.map((cue, index) => ({
    ...cue,
    translatedText: translatedMap.get(index + 1) ?? cue.text
  }));
}

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

function getBatchSize(): number {
  const fallback = 24;
  const parsed = Number(process.env.TRANSLATION_BATCH_SIZE ?? fallback);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(64, Math.floor(parsed)));
}

function getConcurrency(): number {
  const parsed = Number(process.env.TRANSLATION_CONCURRENCY ?? DEFAULT_CONCURRENCY);
  if (!Number.isFinite(parsed)) return DEFAULT_CONCURRENCY;
  return Math.max(1, Math.min(8, Math.floor(parsed)));
}

function estimateMaxTokens(cues: Cue[]): number {
  const charCount = cues.reduce((sum, cue) => sum + cue.text.length, 0);
  // 中文翻译输出的 token 数远大于英文字符数（1 个汉字 ≈ 1.5–2 token，英文 1 token ≈ 4 字符）
  return Math.max(512, Math.min(16384, Math.ceil(charCount * 3.0) + 512));
}

function parseTranslationPayload(text: string): TranslationPayload {
  const cleaned = stripCodeFence(text);
  try {
    const parsed = JSON.parse(cleaned) as unknown;
    const normalized = normalizePayload(parsed);
    if (normalized) return normalized;
  } catch {
    // fall through
  }

  // 提取最外层 JSON 对象
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    const slice = cleaned.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(slice) as unknown;
      const normalized = normalizePayload(parsed);
      if (normalized) return normalized;
    } catch {
      // JSON 被截断，尝试修复
      const repaired = tryRepairTruncatedJson(slice);
      if (repaired) return repaired;
    }
  }

  throw new Error(`Unable to parse translation payload: ${cleaned.slice(0, 300)}`);
}

/**
 * 尝试修复因 max_tokens 不足导致被截断的 JSON。
 * 策略：找到 items 数组中最后一个完整的对象元素，截断后补上 ]} 重新解析。
 */
function tryRepairTruncatedJson(json: string): TranslationPayload | null {
  // 找到 "items" 数组的起始位置
  const itemsKey = json.indexOf('"items"');
  if (itemsKey === -1) return null;

  const arrayStart = json.indexOf("[", itemsKey);
  if (arrayStart === -1) return null;

  const arrayBody = json.slice(arrayStart + 1);
  const prefix = json.slice(0, arrayStart);

  // 从数组末尾反向扫描，找到最后一个完整的对象元素
  let cutPoint = -1;
  let searchFrom = arrayBody.length - 1;

  while (searchFrom > 0) {
    const braceIdx = arrayBody.lastIndexOf("}", searchFrom);
    if (braceIdx === -1) break;

    // 检查这个 } 后面紧跟的是否是 , 或直接结束数组
    const after = arrayBody.slice(braceIdx + 1).trimStart();
    if (after.startsWith(",") || after.startsWith("]") || after.length === 0) {
      // 找这个完整对象前面的 {
      let depth = 1;
      let objStart = braceIdx - 1;
      while (objStart >= 0 && depth > 0) {
        if (arrayBody[objStart] === "}") depth++;
        else if (arrayBody[objStart] === "{") depth--;
        if (depth > 0) objStart--;
      }
      if (depth === 0 && objStart >= 0) {
        cutPoint = braceIdx + 1;
        break;
      }
    }
    searchFrom = braceIdx - 1;
  }

  if (cutPoint === -1) return null;

  // 截取到最后一个完整对象，去掉尾部可能残留的逗号和不完整的元素
  let repairedArray = arrayBody.slice(0, cutPoint).trimEnd();
  if (repairedArray.endsWith(",")) {
    repairedArray = repairedArray.slice(0, -1).trimEnd();
  }

  const repaired = `${prefix}[${repairedArray}]}`;
  try {
    const parsed = JSON.parse(repaired) as unknown;
    const normalized = normalizePayload(parsed);
    if (normalized) {
      console.warn(
        `[translator] JSON was truncated, recovered ${normalized.items.length} items from partial response.`
      );
      return normalized;
    }
  } catch {
    return null;
  }

  return null;
}

function normalizePayload(parsed: unknown): TranslationPayload | null {
  if (!parsed || typeof parsed !== "object") return null;

  const maybePayload = parsed as { items?: unknown; translations?: unknown };
  const items = Array.isArray(maybePayload.items)
    ? maybePayload.items
    : Array.isArray(maybePayload.translations)
      ? maybePayload.translations
      : null;

  if (!items) return null;

  const normalized = items
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const record = item as { index?: unknown; text?: unknown; translated?: unknown };
      const text = typeof record.text === "string" ? record.text : typeof record.translated === "string" ? record.translated : null;
      const index = Number(record.index);
      if (!Number.isFinite(index) || !text) return null;
      return { index, text };
    })
    .filter((item): item is TranslationItem => Boolean(item));

  return normalized.length ? { items: normalized } : null;
}

function stripCodeFence(text: string): string {
  return text.replace(/```json/gi, "").replace(/```/g, "").trim();
}