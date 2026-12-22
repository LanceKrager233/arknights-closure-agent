const el = (id) => document.getElementById(id);

function getContext() {
  return window.closureApp?.getContext?.() || { game: "arknights", role: null, threadId: "main" };
}

function formatDuration(minutes) {
  if (minutes <= 0) return "已满";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${m}m后满` : `${m}m后满`;
}

// Sanity Pill + SSE Events
const sanityPill = el("sanity-pill");
export async function refreshSanityPill() {
  if (!sanityPill) return;
  const { game, role } = getContext();
  if (game !== "arknights" || !role) {
    sanityPill.hidden = true;
    return;
  }
  try {
    const r = await fetch(`/sanity?role=${encodeURIComponent(role)}`);
    if (!r.ok) return;
    const { estimate } = await r.json();
    if (!estimate) {
      sanityPill.hidden = false;
      sanityPill.textContent = "理智 · 点击同步";
      sanityPill.title = "点击让可露希尔查一次当前理智，之后可按 6 分钟/点自动推算";
      return;
    }
    sanityPill.hidden = false;
    sanityPill.textContent = `⚡ 理智 ${estimate.estimated}/${estimate.max} (${formatDuration(estimate.remainingMinutes)})`;
    sanityPill.title = `上次观测：${estimate.observed}/${estimate.max} · 预计回满：${estimate.fullAtText}`;
  } catch {}
}

if (sanityPill) {
  sanityPill.onclick = () => {
    window.closureApp?.send?.("现在还有多少理智");
  };
}
setInterval(refreshSanityPill, 60_000);
window.addEventListener("closure:context-change", refreshSanityPill);

// SSE Events from Croner Scheduler & Sanity Tracker
let eventsSource = null;
function connectEvents() {
  try {
    eventsSource?.close();
    eventsSource = new EventSource("/events");
    eventsSource.addEventListener("sanity", () => refreshSanityPill());
    eventsSource.addEventListener("schedule", (evt) => {
      try {
        const data = JSON.parse(evt.data);
        window.closureApp?.appendNotice?.("定时提醒 · " + (data.name || "可露希尔"), data.message || "");
        if ("Notification" in window && Notification.permission === "granted") {
          new Notification("可露希尔 · " + (data.name || "提醒"), { body: data.message });
        }
      } catch {}
    });
  } catch {}
}
connectEvents();

// Personal Working Memory & Threads Dialog
const memDialog = el("memory-dialog");
const memText = el("memory-content");
const memStatus = el("memory-status");
const threadList = el("memory-threads");

async function loadMemoryDialog() {
  const { role, threadId } = getContext();
  memStatus.textContent = "正在读取本机持久化记忆…";
  threadList.replaceChildren();
  const [memRes, threadsRes] = await Promise.all([
    fetch(`/memory?role=${encodeURIComponent(role || "")}&thread=${encodeURIComponent(threadId || "main")}`),
    fetch(`/threads?role=${encodeURIComponent(role || "")}`),
  ]);
  const mem = await memRes.json();
  const thr = await threadsRes.json();
  memText.value = mem.content || "";
  memStatus.textContent = `档案范围：${mem.resourceId}`;
  for (const t of thr.threads || []) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const span = document.createElement("span");
    span.textContent = `${t.title || t.id} · ${new Date(t.updatedAt).toLocaleString("zh-CN")}`;
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "删除";
    del.onclick = async () => {
      await fetch(`/threads/${encodeURIComponent(t.id)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      await loadMemoryDialog();
    };
    row.append(span, del);
    threadList.append(row);
  }
  if (!threadList.children.length) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "暂无已持久化的模型对话线程（模型模式下对话会自动保存到 LibSQL）。";
    threadList.append(empty);
  }
}

el("memory-open")?.addEventListener("click", async () => {
  if (!memDialog.open) memDialog.showModal();
  await loadMemoryDialog();
});

el("memory-save")?.addEventListener("click", async () => {
  const { role, threadId } = getContext();
  memStatus.textContent = "保存中…";
  const r = await fetch("/memory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role, thread: threadId || "main", content: memText.value }),
  });
  memStatus.textContent = r.ok ? "已保存到 LibSQL Working Memory（模型每次回复会自动携带）。" : "保存失败。";
});

// MCP Hub Dialog
const mcpDialog = el("mcp-dialog");
const mcpPresetsEl = el("mcp-presets");
const mcpServersEl = el("mcp-servers");
const mcpStatus = el("mcp-status");

function renderMcp(data) {
  mcpStatus.textContent = `当前已激活外部 MCP 工具数：${data.totalTools}`;
  mcpPresetsEl.replaceChildren();
  for (const p of data.presets || []) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const info = document.createElement("span");
    info.textContent = `${p.label}（${p.url}）${p.error ? " · 错误：" + p.error : p.tools.length ? ` · ${p.tools.length} 个工具` : ""}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = p.enabled ? "已启用（点击停用）" : "启用";
    btn.onclick = async () => {
      btn.disabled = true;
      const r = await fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "togglePreset", id: p.id, enabled: !p.enabled }),
      });
      renderMcp(await r.json());
    };
    row.append(info, btn);
    mcpPresetsEl.append(row);
  }
  mcpServersEl.replaceChildren();
  for (const s of data.servers || []) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const info = document.createElement("span");
    info.textContent = `${s.name} (${s.url}) ${s.error ? "· 错误：" + s.error : `· ${s.tools?.length || 0} 个工具`}`;
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "移除";
    del.onclick = async () => {
      const r = await fetch("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "removeServer", id: s.id }),
      });
      renderMcp(await r.json());
    };
    row.append(info, del);
    mcpServersEl.append(row);
  }
}

el("mcp-open")?.addEventListener("click", async () => {
  if (!mcpDialog.open) mcpDialog.showModal();
  mcpStatus.textContent = "正在读取 MCP 配置…";
  const r = await fetch("/mcp");
  renderMcp(await r.json());
});

el("mcp-refresh")?.addEventListener("click", async () => {
  mcpStatus.textContent = "正在探测已启用 MCP 工具列表…";
  const r = await fetch("/mcp?refresh=1");
  renderMcp(await r.json());
});

el("mcp-add-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = el("mcp-name").value.trim();
  const url = el("mcp-url").value.trim();
  if (!name || !url) return;
  mcpStatus.textContent = "正在连接并拉取工具…";
  const r = await fetch("/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "addServer", name, url, enabled: true }),
  });
  const payload = await r.json();
  if (!r.ok) {
    mcpStatus.textContent = payload.error || "添加失败。";
    return;
  }
  el("mcp-name").value = "";
  el("mcp-url").value = "";
  renderMcp(payload);
});

// Croner Scheduler Dialog
const schDialog = el("schedule-dialog");
const schList = el("schedule-list");
const schStatus = el("schedule-status");

function renderSchedules(schedules) {
  schList.replaceChildren();
  for (const s of schedules || []) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const info = document.createElement("span");
    const next = s.nextRun ? `下次 ${new Date(s.nextRun).toLocaleString("zh-CN")}` : "已暂停";
    info.textContent = `${s.name} [${s.cron}] · ${next}`;
    const actions = document.createElement("span");
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = s.enabled ? "暂停" : "启用";
    toggle.onclick = async () => {
      const r = await fetch("/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle", id: s.id, enabled: !s.enabled, role: getContext().role }),
      });
      const data = await r.json();
      renderSchedules(data.schedules);
    };
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "删除";
    del.onclick = async () => {
      const r = await fetch("/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: s.id, role: getContext().role }),
      });
      const data = await r.json();
      renderSchedules(data.schedules);
    };
    actions.append(toggle, " ", del);
    row.append(info, actions);
    schList.append(row);
  }
  if (!schList.children.length) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = "暂无定时提醒（基于 Croner 引擎，北京时间）。可快速创建基建换班或企鹅物流缓存刷新。";
    schList.append(p);
  }
}

el("schedule-open")?.addEventListener("click", async () => {
  if (!schDialog.open) schDialog.showModal();
  const { role } = getContext();
  const r = await fetch(`/schedules?role=${encodeURIComponent(role || "")}`);
  const data = await r.json();
  renderSchedules(data.schedules);
});

el("schedule-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const { role } = getContext();
  const r = await fetch("/schedules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create",
      role,
      name: el("sch-name").value.trim(),
      cron: el("sch-cron").value.trim(),
      kind: el("sch-kind").value,
      message: el("sch-msg").value.trim(),
    }),
  });
  const data = await r.json();
  if (!r.ok) {
    schStatus.textContent = data.error || "创建失败。";
    return;
  }
  schStatus.textContent = "已添加定时任务。";
  el("sch-name").value = "";
  el("sch-msg").value = "";
  renderSchedules(data.schedules);
});

el("sch-preset-base")?.addEventListener("click", () => {
  el("sch-name").value = "基建早晚换班提醒";
  el("sch-cron").value = "0 8,20 * * *";
  el("sch-kind").value = "reminder";
  el("sch-msg").value = "博士，该进罗德岛看看贸易站/制造站换班和线索啦！";
});

el("sch-preset-penguin")?.addEventListener("click", () => {
  el("sch-name").value = "企鹅物流掉率自动更新";
  el("sch-cron").value = "0 6 * * *";
  el("sch-kind").value = "refresh_penguin";
  el("sch-msg").value = "刷新国服最新关卡掉率缓存";
});

// Copilot download helper exposed cleanly on container elements
export async function handleCopilotDownload(id, button) {
  button.disabled = true;
  const orig = button.textContent;
  button.textContent = `下载作业 #${id}…`;
  try {
    const r = await fetch("/copilot/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error || "下载失败");
    button.textContent = `已保存：${data.filePath.split(/[\\/]/).pop()}`;
  } catch (e) {
    button.textContent = `${orig}（失败：${e.message}）`;
    button.disabled = false;
  }
}
window.closureCopilotDownload = handleCopilotDownload;
refreshSanityPill();
