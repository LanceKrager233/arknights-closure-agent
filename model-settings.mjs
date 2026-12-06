import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

export const modelConfigFile = path.join(process.env.LOCALAPPDATA || homedir(), "RIIC-Butler", "model.json");

function powershellPath() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

async function dpapi(script, value) {
  if (process.platform !== "win32") throw new Error("模型密钥持久化需要 Windows DPAPI。");
  const { stdout } = await promisify(execFile)(powershellPath(), ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide:true, env:{...process.env, RIIC_MODEL_SECRET:value}, maxBuffer:1024 * 1024,
  });
  return stdout.trim();
}

export function protectSecret(value) {
  return dpapi("Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes($env:RIIC_MODEL_SECRET); $p=[Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($p)", value);
}

export function unprotectSecret(value) {
  return dpapi("Add-Type -AssemblyName System.Security; $p=[Convert]::FromBase64String($env:RIIC_MODEL_SECRET); $b=[Security.Cryptography.ProtectedData]::Unprotect($p,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Text.Encoding]::UTF8.GetString($b)", value);
}

export function validateModelSettings({model, baseURL, apiKey}) {
  model = typeof model === "string" ? model.trim() : "";
  baseURL = typeof baseURL === "string" ? baseURL.trim() : "";
  apiKey = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!/^[\w.-]+\/[\w./:-]+$/.test(model) || !apiKey) throw new Error("请填写 API Key 和 provider/model。");
  if (baseURL && (!URL.canParse(baseURL) || new URL(baseURL).protocol !== "https:")) throw new Error("模型地址必须是 HTTPS URL。");
  return {model, baseURL, apiKey};
}

export async function saveModelSettings(settings, file = modelConfigFile, protect = protectSecret) {
  const valid = validateModelSettings(settings);
  const record = {version:1, model:valid.model, baseURL:valid.baseURL, protectedKey:await protect(valid.apiKey)};
  await mkdir(path.dirname(file), {recursive:true});
  const temp = file + "." + randomUUID();
  try { await writeFile(temp, JSON.stringify(record), {encoding:"utf8", mode:0o600}); await rename(temp,file); }
  finally { await rm(temp,{force:true}); }
  return {model:valid.model, baseURL:valid.baseURL, configured:true};
}

export async function readModelSettings(file = modelConfigFile, unprotect = unprotectSecret) {
  try {
    const record = JSON.parse(await readFile(file,"utf8"));
    if (record.version !== 1 || typeof record.protectedKey !== "string") throw new Error("模型配置格式无效。");
    return validateModelSettings({model:record.model, baseURL:record.baseURL, apiKey:await unprotect(record.protectedKey)});
  } catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export async function clearModelSettings(file = modelConfigFile) { await rm(file,{force:true}); }

export async function publicModelSettings(file = modelConfigFile) {
  try {
    const record=JSON.parse(await readFile(file,"utf8"));
    if (record.version !== 1 || typeof record.protectedKey !== "string") throw new Error("模型配置格式无效。");
    const {model,baseURL}=validateModelSettings({model:record.model,baseURL:record.baseURL,apiKey:"configured"});
    return {model,baseURL,configured:true};
  } catch (error) { if (error.code === "ENOENT") return {configured:false}; throw error; }
}
