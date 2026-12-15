import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { readdir } from "node:fs/promises";

export async function shortcutFolders() {
  const command = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); 'DesktopDirectory','CommonDesktopDirectory','Programs','CommonPrograms' | ForEach-Object { [Environment]::GetFolderPath($_) }";
  try {
    const { stdout } = await promisify(execFile)(path.join(process.env.SystemRoot,"System32","WindowsPowerShell","v1.0","powershell.exe"), ["-NoProfile","-NonInteractive","-Command",command], { windowsHide:true, timeout:5000 });
    return stdout.trim().split(/\r?\n/).filter(Boolean);
  } catch { return []; }
}

export async function gameShortcut(kind, roots) {
  const names = kind === "emulator" ? [/^明日方舟[- ]?MuMu模拟器\d*\.lnk$/i] : [/^明日方舟\.lnk$/i,/^鹰角启动器\.lnk$/i];
  const hits = [];
  async function scan(dir, depth) {
    let entries;
    try { entries = await readdir(dir,{withFileTypes:true}); } catch { return; }
    for (const item of entries) {
      const full = path.join(dir,item.name);
      if (item.isDirectory() && depth > 0) await scan(full,depth-1);
      if (!item.isFile()) continue;
      const rank = names.findIndex(pattern=>pattern.test(item.name));
      if (rank >= 0) hits.push({full,rank});
    }
  }
  for (const dir of roots) await scan(dir,2);
  return hits.sort((a,b)=>a.rank-b.rank || a.full.length-b.full.length)[0]?.full;
}
