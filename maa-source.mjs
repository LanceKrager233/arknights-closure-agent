import { execFile } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const run = promisify(execFile);
const root = process.env.MAA_SOURCE_DIR || path.join(homedir(), "Documents", "knowledge", "MAA-source");
const sourceTypes = "*.{cpp,h,hpp,c,cs,xaml,axaml,py,go,rs,java,kt,swift,dart,csproj,json,md,cmake,toml,yaml,yml,sh,ps1}";

export const maaSourceTool = createTool({
  id: "search_maa_source",
  description: "在官方 MAA 源码中按单个标识符或字面短语查实现。示例 AsstAttachWindow、StartUp、InfrastTask。可按目录缩小范围，返回提交、路径、行号及上下文。",
  inputSchema: z.object({
    term: z.string().trim().min(2).max(100),
    scope: z.enum(["src", "include", "resource/tasks", "docs", "tools", "test", "src/MaaCore", "src/MaaWpfGui", "src/Python"]).optional(),
  }),
  execute: async ({term, scope}) => {
    const options = {cwd:root, windowsHide:true, timeout:10000};
    try {
      const {stdout:head} = await run("git", ["rev-parse","HEAD"], options);
      const args = ["--no-config","--color","never","-n","--with-filename","-F","-i","-C","2","-m","3","--max-columns","500","-g",sourceTypes,"--",term,...(scope ? [scope] : ["src","include","resource/tasks","docs","tools","test"])];
      let matches;
      try {
        ({stdout:matches} = await run("rg", args, {...options,maxBuffer:512*1024}));
      } catch (err) {
        if (err.code===1) matches="";
        else if(err.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && err.stdout) matches=err.stdout;
        else throw err;
      }
      return {repository:"MaaAssistantArknights/MaaAssistantArknights",commit:head.trim(),matches:matches.slice(0,16000),truncated:matches.length>16000};
    } catch {
      return {error:"MAA 源码检索不可用，请检查本机源码目录、Git 和 ripgrep。"};
    }
  },
});
