import { Mastra } from "@mastra/core/mastra";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { LibSQLStore } from "@mastra/libsql";
import { z } from "zod";

const goal = z.object({ goal: z.string() });
const confirm = createStep({
  id: "confirm-goal", inputSchema: goal, outputSchema: goal,
  suspendSchema: goal, resumeSchema: z.object({ approved: z.boolean() }),
  execute: async ({ inputData, resumeData, suspend }) => {
    if (!resumeData) return suspend(inputData);
    if (!resumeData.approved) throw new Error("博士取消了目标");
    return inputData;
  },
});
const workflow = createWorkflow({ id: "plan-goal", inputSchema: goal, outputSchema: goal })
  .then(confirm).commit();
const [mode, url, runId] = process.argv.slice(2);
const app = new Mastra({ workflows: { workflow }, storage: new LibSQLStore({ id: "local", url }), logger: false });
const run = await app.getWorkflow("workflow").createRun({ runId });
const result = mode === "start" ? await run.start({ inputData: { goal: "先平铺精二" } }) :
  await run.resume({ step: "confirm-goal", resumeData: { approved: true } });
console.log(JSON.stringify({ runId: run.runId, status: result.status, result: result.result }));
