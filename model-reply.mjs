import { createInlineThinkingFilter, INTERNAL_ANSWER_MARKERS } from "./vendor/agent-answer.ts";

export function cleanDisplayText(text) {
  const visible = createInlineThinkingFilter()(text).replace(/\*\*/g, "").trim();
  if (INTERNAL_ANSWER_MARKERS.test(visible)) return "模型返回了内部工具信息，请重新提问。";
  return visible || "模型没有返回可显示的文字。";
}

export function cleanMarkdownReply(text) {
  const visible = createInlineThinkingFilter()(String(text ?? "")).trim();
  if (INTERNAL_ANSWER_MARKERS.test(visible)) return "模型返回了内部工具信息，请重新提问。";
  return visible || "模型没有返回可显示的文字。";
}

export function modelErrorText(error) {
  const status = error?.statusCode ?? error?.cause?.statusCode;
  if (status === 401 || status === 403) return "模型鉴权失败，请检查 API Key 和模型权限。";
  if (status === 429) return "模型请求受限，请检查配额或稍后重试。";
  if (error?.name === "TimeoutError") return "模型响应超时，请稍后重试。";
  return "模型调用失败，请检查模型名、接口地址和网络连接。";
}
