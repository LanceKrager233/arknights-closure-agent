import { Agent } from "@mastra/core/agent";
import { toAISdkStream } from "@mastra/ai-sdk";
import { MockLanguageModelV4 } from "ai/test";
import { readUIMessageStream } from "ai";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

// Resolve the website middleware's bare SDK import to the pinned sandbox SDK.
const sdk = import.meta.resolve("ai");
registerHooks({ resolve(id, context, next) {
  if (id === "ai" && context.parentURL?.endsWith("/answer-boundary.ts")) return { url: sdk, shortCircuit: true };
  return next(id, context);
}});
const { withAgentAnswerBoundary } = await import("./vendor/answer-boundary.ts");

test("website delivery hook and filtered text survive the Mastra → AI SDK 7 UI stream", async () => {
  let deliveries = 0;
  const model = new MockLanguageModelV4({ doStream: async () => ({
    stream: ReadableStream.from([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "reply" },
      { type: "text-delta", id: "reply", delta: "<think>内部草稿</think>先把干员升到精二。" },
      { type: "text-end", id: "reply" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {
        inputTokens: { total: 20 }, outputTokens: { total: 5 }
      }}
    ])
  })});
  const agent = new Agent({ id: "butler", name: "可露希尔", instructions: "协助博士规划养成。",
    model: withAgentAnswerBoundary(model, async () => { deliveries++; }) });
  const response = await agent.stream("优先养成谁？");
  let last;
  for await (const message of readUIMessageStream({ stream: toAISdkStream(response, { from: "agent", version: "v7" }), terminateOnError: true })) last = message;
  assert.equal(last.parts.filter(p => p.type === "text").map(p => p.text).join(""), "先把干员升到精二。");
  assert.equal(deliveries, 1);
  assert.equal((await response.usage).inputTokens, 20);
  assert.equal((await response.usage).outputTokens, 5);
});

test("cancelling after visible text reaches the provider without a second delivery", { timeout: 8000 }, async () => {
  const cancel = new AbortController();
  let deliveries = 0;
  let providerAborted = false;
  const model = new MockLanguageModelV4({ doStream: async ({ abortSignal }) => ({
    stream: new ReadableStream({ start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "reply" });
      controller.enqueue({ type: "text-delta", id: "reply", delta: "正在规划。" });
      abortSignal.addEventListener("abort", () => {
        providerAborted = true;
        controller.error(abortSignal.reason);
      }, { once: true });
    } })
  }) });
  const agent = new Agent({ id: "cancel-test", name: "可露希尔", instructions: "协助规划。",
    model: withAgentAnswerBoundary(model, async () => { deliveries++; }) });
  const result = await agent.stream("制定计划", { abortSignal: cancel.signal });
  for await (const chunk of toAISdkStream(result, { from: "agent", version: "v7" })) {
    if (chunk.type === "text-delta") cancel.abort();
  }
  assert.equal(providerAborted, true);
  assert.equal(deliveries, 1);
});
