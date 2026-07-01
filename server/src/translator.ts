import { Cue } from "./types.js";

type TranslationResult = {
  index: number;
  text: string;
};

export class Translator {
  async translateCues(cues: Cue[]): Promise<Cue[]> {
    if (!cues.length) return cues;
    if (!process.env.TRANSLATION_API_KEY) {
      throw new Error("未配置 TRANSLATION_API_KEY，无法执行真实翻译。");
    }

    const batches = chunk(cues, 20);
    const translated: Cue[] = [];
    for (const batch of batches) {
      const translation = await this.translateBatch(batch);
      translated.push(...translation);
    }
    return translated;
  }

  private async translateBatch(cues: Cue[]): Promise<Cue[]> {
    const baseUrl = process.env.TRANSLATION_API_BASE ?? "https://api.openai.com/v1";
    const model = process.env.TRANSLATION_MODEL ?? "gpt-4.1-mini";
    const prompt = [
      "你是字幕翻译器。把下面每条字幕翻译成简体中文。",
      "要求：保留专有名词、数字、代码、URL、时间戳风格；不要添加解释；输出严格 JSON 数组，字段为 index 和 text。",
      "",
      cues.map((cue, index) => `${index + 1}. ${cue.text}`).join("\n")
    ].join("\n");

    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.TRANSLATION_API_KEY}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: "You translate subtitles into Simplified Chinese." },
          { role: "user", content: prompt }
        ]
      })
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`翻译接口失败: ${response.status} ${text}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) throw new Error("翻译接口返回空内容。");

    const parsed = parseJsonArray(content);
    const translatedMap = new Map<number, string>();
    for (const item of parsed) {
      if (typeof item.index === "number" && typeof item.text === "string") {
        translatedMap.set(item.index, item.text);
      }
    }

    return cues.map((cue, index) => ({
      ...cue,
      translatedText: translatedMap.get(index + 1) ?? cue.text
    }));
  }
}

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

function parseJsonArray(text: string): TranslationResult[] {
  const cleaned = text.replace(/```json|```/g, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed as TranslationResult[];
  } catch {
    // fall through
  }

  const firstBracket = cleaned.indexOf("[");
  const lastBracket = cleaned.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
    const slice = cleaned.slice(firstBracket, lastBracket + 1);
    const parsed = JSON.parse(slice);
    if (Array.isArray(parsed)) return parsed as TranslationResult[];
  }

  throw new Error("无法解析翻译结果 JSON。");
}
