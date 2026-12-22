import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { appDataDir, loadDotEnv } from "./runtime-paths.mjs";

export const modelConfigFile = path.join(appDataDir(), "model.json");
function resolveConfigFile(file) {
  return file === modelConfigFile ? path.join(appDataDir(), "model.json") : file;
}

function envModelFallback() {
  loadDotEnv();
  const apiKey = process.env.RIIC_API_KEY?.trim();
  const model = process.env.RIIC_MODEL?.trim();
  const baseURL = process.env.RIIC_BASE_URL?.trim() || "";
  if (!apiKey || !model) return null;
  try {
    return validateModelSettings({ model, baseURL, apiKey });
  } catch {
    return null;
  }
}

function powershellPath() {
  return path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

async function dpapi(script, value) {
  if (process.platform !== "win32") throw new Error("模型密钥持久化需要 Windows DPAPI。");
  const { stdout } = await promisify(execFile)(powershellPath(), ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide:true, env:{...process.env, RIIC_MODEL_SECRET:value}, maxBuffer:1024 * 1024, timeout:15000,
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
  if (baseURL) {
    const url = URL.parse(baseURL);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.hash || url.search)
      throw new Error("模型地址须为 HTTPS，不能包含账号、密码、查询参数或片段。");
  }
  return {model, baseURL, apiKey};
}

async function readRecord(file) {
  let raw;
  try { raw = await readFile(file,"utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const record = JSON.parse(raw);
  if (record?.version !== 1 || typeof record.protectedKey !== "string" || !record.protectedKey)
    throw new Error("模型配置格式无效。");
  validateModelSettings({...record, apiKey:"configured"});
  return record;
}

export async function saveModelSettings(settings, file = modelConfigFile, protect = protectSecret) {
  file = resolveConfigFile(file);
  const reuse = settings.apiKey == null || (typeof settings.apiKey === "string" && !settings.apiKey.trim());
  const valid = validateModelSettings(reuse ? {...settings,apiKey:"configured"} : settings);
  let protectedKey;
  if (reuse) {
    const previous = await readRecord(file);
    if (!previous) throw new Error("请填写 API Key。");
    if (previous.baseURL !== valid.baseURL || previous.model.split("/")[0] !== valid.model.split("/")[0])
      throw new Error("更换服务商或接口地址时，请重新填写 API Key。");
    protectedKey = previous.protectedKey;
  } else {
    protectedKey = await protect(valid.apiKey);
    if (!protectedKey) throw new Error("模型密钥加密失败。");
  }
  const record = {version:1, model:valid.model, baseURL:valid.baseURL, protectedKey};
  await mkdir(path.dirname(file), {recursive:true});
  const temp = file + "." + randomUUID();
  try { await writeFile(temp, JSON.stringify(record), {encoding:"utf8", mode:0o600}); await rename(temp,file); }
  finally { await rm(temp,{force:true}); }
  return {model:valid.model, baseURL:valid.baseURL, configured:true};
}

export async function readModelSettings(file = modelConfigFile, unprotect = unprotectSecret) {
  const target = resolveConfigFile(file);
  const record = await readRecord(target);
  if (!record) return file === modelConfigFile ? envModelFallback() : null;
  return validateModelSettings({model:record.model, baseURL:record.baseURL, apiKey:await unprotect(record.protectedKey)});
}

export async function clearModelSettings(file = modelConfigFile) { await rm(resolveConfigFile(file),{force:true}); }

export async function publicModelSettings(file = modelConfigFile) {
  const target = resolveConfigFile(file);
  const record = await readRecord(target);
  if (!record) {
    if (file === modelConfigFile) {
      const envFallback = envModelFallback();
      if (envFallback) return { model: envFallback.model, baseURL: envFallback.baseURL, configured: true, source: "env" };
    }
    return { configured: false };
  }
  return {model:record.model,baseURL:record.baseURL,configured:true};
}
