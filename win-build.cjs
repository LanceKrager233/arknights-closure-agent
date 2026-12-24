const path = require("node:path");
if (process.version !== "v24.14.0" || process.platform !== "win32" || process.arch !== "x64") throw Error("Build with Windows x64 Node.js 24.14.0");
module.exports = {
  appId: "autos.riic.closure",
  productName: "Closure Agent",
  asar: false,
  npmRebuild: false,
  electronDist: path.resolve("node_modules/electron/dist"),
  files: ["*.mjs", "!*.test.mjs", "*.cjs", "!win-build.cjs", "*.css", "catalog-ui.js", "desk.html", "maa-*.py", "win32_window.py", "maa-native.ps1", "public/**/*", "data/**/*", "docs/**/*", "skills/**/*", "vendor/**/*", "package.json"],
  async afterPack({ appOutDir }) {
    const root = path.join(appOutDir, "resources");
    const fs = require("node:fs/promises");
    const app = path.join(root, "app");
    await fs.access(path.join(root, "runtime", "node.exe"));
    for (const script of ["maa-screen.py", "maa-wakeup.py"]) {
      const code = await fs.readFile(path.join(app, script), "utf8");
      for (const [, name] of code.matchAll(/^from (\w+) import /gm)) {
        if (require("node:fs").existsSync(path.join(__dirname, name + ".py"))) {
          await fs.access(path.join(app, name + ".py"));
        }
      }
    }
  },
  extraResources: [
    {from: process.execPath, to: "runtime/node.exe"},
    {from: "packaging/node-LICENSE", to: "runtime/LICENSE"}
  ],
  win: {target: ["nsis", "portable"], signAndEditExecutable: false},
  nsis: {artifactName: "Closure-Agent-Setup-${version}-x64.exe", oneClick: true, perMachine: false, createDesktopShortcut: true, runAfterFinish: false},
  portable: {artifactName: "Closure-Agent-Portable-${version}-x64.exe"}
};
