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

// Sanity Pill + Live SSE Events
const sanityPill = el("sanity-pill");
export async function refreshSanityPill() {
  if (!sanityPill) return;
  const { game, role } = getContext();
  if (game !== "arknights") {
    sanityPill.hidden = true;
    return;
  }
  if (!role) {
    sanityPill.hidden = false;
    sanityPill.dataset.unbound = "true";
    sanityPill.textContent = "👤 未绑定角色";
    sanityPill.title = "点击选择或添加明日方舟角色档案（同步理智、干员与仓库）";
    return;
  }
  delete sanityPill.dataset.unbound;
  try {
    const r = await fetch(`/sanity?role=${encodeURIComponent(role)}`);
    if (!r.ok) return;
    const { estimate } = await r.json();
    if (!estimate) {
      sanityPill.hidden = false;
      sanityPill.textContent = "⚡ 理智 · 点击同步";
      sanityPill.title = "点击让可露希尔查一次当前理智，之后按 6 分钟/点自动推算";
      return;
    }
    sanityPill.hidden = false;
    sanityPill.textContent = `⚡ 理智 ${estimate.estimated}/${estimate.max} (${formatDuration(estimate.remainingMinutes)})`;
    sanityPill.title = `上次观测：${estimate.observed}/${estimate.max} · 预计回满：${estimate.fullAtText}`;
  } catch {}
}

if (sanityPill) {
  sanityPill.onclick = () => {
    if (sanityPill.dataset.unbound === "true") {
      el("player-open")?.click();
      return;
    }
    window.closureApp?.send?.("现在还有多少理智");
  };
}
setInterval(refreshSanityPill, 60_000);
window.addEventListener("closure:context-change", refreshSanityPill);

// Draggable & Closable Arknights Screen Monitor PiP Widget
const pip = el("game-monitor-pip");
const pipHead = pip?.querySelector(".pip-head");
const pipViewport = el("pip-viewport");
const pipFrame = el("pip-frame");
const pipReticle = el("pip-reticle");
const pipCoords = el("pip-coords");
const pipEmpty = el("pip-empty");
const pipStatus = el("pip-status");
const pipDot = el("pip-dot");
const pipAutoBtn = el("pip-auto");
const pipOcrBox = el("pip-ocr-box");
const pipOcrText = el("pip-ocr-text");
const pipOcrCount = el("pip-ocr-count");
const quickChipsEl = el("quick-chips");
const toastEl = el("closure-toast");

let toastTimer = null;
export function showToast(msg, ms = 2600) {
  if (!toastEl || !msg) return;
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, ms);
}

const PIP_POS_KEY = "closure.pip.pos";
function applySavedPipPos() {
  if (!pip) return;
  try {
    const raw = localStorage.getItem(PIP_POS_KEY);
    if (!raw) return;
    const { left, top } = JSON.parse(raw);
    if (Number.isFinite(left) && Number.isFinite(top)) {
      const maxX = Math.max(8, window.innerWidth - pip.offsetWidth - 8);
      const maxY = Math.max(8, window.innerHeight - 60);
      pip.style.left = `${Math.max(8, Math.min(left, maxX))}px`;
      pip.style.top = `${Math.max(8, Math.min(top, maxY))}px`;
      pip.style.right = "auto";
      pip.style.bottom = "auto";
    }
  } catch {}
}

if (pip && pipHead) {
  let drag = null;
  pipHead.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    const rect = pip.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, origLeft: rect.left, origTop: rect.top };
    pipHead.setPointerCapture(e.pointerId);
  });
  pipHead.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const maxX = Math.max(8, window.innerWidth - pip.offsetWidth - 8);
    const maxY = Math.max(8, window.innerHeight - 44);
    const left = Math.max(8, Math.min(drag.origLeft + dx, maxX));
    const top = Math.max(8, Math.min(drag.origTop + dy, maxY));
    pip.style.left = `${left}px`;
    pip.style.top = `${top}px`;
    pip.style.right = "auto";
    pip.style.bottom = "auto";
  });
  const finishDrag = () => {
    if (!drag) return;
    drag = null;
    try {
      const r = pip.getBoundingClientRect();
      localStorage.setItem(PIP_POS_KEY, JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    } catch {}
  };
  pipHead.addEventListener("pointerup", finishDrag);
  pipHead.addEventListener("pointercancel", finishDrag);
}

function syncPipBodyClass() {
  document.body.classList.toggle("pip-open", Boolean(pip && !pip.hidden));
  document.body.classList.toggle("pip-collapsed", Boolean(pipViewport?.hidden));
}

let pipDismissedTask = "";
let lastActiveTask = "";
let pipClickPending = false;
const pipSeize = el("pip-seize");
const pipResizeBtn = el("pip-resize");
const PIP_SEIZE_KEY = "closure.pip.seize.v2";
const PIP_WIDE_KEY = "closure.pip.wide";
if (pipSeize) {
  try {
    pipSeize.checked = localStorage.getItem(PIP_SEIZE_KEY) !== "false";
  } catch {
    pipSeize.checked = true;
  }
  pipSeize.addEventListener("change", () => {
    try {
      localStorage.setItem(PIP_SEIZE_KEY, String(pipSeize.checked));
    } catch {}
  });
}

if (pip && pipResizeBtn) {
  const applyWide = (wide) => {
    pip.classList.toggle("pip-wide", Boolean(wide));
    pipResizeBtn.textContent = wide ? "⊟" : "⊡";
    pipResizeBtn.title = wide ? "切换标准尺寸" : "放大实时画面小窗";
    if (pip.style.left && pip.style.left !== "auto") {
      const curLeft = parseFloat(pip.style.left);
      if (Number.isFinite(curLeft)) {
        const maxX = Math.max(8, window.innerWidth - pip.offsetWidth - 8);
        pip.style.left = `${Math.max(8, Math.min(curLeft, maxX))}px`;
      }
    }
  };
  try {
    applyWide(localStorage.getItem(PIP_WIDE_KEY) === "true");
  } catch {}
  pipResizeBtn.addEventListener("click", () => {
    const next = !pip.classList.contains("pip-wide");
    applyWide(next);
    try {
      localStorage.setItem(PIP_WIDE_KEY, String(next));
    } catch {}
  });
}

function showPipReticle(x, y, w, h, pulse = false) {
  if (!pipReticle) return;
  pipReticle.hidden = false;
  pipReticle.style.left = `${(x / 12.8).toFixed(2)}%`;
  pipReticle.style.top = `${(y / 7.2).toFixed(2)}%`;
  pipReticle.style.width = `${(w / 12.8).toFixed(2)}%`;
  pipReticle.style.height = `${(h / 7.2).toFixed(2)}%`;
  if (pulse) {
    pipReticle.classList.remove("pulse");
    void pipReticle.offsetWidth;
    pipReticle.classList.add("pulse");
  }
}

function mapPipClickToMaa(evt, img) {
  if (!img || img.hidden) return null;
  const rect = img.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const nw = img.naturalWidth || 1280;
  const nh = img.naturalHeight || 720;
  const boxRatio = rect.width / rect.height;
  const imgRatio = nw / nh;
  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (imgRatio > boxRatio) {
    renderH = rect.width / imgRatio;
    offsetY = (rect.height - renderH) / 2;
  } else {
    renderW = rect.height * imgRatio;
    offsetX = (rect.width - renderW) / 2;
  }
  const rx = (evt.clientX - rect.left - offsetX) / renderW;
  const ry = (evt.clientY - rect.top - offsetY) / renderH;
  if (rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
  return {
    x: Math.max(0, Math.min(1279, Math.round(rx * 1280))),
    y: Math.max(0, Math.min(719, Math.round(ry * 720))),
  };
}

function renderScreenTelemetry(data) {
  if (!pip || !data) return;
  lastActiveTask = data.activeTask || "";
  if (!lastActiveTask) pipDismissedTask = "";
  if (data.activeTask && pip.hidden && pipDismissedTask !== data.activeTask) {
    pip.hidden = false;
    applySavedPipPos();
  }
  syncPipBodyClass();
  const active = Boolean(data.activeTask || data.monitor?.enabled);
  pipDot?.classList.toggle("live", active);
  if (pipAutoBtn) {
    const enabled = Boolean(data.monitor?.enabled);
    pipAutoBtn.dataset.active = String(enabled);
    pipAutoBtn.textContent = enabled ? "监控中 (点击暂停)" : "自动监控";
  }
  if (pipStatus) {
    if (data.error) pipStatus.textContent = `⚠️ ${data.error}`;
    else if (data.actionText) pipStatus.textContent = `${data.activeTask ? `[${data.activeTask}] ` : ""}${data.actionText}`;
    else if (data.hasFrame) pipStatus.textContent = `最近画面：${new Date(data.ts).toLocaleTimeString("zh-CN")}`;
    else pipStatus.textContent = "待机中 · 等待画面输入";
  }
  if (data.hasFrame && pipFrame && pipEmpty) {
    pipFrame.hidden = false;
    pipEmpty.hidden = true;
    pipFrame.src = `/screen/frame?t=${data.ts || Date.now()}`;
  }
  if (pipReticle) {
    if (Array.isArray(data.rect) && data.rect.length === 4) {
      const [x, y, w, h] = data.rect;
      showPipReticle(x, y, w, h);
    } else {
      pipReticle.hidden = true;
    }
  }
  if (Array.isArray(data.ocr) && data.ocr.length && pipOcrBox && pipOcrText && pipOcrCount) {
    pipOcrBox.hidden = false;
    pipOcrCount.textContent = String(data.ocr.length);
    pipOcrText.replaceChildren();
    for (const item of data.ocr) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pip-ocr-item";
      const label = document.createElement("span");
      label.textContent = item.text || "(空)";
      const coords = document.createElement("small");
      if (Array.isArray(item.rect) && item.rect.length === 4) {
        const [x, y, w, h] = item.rect;
        const cx = Math.round(x + w / 2);
        const cy = Math.round(y + h / 2);
        coords.textContent = `${cx},${cy}`;
        btn.title = `点击画面坐标 (${cx}, ${cy})`;
        btn.addEventListener("mouseenter", () => showPipReticle(x, y, w, h));
        btn.addEventListener("click", () => sendPipClick(cx, cy));
      }
      btn.append(label, coords);
      pipOcrText.append(btn);
    }
  }
}

async function openPipMonitor() {
  if (!pip) return;
  pipDismissedTask = "";
  pip.hidden = !pip.hidden;
  syncPipBodyClass();
  if (!pip.hidden) {
    applySavedPipPos();
    const r = await fetch("/screen/telemetry").catch(() => null);
    if (r?.ok) renderScreenTelemetry(await r.json());
  }
}

el("monitor-open")?.addEventListener("click", openPipMonitor);
el("monitor-toggle")?.addEventListener("click", openPipMonitor);

el("pip-collapse")?.addEventListener("click", () => {
  if (!pipViewport) return;
  pipViewport.hidden = !pipViewport.hidden;
  el("pip-collapse").textContent = pipViewport.hidden ? "□" : "―";
  syncPipBodyClass();
});

el("pip-close")?.addEventListener("click", async () => {
  if (!pip) return;
  if (lastActiveTask) pipDismissedTask = lastActiveTask;
  pip.hidden = true;
  syncPipBodyClass();
  if (pipAutoBtn?.dataset.active === "true") {
    await fetch("/screen/monitor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }).catch(() => {});
  }
});

async function sendPipClick(x, y) {
  if (pipClickPending) return;
  pipClickPending = true;
  showPipReticle(Math.max(0, x - 18), Math.max(0, y - 18), 36, 36, true);
  if (pipStatus) pipStatus.textContent = `正在点击游戏画面 (${x}, ${y})…`;
  try {
    const r = await fetch("/screen/click", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        x,
        y,
        preferSeize: pipSeize ? Boolean(pipSeize.checked) : true,
      }),
    });
    const payload = await r.json().catch(() => null);
    if (payload) renderScreenTelemetry(payload);
    else if (pipStatus) pipStatus.textContent = "小窗点击请求失败。";
  } catch {
    if (pipStatus) pipStatus.textContent = "小窗点击通信失败。";
  } finally {
    pipClickPending = false;
  }
}

pipFrame?.addEventListener("mousemove", (evt) => {
  if (!pipCoords) return;
  const point = mapPipClickToMaa(evt, pipFrame);
  if (!point) {
    pipCoords.hidden = true;
    return;
  }
  pipCoords.hidden = false;
  pipCoords.textContent = `MAA ${point.x}, ${point.y}`;
});

pipFrame?.addEventListener("mouseleave", () => {
  if (pipCoords) pipCoords.hidden = true;
});

pipFrame?.addEventListener("click", (evt) => {
  const point = mapPipClickToMaa(evt, pipFrame);
  if (point) void sendPipClick(point.x, point.y);
});

el("pip-front")?.addEventListener("click", async () => {
  if (pipStatus) pipStatus.textContent = "正在将明日方舟切到前台…";
  try {
    const r = await fetch("/screen/focus", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const payload = await r.json().catch(() => null);
    if (payload) renderScreenTelemetry(payload);
    showToast(payload?.ok ? "已将明日方舟窗口置于前台" : (payload?.error || "切前台失败"));
  } catch {
    showToast("切前台请求失败");
  }
});

const QUICK_PROMPTS = {
  arknights: [
    ["⚡ 开始唤醒", "开始唤醒"],
    ["🏭 自动排班", "帮我排个班"],
    ["📦 识别仓库", "识别仓库"],
    ["👥 识别干员", "识别干员"],
    ["💎 理智估算", "现在还有多少理智"],
    ["🎬 查 1-7 作业", "找 1-7 挂机作业"],
  ],
  endfield: [
    ["📘 黎风技能", "黎风有哪些基建技能？"],
    ["🏛 总控中枢", "谁适合总控中枢？"],
    ["⚔ 武器图鉴", "工业零点一是几星武器？"],
  ],
};

function syncContextEnhancements() {
  const { game } = getContext();
  const sub = el("brand-sub");
  if (sub) sub.textContent = game === "endfield" ? "Endfield · Dijiang" : "PRTS · Rhodes Island";
  if (!quickChipsEl) return;
  const rows = QUICK_PROMPTS[game] || QUICK_PROMPTS.arknights;
  quickChipsEl.replaceChildren();
  for (const [label, prompt] of rows) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "quick-chip";
    btn.textContent = label;
    btn.onclick = () => window.closureApp?.send?.(prompt);
    quickChipsEl.append(btn);
  }
}

window.addEventListener("closure:context-change", syncContextEnhancements);
syncContextEnhancements();

el("pip-snap")?.addEventListener("click", async () => {
  if (pipStatus) pipStatus.textContent = "正在抓屏（不会点击游戏）…";
  try {
    const r = await fetch("/screen/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ withOcr: false }),
    });
    const data = await r.json().catch(() => null);
    if (data) renderScreenTelemetry(data);
    else if (pipStatus) pipStatus.textContent = "抓屏请求失败。";
  } catch {
    if (pipStatus) pipStatus.textContent = "抓屏通信失败。";
  }
});

el("pip-ocr")?.addEventListener("click", async () => {
  if (pipStatus) pipStatus.textContent = "正在抓屏并运行 OCR 识别…";
  try {
    const r = await fetch("/screen/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ withOcr: true }),
    });
    const data = await r.json().catch(() => null);
    if (data) renderScreenTelemetry(data);
    else if (pipStatus) pipStatus.textContent = "OCR 请求失败。";
  } catch {
    if (pipStatus) pipStatus.textContent = "OCR 通信失败。";
  }
});

pipAutoBtn?.addEventListener("click", async () => {
  const next = pipAutoBtn.dataset.active !== "true";
  try {
    const r = await fetch("/screen/monitor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: next, intervalMs: 2000 }),
    });
    const data = await r.json().catch(() => null);
    if (data) renderScreenTelemetry(data);
  } catch {
    showToast("切换自动监控失败");
  }
});

el("pip-stop")?.addEventListener("click", async () => {
  if (pipStatus) pipStatus.textContent = "正在发送紧急停止指令…";
  try {
    const r = await fetch("/maa/stop-active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (pipStatus) pipStatus.textContent = r.ok ? "已发送停止信号。" : "停止请求失败。";
    showToast(r.ok ? "已发送紧急停止信号" : "停止请求失败");
  } catch {
    if (pipStatus) pipStatus.textContent = "停止请求通信失败。";
  }
});

// SSE Events from Scheduler, Sanity & Live Screen
let eventsSource = null;
function connectEvents() {
  try {
    eventsSource?.close();
    eventsSource = new EventSource("/events");
    eventsSource.addEventListener("sanity", () => refreshSanityPill());
    eventsSource.addEventListener("screen", (evt) => {
      try {
        renderScreenTelemetry(JSON.parse(evt.data));
      } catch {}
    });
    eventsSource.addEventListener("wake", (evt) => {
      try {
        const data = JSON.parse(evt.data);
        if (data.actionText) window.closureWakeProgress?.(data.actionText);
      } catch {}
    });
    eventsSource.addEventListener("schedule", (evt) => {
      try {
        const data = JSON.parse(evt.data);
        window.closureApp?.appendNotice?.("定时提醒 · " + (data.name || "可露希尔"), data.message || "");
        showToast(`⏰ ${data.name || "定时提醒"}：${data.message || ""}`, 4000);
        if ("Notification" in window && Notification.permission === "granted") {
          new Notification("可露希尔 · " + (data.name || "提醒"), { body: data.message });
        }
      } catch {}
    });
  } catch {}
}
connectEvents();

// Working Memory + Long-Term Archival Memory + Export/Import + Threads
const memDialog = el("memory-dialog");
const memText = el("memory-content");
const memStatus = el("memory-status");
const ltmList = el("ltm-list");
const threadList = el("memory-threads");

function renderLongTermMemories(memories) {
  if (!ltmList) return;
  ltmList.replaceChildren();
  for (const m of memories || []) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const info = document.createElement("span");
    info.textContent = `[${m.category} · ★${m.importance}] ${m.content}（命中 ${m.access_count || 1} 次）`;
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "忘记";
    del.onclick = async () => {
      const { role } = getContext();
      await fetch(`/long-term-memory/${encodeURIComponent(m.id)}?role=${encodeURIComponent(role || "")}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
      });
      await loadLongTermMemories(el("ltm-query")?.value.trim());
    };
    row.append(info, del);
    ltmList.append(row);
  }
  if (!ltmList.children.length) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "暂无长期记忆条目（对话中告知偏好或执行 MAA 作战/扫描后会自动积累）。";
    ltmList.append(empty);
  }
}

async function loadLongTermMemories(query = "") {
  const { role } = getContext();
  const url = `/long-term-memory?role=${encodeURIComponent(role || "")}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
  const r = await fetch(url);
  if (r.ok) renderLongTermMemories((await r.json()).memories);
}

async function loadMemoryDialog() {
  const { role, threadId } = getContext();
  memStatus.textContent = "正在读取 Working Memory 与长期记忆…";
  threadList.replaceChildren();
  const [memRes, threadsRes] = await Promise.all([
    fetch(`/memory?role=${encodeURIComponent(role || "")}&thread=${encodeURIComponent(threadId || "main")}`),
    fetch(`/threads?role=${encodeURIComponent(role || "")}`),
  ]);
  const mem = await memRes.json();
  const thr = await threadsRes.json();
  memText.value = mem.content || "";
  memStatus.textContent = `档案范围：${mem.resourceId}`;
  await loadLongTermMemories(el("ltm-query")?.value.trim());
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
  memStatus.textContent = r.ok ? "已保存到 LibSQL Working Memory。" : "保存失败。";
});

el("ltm-search-btn")?.addEventListener("click", () => loadLongTermMemories(el("ltm-query")?.value.trim()));
el("ltm-query")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    loadLongTermMemories(el("ltm-query").value.trim());
  }
});

el("ltm-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const { role } = getContext();
  const content = el("ltm-text").value.trim();
  if (!content) return;
  const r = await fetch("/long-term-memory", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      role,
      category: el("ltm-category").value,
      importance: Number(el("ltm-importance").value),
      content,
    }),
  });
  if (r.ok) {
    el("ltm-text").value = "";
    await loadLongTermMemories(el("ltm-query")?.value.trim());
  }
});

el("memory-export")?.addEventListener("click", async () => {
  const { role } = getContext();
  const r = await fetch(`/long-term-memory/export?role=${encodeURIComponent(role || "")}`);
  if (!r.ok) return;
  const blob = new Blob([JSON.stringify(await r.json(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `closure-memory-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

el("memory-import-btn")?.addEventListener("click", () => el("memory-import-file")?.click());
el("memory-import-file")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  try {
    const bundle = JSON.parse(await file.text());
    const r = await fetch("/long-term-memory/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bundle, role: getContext().role }),
    });
    const res = await r.json();
    memStatus.textContent = r.ok ? `成功导入 ${res.imported} 条长期记忆与备忘录。` : res.error || "导入失败。";
    await loadMemoryDialog();
  } catch (err) {
    memStatus.textContent = "导入失败：" + err.message;
  }
});

// Setup & Portability Health Check Dialog
const setupDialog = el("setup-dialog");
const setupSummary = el("setup-summary");
const setupList = el("setup-list");

function syncSetupBadge(s) {
  const setupBtn = el("setup-open");
  if (!setupBtn || !s) return;
  let badge = setupBtn.querySelector(".setup-pill");
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "setup-pill";
    setupBtn.append(badge);
  }
  const ready = Boolean(s.node?.ok && s.knowledge?.ok && s.maa?.found && s.game?.ok);
  badge.className = `setup-pill ${ready ? "ok" : "warn"}`;
  badge.textContent = ready ? "就绪" : "待配置";
}

function renderSetupStatus(s) {
  if (!setupSummary || !setupList || !s) return;
  syncSetupBadge(s);
  setupSummary.textContent = `数据目录：${s.dataDir}${s.portableMode ? "（便携目录模式）" : ""}`;
  setupList.replaceChildren();
  const rows = [
    ["Node.js 运行时", s.node?.ok, `${s.node?.version || ""} ${s.node?.ok ? "满足 >= 22.13" : "请升级至 Node 22.13+"}`, null],
    ["本地知识库 (MiniSearch)", s.knowledge?.ok, `${s.knowledge?.docCount || 0} 篇文档（${s.knowledge?.bundled ? "仓库内置开箱即用" : s.knowledge?.root}）`, null],
    ["公招词条库 (GameData)", s.recruitPool?.ok, `${s.recruitPool?.count || 0} 名可招募干员`, null],
    ["大模型接口 (BYOK)", Boolean(s.model?.configured), s.model?.configured ? `${s.model.model}${s.model.source === "env" ? " (.env)" : " (DPAPI)"}` : "未配置（可继续使用纯本地指令模式）", ["配置模型", () => el("setup-model-btn")?.click()]],
    ["Python + RapidOCR 引擎", Boolean(s.python?.available), s.python?.available ? `cv2:${s.python.cv2 ? "✓" : "✗"} rapidocr:${s.python.rapidocr ? "✓" : "✗"}` : "未检测到 Python 3（仅影响内嵌 MaaCore / OCR）", null],
    ["MAA 客户端与 MaaCore", Boolean(s.maa?.found), s.maa?.found ? `${s.maa.entry} (${s.maa.gui?.clientType || "未读到区服"} · ${s.maa.gui?.connectConfig || "未知连接"})` : "未配置（点下方一键扫描或侧栏手动指定）", ["指定 MAA", () => { setupDialog?.close(); el("configure-maa")?.click(); }]],
    ["明日方舟客户端", Boolean(s.game?.ok), [s.game?.official ? "官服✓" : "", s.game?.mumuArknights || s.game?.mumuPlayer ? "MuMu✓" : ""].filter(Boolean).join(" ") || "未检测到桌面快捷方式", ["选择游戏", () => { setupDialog?.close(); el("configure")?.click(); }]],
  ];
  for (const [label, ok, detail, fixAction] of rows) {
    const row = document.createElement("div");
    row.className = "entry-line";
    const nameEl = document.createElement("span");
    nameEl.textContent = label;
    const rightEl = document.createElement("span");
    rightEl.className = "entry-actions";
    const statusEl = document.createElement("span");
    statusEl.className = ok ? "setup-ok" : "setup-warn";
    statusEl.textContent = `${ok ? "✅" : "⚠️"} ${detail}`;
    rightEl.append(statusEl);
    if (!ok && fixAction) {
      const fixBtn = document.createElement("button");
      fixBtn.type = "button";
      fixBtn.textContent = fixAction[0];
      fixBtn.onclick = fixAction[1];
      rightEl.append(fixBtn);
    }
    row.append(nameEl, rightEl);
    setupList.append(row);
  }
}

el("setup-open")?.addEventListener("click", async () => {
  if (!setupDialog.open) setupDialog.showModal();
  setupSummary.textContent = "正在体检本机环境与迁移状态…";
  const r = await fetch("/setup");
  if (r.ok) renderSetupStatus(await r.json());
});

el("setup-scan")?.addEventListener("click", async () => {
  setupSummary.textContent = "正在扫描常用桌面、安装目录及 MuMu 路径…";
  const r = await fetch("/setup/discover", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (r.ok) {
    const payload = await r.json();
    renderSetupStatus(payload.status);
  }
});

el("setup-model-btn")?.addEventListener("click", () => {
  setupDialog?.close();
  el("model-settings")?.click();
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
      renderSchedules((await r.json()).schedules);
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
      renderSchedules((await r.json()).schedules);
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
  renderSchedules((await r.json()).schedules);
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

// Copilot Download Helper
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
    showToast(`已保存作业 #${id} JSON`);
  } catch (e) {
    button.textContent = `${orig}（失败：${e.message}）`;
    button.disabled = false;
  }
}

export async function closureCopyText(text, button) {
  const raw = String(text || "").trim();
  if (!raw) return;
  try {
    await navigator.clipboard.writeText(raw);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = raw;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  if (button) {
    const prev = button.textContent;
    button.dataset.copied = "true";
    button.textContent = "已复制 ✓";
    setTimeout(() => {
      button.textContent = prev;
      delete button.dataset.copied;
    }, 1500);
  }
  showToast("已复制到剪贴板");
}

window.closureDecorateMarkdown = (root) => {
  if (!root) return;
  for (const pre of root.querySelectorAll("pre")) {
    if (pre.parentElement?.classList.contains("md-pre-wrap")) continue;
    const wrap = document.createElement("div");
    wrap.className = "md-pre-wrap";
    pre.parentNode.insertBefore(wrap, pre);
    wrap.append(pre);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-copy-btn";
    btn.textContent = "复制代码";
    btn.onclick = () => closureCopyText(pre.textContent || "", btn);
    wrap.append(btn);
  }
};

window.closureDecorateMessage = (block, msg) => {
  if (!block || msg?.user) return;
  const text = String(msg?.text || "").trim();
  if (text && !block.querySelector(".msg-copy")) {
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "msg-copy";
    copyBtn.textContent = "复制";
    copyBtn.title = "复制整条回复";
    copyBtn.onclick = () => closureCopyText(text, copyBtn);
    block.append(copyBtn);
  }
  // Enhance existing copilot download bar with grouped horizontal rows
  const copilotBtn = [...block.querySelectorAll("button.message-action")].find((b) =>
    /^下载作业 #(\d+) JSON$/.test(b.textContent || ""),
  );
  if (copilotBtn && copilotBtn.parentElement && !copilotBtn.parentElement.dataset.enhanced) {
    const oldBar = copilotBtn.parentElement;
    const list = document.createElement("div");
    list.className = "copilot-list";
    list.dataset.enhanced = "true";
    for (const dlBtn of [...oldBar.querySelectorAll("button.message-action")]) {
      const m = /^下载作业 #(\d+) JSON$/.exec(dlBtn.textContent || "");
      if (!m) continue;
      const cid = m[1];
      const row = document.createElement("div");
      row.className = "copilot-row";
      const tag = document.createElement("span");
      tag.className = "copilot-tag";
      tag.textContent = `#${cid}`;
      const cp = document.createElement("button");
      cp.type = "button";
      cp.className = "message-action";
      cp.textContent = "复制神秘代码";
      cp.onclick = () => closureCopyText(`maa://copilot/${cid}`, cp);
      dlBtn.textContent = "下载 JSON";
      const run = document.createElement("button");
      run.type = "button";
      run.className = "message-action";
      run.textContent = "准备执行";
      run.onclick = () => window.closureApp?.send?.(`准备执行作业 #${cid}`);
      row.append(tag, cp, dlBtn, run);
      list.append(row);
    }
    if (list.children.length) oldBar.replaceWith(list);
  }
};

window.closureDecorateWakeBanner = (banner) => {
  if (!banner || banner.querySelector("[data-open-pip]")) return;
  const pipBtn = document.createElement("button");
  pipBtn.type = "button";
  pipBtn.dataset.openPip = "1";
  pipBtn.textContent = "📺 打开小窗";
  pipBtn.onclick = () => {
    if (pip && pip.hidden) el("monitor-toggle")?.click();
  };
  banner.append(pipBtn);
};

window.closureCopyText = closureCopyText;
window.closureCopilotDownload = handleCopilotDownload;
syncPipBodyClass();
refreshSanityPill();
fetch("/setup")
  .then((r) => (r.ok ? r.json() : null))
  .then((s) => {
    if (s) syncSetupBadge(s);
  })
  .catch(() => {});
