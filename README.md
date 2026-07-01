# YouTube to Bilibili MVP

这是一个本地优先的最小 MVP：

- 输入一个领域或关键词
- 从 YouTube 搜索候选视频
- 按热度/新鲜度加权排序
- 拉取字幕并翻译成中文
- 生成预览与字幕产物
- 在可用 `yt-dlp` / `ffmpeg` 时，额外导出烧录字幕的视频

## 说明

- 默认实现面向“你有权限处理的内容”。
- 若要真正下载视频与字幕，建议本机安装 `yt-dlp` 和 `ffmpeg`。
- 翻译默认走 OpenAI 兼容接口，未配置时会给出明确错误。

## 环境变量

- `PORT`：后端端口，默认 `3000`
- `YTDLP_BIN`：`yt-dlp` 可执行文件路径，默认 `yt-dlp`
- `FFMPEG_BIN`：`ffmpeg` 可执行文件路径，默认 `ffmpeg`
- `TRANSLATION_API_BASE`：OpenAI 兼容接口地址，默认 `https://api.openai.com/v1`
- `TRANSLATION_API_KEY`：翻译 API Key
- `TRANSLATION_MODEL`：翻译模型名，默认 `gpt-4.1-mini`

## 开发

```bash
npm install
npm run dev
```

## 生产构建

```bash
npm run build
node dist/server/index.js
```
