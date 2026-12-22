import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { checkedEntry, findMumuArknightsEntry, findMumuEntry, readEntry, saveEntry } from "./desktop-game.mjs";
import { checkedMaaEntry, findMaaEntry, readMaaEntry } from "./desktop-maa.mjs";
import { publicModelSettings } from "./model-settings.mjs";
import {
  REPO_ROOT,
  appDataDir,
  checkPythonCapabilities,
  inspectMaaInstallation,
  loadDotEnv,
  resolveKnowledgeRoot,
  resolvePythonExecutable,
} from "./runtime-paths.mjs";
import { gameShortcut, shortcutFolders } from "./windows-folders.mjs";

async function countMarkdown(root) {
  const docs = path.join(root, "docs");
  let count = 0;
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const item of entries) {
      if (item.isDirectory()) await walk(path.join(dir, item.name));
      else if (item.isFile() && item.name.toLowerCase().endsWith(".md")) count++;
    }
  }
  await walk(docs);
  return count;
}

export async function getSetupStatus() {
  loadDotEnv();
  const [major, minor] = process.versions.node.split(".").map(Number);
  const nodeOk = major > 22 || (major === 22 && minor >= 13);

  const kbRoot = resolveKnowledgeRoot();
  const kbDocs = await countMarkdown(kbRoot);

  let recruitCount = 0;
  try {
    const pool = JSON.parse(await readFile(path.join(REPO_ROOT, "data", "recruit-pool.json"), "utf8"));
    recruitCount = pool?.operators?.length || 0;
  } catch {}

  const [model, pyInfo] = await Promise.all([publicModelSettings(), resolvePythonExecutable()]);
  const pyCaps = await checkPythonCapabilities(pyInfo);

  let maaEntry = null;
  try {
    maaEntry = await checkedMaaEntry(await readMaaEntry());
  } catch {}
  const maaInfo = await inspectMaaInstallation(maaEntry);

  let officialGame = null;
  try {
    officialGame = await checkedEntry(await readEntry());
  } catch {}
  const [mumuArknights, mumuPlayer] = await Promise.all([
    findMumuArknightsEntry().catch(() => null),
    findMumuEntry().catch(() => null),
  ]);

  return {
    platform: process.platform,
    repoRoot: REPO_ROOT,
    dataDir: appDataDir(),
    portableMode: Boolean(process.env.RIIC_BUTLER_DATA_DIR?.trim()),
    node: { version: process.version, ok: nodeOk },
    knowledge: {
      root: kbRoot,
      bundled: path.resolve(kbRoot) === path.resolve(REPO_ROOT),
      docCount: kbDocs,
      ok: kbDocs > 0,
    },
    recruitPool: { count: recruitCount, ok: recruitCount > 0 },
    model,
    python: pyCaps,
    maa: maaInfo,
    game: {
      official: officialGame,
      mumuArknights,
      mumuPlayer,
      ok: Boolean(officialGame || mumuArknights || mumuPlayer),
    },
  };
}

export async function autoDiscoverSetup() {
  const discovered = { maa: null, officialGame: null, mumuArknights: null, mumuPlayer: null };
  discovered.maa = await findMaaEntry().catch(() => null);
  discovered.mumuArknights = await findMumuArknightsEntry().catch(() => null);
  discovered.mumuPlayer = await findMumuEntry().catch(() => null);

  if (process.platform === "win32") {
    try {
      const existing = await checkedEntry(await readEntry()).catch(() => null);
      if (existing) {
        discovered.officialGame = existing;
      } else {
        const folders = await shortcutFolders();
        const shortcut = await gameShortcut("official", folders);
        if (shortcut && (await stat(shortcut).catch(() => null))?.isFile()) {
          await saveEntry(shortcut, undefined, "official");
          discovered.officialGame = shortcut;
        }
      }
    } catch {}
  }

  return { discovered, status: await getSetupStatus() };
}
