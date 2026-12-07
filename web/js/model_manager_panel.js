/**
 * MKTheme · 模型管理器面板（视觉重做版）
 * ---------------------------------------------------------------------------
 * 由 Run 栏 MK 菜单唤起：window.MKThemeModelManager.open()
 * 本文件独立于 mk_runbar_button.js：ComfyUI 会把 web/ 下所有 .js 当扩展加载，
 * 所以这里不 import 别的扩展文件，只挂一个全局入口，避免被执行两遍。
 *
 * 布局：顶栏（品牌 / 搜索 / 刷新 / 关闭） + 左目录树 + 右模型网格 + 底栏
 *       点卡片 → 右侧抽屉（规格 / 信息 / 触发词 / 备注，底部固定 C 站操作栏）
 *
 * 图片：网格封面与详情大图都是 2:3 画框 + object-fit: contain，
 *       横图竖图都完整显示，不足的地方露黑底（letterbox），不裁切。
 *
 * 数据：GET /mk-theme-2/model-manager/models 一次拿全量，前端做树/过滤/排序
 * ---------------------------------------------------------------------------
 */

const APP_MODULE = window.comfyAPI?.app ?? (await import("/scripts/app.js"));
const API_MODULE = window.comfyAPI?.api ?? (await import("/scripts/api.js"));
const { app } = APP_MODULE;
const { api } = API_MODULE;

const MODELS_ENDPOINT = "/mk-theme-2/model-manager/models";
const STYLE_ID = "mk-mm-style";
const ROOT_ID = "mk-mm-root";
const WIDTH_KEY = "MKTheme.ModelManager.Width";
const COLLAPSE_KEY = "MKTheme.ModelManager.Collapsed";
const DEFAULT_WIDTH = 1220;
const MIN_WIDTH = 900;
const CATEGORY_LABELS = { main: "主模型", lora: "LoRA", other: "其它" };
const CATEGORY_ORDER = ["main", "lora", "other"];
const SORTS = [
  { id: "name", label: "名称" },
  { id: "size", label: "大小" },
  { id: "time", label: "时间" },
];

const state = {
  mounted: false,
  root: null,
  panel: null,
  drawer: null,
  models: [],
  dataDir: "",
  scannedAt: 0,
  loading: false,
  error: "",
  filter: "all",
  pathSel: [],
  search: "",
  sort: "name",
  missingOnly: false,
  collapsed: readCollapsed(),
  activeId: null,
  infoCache: new Map(),
  busy: new Map(),
  width: readWidth(),
};

// ── 工具 ───────────────────────────────────────────────────────────────────

function readWidth() {
  const value = Number(localStorage.getItem(WIDTH_KEY));
  if (!Number.isFinite(value) || value < MIN_WIDTH) return DEFAULT_WIDTH;
  return Math.min(value, Math.max(MIN_WIDTH, window.innerWidth - 48));
}

function readCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSE_KEY));
    return new Set(Array.isArray(raw) ? raw.filter((item) => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed() {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...state.collapsed]));
  } catch {
    // 隐私模式写不进去也不影响使用
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = value >= 100 || index === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

function formatTime(seconds) {
  if (!seconds) return "—";
  const date = new Date(seconds * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatClock(seconds) {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function apiUrl(route) {
  return typeof api.apiURL === "function" ? api.apiURL(route) : route;
}

function thumbUrl(model) {
  // 只存一份图，网格和详情都用它（?w= 已废弃，不再生成第二份缩略图）
  return fullUrl(model);
}

function fullUrl(model) {
  if (!model.preview_url) return "";
  // 版本号 = 文件 mtime（上传/下载后前端还会再 bump 一次），用于打掉浏览器缓存
  const version = model.preview_version || 0;
  const suffix = version ? `${model.preview_url.includes("?") ? "&" : "?"}v=${version}` : "";
  return apiUrl(`${model.preview_url}${suffix}`);
}

function directoryParts(model) {
  const root = (model.root_name || "").trim();
  const parts = (model.directory || "").split("/").map((part) => part.trim()).filter(Boolean);
  return root ? [root, ...parts] : parts;
}

function hasPrefix(parts, prefix) {
  if (parts.length < prefix.length) return false;
  return prefix.every((part, index) => parts[index] === part);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const ICON = {
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
  open: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M20 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="9.5" r="1.5"/><path d="M4.5 17l4.6-4.8 3.3 3.4 2.9-3.2L19.5 17"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.6 6.6"/><path d="M20 4v7h-7"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 11 5 5 5-5"/><path d="M5 21h14"/></svg>',
};

// ── 样式 ───────────────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.mk-mm-backdrop {
  --bg: #0a0b0d;
  --panel: #101216;
  --panel-2: #14171c;
  --surface: #171b21;
  --line: rgba(255, 255, 255, 0.07);
  --line-2: rgba(255, 255, 255, 0.12);
  --text: #e9ecf1;
  --text-2: #a6adb8;
  --text-3: #727a86;
  --accent: #7aa2ff;
  --ease: cubic-bezier(0.22, 0.68, 0.32, 1);

  position: fixed;
  inset: 0;
  z-index: 10070;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4vh 2vw;
  background: rgba(6, 8, 11, 0.62);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
.mk-mm-backdrop.is-open { opacity: 1; pointer-events: auto; }

.mk-mm-panel {
  position: relative;
  height: min(800px, 88vh);
  max-width: calc(100vw - 40px);
  display: grid;
  grid-template-rows: 64px minmax(0, 1fr) 52px;
  overflow: hidden;
  border: 1px solid var(--line-2);
  border-radius: 18px;
  background: var(--panel);
  box-shadow: 0 40px 120px rgba(0, 0, 0, 0.62);
  color: var(--text);
  font: 400 13px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  transform: translateY(10px) scale(0.994);
  transition: transform 0.18s var(--ease);
}
.mk-mm-backdrop.is-open .mk-mm-panel { transform: none; }
.mk-mm-panel.is-resizing { transition: none; user-select: none; }

.mk-mm-panel *::-webkit-scrollbar { width: 10px; height: 10px; }
.mk-mm-panel *::-webkit-scrollbar-track { background: transparent; }
.mk-mm-panel *::-webkit-scrollbar-thumb {
  border: 3px solid transparent;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14) padding-box;
}
.mk-mm-panel *::-webkit-scrollbar-thumb:hover { background: rgba(255, 255, 255, 0.24) padding-box; }

/* ── 顶栏 ── */
.mk-mm-head {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 16px 0 18px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.028), transparent);
}
.mk-mm-brand { display: flex; align-items: center; gap: 11px; }
.mk-mm-mark {
  width: 30px; height: 30px;
  border-radius: 9px;
  display: grid; place-items: center;
  background: linear-gradient(150deg, #93b4ff, #5d86e8 55%, #2f4a9c);
  box-shadow: 0 6px 16px rgba(88, 130, 232, 0.32), 0 0 0 1px rgba(255, 255, 255, 0.14) inset;
  color: #0a1024;
  font: 800 12px/1 ui-sans-serif, sans-serif;
  letter-spacing: 0.04em;
}
.mk-mm-titles h1 { margin: 0; font-size: 14.5px; font-weight: 650; letter-spacing: 0.01em; }
.mk-mm-titles p { margin: 2px 0 0; font-size: 11.5px; color: var(--text-3); font-variant-numeric: tabular-nums; }

.mk-mm-tools { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.mk-mm-search {
  display: flex; align-items: center; gap: 8px;
  width: 300px; max-width: 34vw; height: 34px;
  padding: 0 10px;
  border: 1px solid var(--line-2);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-3);
  transition: border-color 0.16s var(--ease), background-color 0.16s var(--ease), box-shadow 0.16s var(--ease);
}
.mk-mm-search:focus-within {
  border-color: rgba(122, 162, 255, 0.55);
  background: rgba(122, 162, 255, 0.06);
  box-shadow: 0 0 0 3px rgba(122, 162, 255, 0.1);
}
.mk-mm-search svg { width: 14px; height: 14px; flex: none; }
.mk-mm-search input {
  flex: 1; min-width: 0;
  border: 0; outline: 0; background: transparent;
  color: var(--text); font: inherit; font-size: 12.5px;
}
.mk-mm-search input::placeholder { color: var(--text-3); }

.mk-mm-icon-btn {
  width: 34px; height: 34px; flex: none;
  display: grid; place-items: center;
  border: 1px solid var(--line-2);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.16s var(--ease);
}
.mk-mm-icon-btn:hover { color: var(--text); background: rgba(255, 255, 255, 0.08); }
.mk-mm-icon-btn svg { width: 15px; height: 15px; }

/* ── 主体 ── */
.mk-mm-body {
  position: relative;
  min-height: 0;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr);
}

.mk-mm-side {
  min-height: 0;
  overflow: auto;
  padding: 12px 10px 16px;
  border-right: 1px solid var(--line);
  background: rgba(0, 0, 0, 0.18);
}
.mk-mm-side-label {
  padding: 4px 10px 8px;
  color: var(--text-3);
  font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
}
.mk-mm-row {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  width: 100%; height: 31px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: none;
  color: var(--text-2);
  font: inherit; font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background-color 0.14s var(--ease), color 0.14s var(--ease);
}
.mk-mm-row:hover { background: rgba(255, 255, 255, 0.045); color: var(--text); }
.mk-mm-row.is-active {
  background: linear-gradient(90deg, rgba(122, 162, 255, 0.18), rgba(122, 162, 255, 0.06));
  border-color: rgba(122, 162, 255, 0.28);
  color: #e2ebff;
  font-weight: 600;
}
.mk-mm-chev { width: 14px; height: 14px; display: grid; place-items: center; color: #8b939f; }
.mk-mm-row.has-kids .mk-mm-chev::before {
  content: "";
  width: 5px; height: 5px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  margin-left: 3px;
  transition: transform 0.16s var(--ease);
}
.mk-mm-row.has-kids.is-open .mk-mm-chev::before { transform: rotate(45deg); margin: 0 0 2px 0; }
.mk-mm-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mk-mm-n { color: var(--text-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.mk-mm-row.is-active .mk-mm-n { color: rgba(226, 235, 255, 0.7); }

.mk-mm-group { margin-top: 6px; }
.mk-mm-children { margin-left: 15px; padding-left: 8px; border-left: 1px solid var(--line); }
.mk-mm-children.is-collapsed { display: none; }

.mk-mm-main {
  min-width: 0; min-height: 0;
  display: grid;
  grid-template-rows: 48px minmax(0, 1fr);
}
.mk-mm-toolbar {
  display: flex; align-items: center; gap: 10px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line);
}
.mk-mm-crumbs { font-size: 12.5px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mk-mm-crumbs span { color: var(--text-3); font-weight: 400; margin: 0 6px; }
.mk-mm-count {
  padding: 2px 7px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-2);
  font-size: 11px; font-variant-numeric: tabular-nums;
}
.mk-mm-toolbar-right { margin-left: auto; display: flex; align-items: center; gap: 10px; }
.mk-mm-seg {
  display: flex;
  padding: 2px;
  border: 1px solid var(--line-2);
  border-radius: 9px;
  background: rgba(0, 0, 0, 0.25);
}
.mk-mm-seg button {
  height: 26px; padding: 0 11px;
  border: 0; border-radius: 7px;
  background: none;
  color: var(--text-3);
  font: inherit; font-size: 11.5px; font-weight: 500;
  cursor: pointer;
  transition: all 0.14s var(--ease);
}
.mk-mm-seg button:hover { color: var(--text); }
.mk-mm-seg button.is-on { background: rgba(255, 255, 255, 0.10); color: var(--text); box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); }

.mk-mm-grid {
  min-height: 0; overflow: auto;
  padding: 16px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(172px, 1fr));
  grid-auto-rows: max-content;
  gap: 16px;
  align-content: start;
}

/* 卡片：2:3 画框，图片 contain（横竖都不裁） */
.mk-mm-card {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  color: inherit;
  transition: border-color 0.18s var(--ease), box-shadow 0.18s var(--ease);
}
.mk-mm-card:hover {
  border-color: rgba(122, 162, 255, 0.55);
  box-shadow: 0 0 0 1px rgba(122, 162, 255, 0.35), 0 0 18px rgba(122, 162, 255, 0.18);
}
.mk-mm-card.is-active {
  border-color: rgba(122, 162, 255, 0.75);
  box-shadow: 0 0 0 1px rgba(122, 162, 255, 0.45), 0 14px 30px rgba(0, 0, 0, 0.42);
}

.mk-mm-cover {
  position: relative;
  aspect-ratio: 1 / 1;
  background: #07090b;
  overflow: hidden;
}
.mk-mm-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  display: block;
}
.mk-mm-cover.is-empty {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 6px;
  background: linear-gradient(180deg, #171a1f, #101317);
  color: rgba(255, 255, 255, 0.22);
}
.mk-mm-cover.is-empty svg { width: 22px; height: 22px; }
.mk-mm-cover.is-empty span { font-size: 10px; letter-spacing: 0.06em; }

.mk-mm-badge {
  position: absolute;
  top: 8px; left: 8px;
  z-index: 2;
  height: 19px; padding: 0 6px;
  display: inline-flex; align-items: center;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(8, 10, 14, 0.62);
  backdrop-filter: blur(6px);
  color: #939ba6;
  font-size: 9.5px; font-weight: 600; letter-spacing: 0.02em;
}

.mk-mm-card-body { padding: 9px 10px 11px; }
/* 名称来自 C 站/备注，普遍较长：允许两行，卡片高度保持一致 */
.mk-mm-card-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.35;
  min-height: 2.7em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}
.mk-mm-card-meta {
  margin-top: 3px;
  color: var(--text-3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.mk-mm-dot { margin: 0 5px; opacity: 0.5; }

/* ── 底栏 ── */
.mk-mm-foot {
  display: flex; align-items: center; gap: 12px;
  padding: 0 16px;
  border-top: 1px solid var(--line);
  background: rgba(0, 0, 0, 0.16);
  color: var(--text-3);
  font-size: 11.5px;
}
.mk-mm-foot-right { margin-left: auto; display: flex; align-items: center; gap: 10px; }
.mk-mm-chip {
  height: 28px; padding: 0 11px;
  border: 1px solid var(--line-2);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text-2);
  font: inherit; font-size: 11.5px;
  cursor: pointer;
  transition: all 0.14s var(--ease);
}
.mk-mm-chip:hover { color: var(--text); background: rgba(255, 255, 255, 0.08); }
.mk-mm-chip.is-on { color: #ffe0b0; border-color: rgba(255, 201, 120, 0.36); background: rgba(255, 201, 120, 0.12); }

.mk-mm-btn {
  height: 30px; padding: 0 13px;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  border: 1px solid var(--line-2);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text);
  font: 600 12px/1 inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.14s var(--ease);
}
.mk-mm-btn:hover { background: rgba(255, 255, 255, 0.10); border-color: rgba(255, 255, 255, 0.2); }
.mk-mm-btn.primary {
  background: linear-gradient(180deg, #87aaff, #6d94f2);
  border-color: #7ea3f7;
  color: #0a1024;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.35) inset, 0 6px 16px rgba(93, 134, 232, 0.26);
}
.mk-mm-btn.primary:hover { filter: brightness(1.06); }
.mk-mm-btn svg { width: 14px; height: 14px; }

.mk-mm-empty {
  grid-column: 1 / -1;
  margin-top: 28px;
  color: var(--text-3);
  font-size: 12px;
  text-align: center;
}

/* ── 抽屉 ── */
.mk-mm-scrim {
  position: absolute;
  top: 0; right: 0; bottom: 0; left: 236px;
  z-index: 3;
  background: rgba(6, 8, 11, 0.52);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.2s var(--ease);
}
.mk-mm-panel.is-detail .mk-mm-scrim { opacity: 1; pointer-events: auto; }

.mk-mm-drawer {
  position: absolute;
  top: 0; right: 0; bottom: 0;
  width: 448px;
  max-width: 94%;
  display: grid;
  grid-template-rows: 62px minmax(0, 1fr) 64px;
  background: var(--panel-2);
  border-left: 1px solid var(--line-2);
  box-shadow: -26px 0 60px rgba(0, 0, 0, 0.45);
  transform: translateX(102%);
  transition: transform 0.22s var(--ease);
  z-index: 4;
}
.mk-mm-panel.is-detail .mk-mm-drawer { transform: none; }

.mk-mm-dhead {
  display: flex; align-items: center; gap: 10px;
  padding: 0 14px 0 18px;
  border-bottom: 1px solid var(--line);
}
.mk-mm-dhead > div { flex: 1; min-width: 0; }
.mk-mm-dhead h2 {
  margin: 0; font-size: 14px; font-weight: 650;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.mk-mm-dhead p { margin: 3px 0 0; font-size: 11px; color: var(--text-3); font-variant-numeric: tabular-nums; }

.mk-mm-dbody { min-height: 0; overflow: auto; padding: 16px 18px 22px; }

/* 详情大图：1:1 满宽，图片 contain 不裁切 */
.mk-mm-hero {
  position: relative;
  width: 100%;
  aspect-ratio: 1 / 1;
  margin: 0 auto;
  border-radius: 12px;
  border: 1px solid var(--line-2);
  background: #07090b;
  overflow: hidden;
}
.mk-mm-hero img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
  display: block;
}
/* 没有预览图时不必留满宽空框 */
.mk-mm-hero.is-empty {
  width: 180px;
  aspect-ratio: 1 / 1;
  display: grid;
  place-items: center;
  align-content: center;
  gap: 8px;
  background: linear-gradient(180deg, #171a1f, #101317);
  color: rgba(255, 255, 255, 0.22);
}
.mk-mm-hero.is-empty svg { width: 26px; height: 26px; }
.mk-mm-hero.is-empty span { font-size: 10.5px; letter-spacing: 0.06em; }

.mk-mm-ghost {
  position: absolute; top: 9px; right: 9px;
  height: 27px; padding: 0 9px;
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 7px;
  background: rgba(8, 10, 14, 0.55);
  backdrop-filter: blur(8px);
  color: #eef1f6;
  font: 600 11px/1 inherit;
  cursor: pointer;
  overflow: hidden;
  transition: all 0.15s var(--ease);
}
.mk-mm-ghost:hover { background: rgba(8, 10, 14, 0.78); border-color: rgba(255, 255, 255, 0.34); }
.mk-mm-ghost svg { width: 13px; height: 13px; }
.mk-mm-ghost .mk-mm-file { position: absolute; inset: 0; opacity: 0; cursor: pointer; }

.mk-mm-block { margin-top: 20px; }
.mk-mm-linkbtn {
  height: 22px; padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-3);
  font: inherit; font-size: 11px;
  cursor: pointer;
  transition: all 0.14s var(--ease);
}
.mk-mm-linkbtn:hover { color: var(--text); background: rgba(255, 255, 255, 0.07); border-color: var(--line-2); }
.mk-mm-block > h3 {
  margin: 0 0 9px;
  color: var(--text-3);
  font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
}

.mk-mm-specs {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  border: 1px solid var(--line);
  border-radius: 10px;
  overflow: hidden;
  background: var(--line);
}
.mk-mm-specs > div { padding: 9px 11px; background: var(--panel); }
.mk-mm-specs .wide { grid-column: 1 / -1; }
.mk-mm-specs dt { color: var(--text-3); font-size: 10.5px; }
.mk-mm-specs dd {
  margin: 3px 0 0;
  font-size: 12px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.mk-mm-specs dd.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: #cfd6e0; }

.mk-mm-fields { display: grid; gap: 2px; }
.mk-mm-field {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  padding: 7px 8px 7px 10px;
  border-radius: 8px;
  transition: background-color 0.14s var(--ease);
}
.mk-mm-field:hover { background: rgba(255, 255, 255, 0.035); }
.mk-mm-k { color: var(--text-3); font-size: 11.5px; }
.mk-mm-v { display: flex; align-items: center; gap: 4px; min-width: 0; }
.mk-mm-v[hidden] { display: none; }
.mk-mm-val {
  min-width: 0; flex: 1;
  font-size: 12.5px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.mk-mm-val.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11.5px; color: #d3d9e3; }
.mk-mm-val.is-empty { color: var(--text-3); }

.mk-mm-mini {
  width: 24px; height: 24px; flex: none;
  display: grid; place-items: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: none;
  color: var(--text-3);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s var(--ease), background-color 0.14s var(--ease), color 0.14s var(--ease);
}
.mk-mm-field:hover .mk-mm-mini,
.mk-mm-mini.is-pinned { opacity: 1; }
.mk-mm-mini:hover { background: rgba(255, 255, 255, 0.09); color: var(--text); }
.mk-mm-mini.is-copied { opacity: 1; color: #8fe28f; }
.mk-mm-mini svg { width: 13px; height: 13px; }

.mk-mm-weight {
  display: inline-block;
  max-width: 100%;
  padding: 3px 8px;
  border-radius: 6px;
  border: 1px solid rgba(122, 162, 255, 0.26);
  background: rgba(122, 162, 255, 0.12);
  color: #cfdcff;
  font-size: 11.5px; font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}

.mk-mm-chips { display: flex; flex-wrap: wrap; gap: 6px; min-height: 26px; cursor: text; }
.mk-mm-wedit { display: grid; gap: 6px; width: 100%; }
.mk-mm-wedit-list { display: grid; gap: 6px; }
.mk-mm-wrow { display: flex; align-items: flex-start; gap: 6px; }
.mk-mm-winput {
  flex: 1; min-width: 0;
  min-height: 30px;
  padding: 6px 9px;
  border: 1px solid var(--line-2);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text);
  font: 12px/1.55 inherit;
  resize: none;
  overflow: auto;
  outline: none;
  transition: border-color 0.15s var(--ease), box-shadow 0.15s var(--ease);
}
.mk-mm-winput:focus {
  border-color: rgba(122, 162, 255, 0.55);
  box-shadow: 0 0 0 3px rgba(122, 162, 255, 0.1);
}
.mk-mm-wdel { width: 26px; height: 30px; opacity: 0.55; }
.mk-mm-wdel:hover { opacity: 1; color: #ff9c9c; background: rgba(255, 106, 106, 0.12); }
.mk-mm-wfoot { display: flex; align-items: center; gap: 10px; margin-top: 2px; }
.mk-mm-whint { margin-left: auto; color: var(--text-3); font-size: 10.5px; }
.mk-mm-tag {
  padding: 4px 8px;
  border: 1px solid var(--line-2);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  color: #ccd3dd;
  font-size: 11px;
  cursor: pointer;
  transition: all 0.14s var(--ease);
}
.mk-mm-tag:hover { border-color: rgba(122, 162, 255, 0.4); color: #e6edff; }
.mk-mm-chips .is-empty { font-size: 12px; color: var(--text-3); }

.mk-mm-note {
  min-height: 74px;
  padding: 11px 12px;
  border: 1px dashed var(--line-2);
  border-radius: 10px;
  background: rgba(0, 0, 0, 0.16);
  color: var(--text-2);
  font-size: 12px; line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  cursor: text;
  outline: none;
  transition: border-color 0.14s var(--ease);
}
.mk-mm-note:hover { border-color: rgba(122, 162, 255, 0.35); }
.mk-mm-note:focus { border-color: rgba(122, 162, 255, 0.55); border-style: solid; }
.mk-mm-note.is-empty { color: var(--text-3); }
.mk-mm-note[hidden] { display: none; }
.mk-mm-note-area {
  display: block;
  width: 100%;
  height: auto;
  min-height: 88px;
  max-height: 280px;
  font: inherit;
  font-size: 12px;
  line-height: 1.6;
  resize: vertical;
  overflow: auto;
}
.mk-mm-note-area:focus {
  border-color: rgba(122, 162, 255, 0.55);
  border-style: solid;
  box-shadow: 0 0 0 3px rgba(122, 162, 255, 0.1);
}


.mk-mm-dfoot {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 0 14px;
  border-top: 1px solid var(--line);
  background: rgba(0, 0, 0, 0.2);
}
.mk-mm-input {
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--line-2);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.03);
  color: var(--text);
  font: inherit; font-size: 12px;
  outline: none;
  transition: all 0.15s var(--ease);
}
.mk-mm-input::placeholder { color: var(--text-3); }
.mk-mm-input:focus { border-color: rgba(122, 162, 255, 0.55); box-shadow: 0 0 0 3px rgba(122, 162, 255, 0.1); }

.mk-mm-toast {
  position: absolute;
  left: 50%; bottom: 20px;
  transform: translate(-50%, 8px);
  padding: 7px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(14, 17, 22, 0.94);
  color: var(--text);
  font-size: 11.5px;
  opacity: 0;
  pointer-events: none;
  transition: all 0.18s var(--ease);
  z-index: 9;
}
.mk-mm-toast.is-on { opacity: 1; transform: translate(-50%, 0); }
.mk-mm-toast.is-error { color: #ffb4b4; border-color: rgba(255, 120, 120, 0.36); }

.mk-mm-resize {
  position: absolute;
  top: 0; right: -3px;
  width: 9px; height: 100%;
  cursor: col-resize;
  z-index: 5;
}
.mk-mm-resize::after {
  content: "";
  position: absolute;
  top: 50%; right: 3px;
  width: 2px; height: 44px;
  margin-top: -22px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.16);
  opacity: 0;
  transition: opacity 0.15s var(--ease);
}
.mk-mm-resize:hover::after,
.mk-mm-panel.is-resizing .mk-mm-resize::after { opacity: 1; }
`;
  document.head.append(style);
}

// ── 树 ─────────────────────────────────────────────────────────────────────

function buildTree(models) {
  const root = { key: "root", label: "全部模型", category: "all", path: [], count: 0, children: new Map() };

  for (const model of models) {
    root.count += 1;
    const category = model.category || "other";
    const catKey = `cat:${category}`;
    if (!root.children.has(catKey)) {
      root.children.set(catKey, {
        key: catKey,
        label: CATEGORY_LABELS[category] || category,
        category,
        path: [],
        count: 0,
        children: new Map(),
      });
    }
    const catNode = root.children.get(catKey);
    catNode.count += 1;

    let node = catNode;
    const acc = [];
    for (const part of directoryParts(model)) {
      acc.push(part);
      if (!node.children.has(part)) {
        node.children.set(part, {
          key: `p:${category}:${acc.join("/")}`,
          label: part,
          category,
          path: [...acc],
          count: 0,
          children: new Map(),
        });
      }
      node = node.children.get(part);
      node.count += 1;
    }
  }

  return root;
}

function sortedChildren(node) {
  if (node.key === "root") {
    return CATEGORY_ORDER.filter((id) => node.children.has(`cat:${id}`)).map((id) => node.children.get(`cat:${id}`));
  }
  return [...node.children.values()].sort((a, b) => a.label.localeCompare(b.label));
}

function renderTree(container) {
  const tree = buildTree(state.models);
  const frag = document.createDocumentFragment();
  frag.append(el("div", "mk-mm-side-label", "库"));
  frag.append(renderRow(tree));

  const kids = sortedChildren(tree);
  if (kids.length) {
    const box = el("div", "mk-mm-children");
    renderChildren(box, kids);
    frag.append(box);
  }

  container.replaceChildren(frag);
}

function renderChildren(container, nodes) {
  for (const node of nodes) {
    const kids = sortedChildren(node);
    const row = renderRow(node, kids.length > 0);
    container.append(row);

    if (kids.length) {
      const collapsed = state.collapsed.has(node.key);
      row.classList.toggle("is-open", !collapsed);
      const box = el("div", `mk-mm-children${collapsed ? " is-collapsed" : ""}`);
      renderChildren(box, kids);
      container.append(box);
    }
  }
}

function renderRow(node, withCaret = false) {
  const row = el("button", "mk-mm-row");
  row.type = "button";
  row.dataset.key = node.key;
  row.title = node.path.length ? node.path.join(" / ") : node.label;
  row.classList.toggle("has-kids", withCaret);

  const active =
    node.key === "root"
      ? state.filter === "all" && state.pathSel.length === 0
      : state.filter === node.category && state.pathSel.join("/") === node.path.join("/");
  row.classList.toggle("is-active", active);

  row.append(el("span", "mk-mm-chev"), el("span", "mk-mm-name", node.label), el("span", "mk-mm-n", String(node.count)));

  row.addEventListener("click", (event) => {
    const caretHit = event.target.closest(".mk-mm-chev") && withCaret;
    if (caretHit) {
      if (state.collapsed.has(node.key)) state.collapsed.delete(node.key);
      else state.collapsed.add(node.key);
      saveCollapsed();
      renderTree(state.panel.querySelector(".mk-mm-side"));
      return;
    }
    state.filter = node.category;
    state.pathSel = [...node.path];
    closeDrawer();
    renderAll();
  });

  if (node.key === "root") row.style.marginBottom = "2px";
  return row;
}

// ── 过滤 / 排序 ────────────────────────────────────────────────────────────

function visibleModels() {
  let list = state.models;

  if (state.filter !== "all") list = list.filter((model) => model.category === state.filter);
  if (state.pathSel.length) list = list.filter((model) => hasPrefix(directoryParts(model), state.pathSel));
  if (state.missingOnly) list = list.filter((model) => !model.has_info || !model.has_preview);

  const query = state.search.trim().toLowerCase();
  if (query) list = list.filter((model) => model._search.includes(query));

  if (state.sort === "size") list = [...list].sort((a, b) => b.size - a.size);
  else if (state.sort === "time") list = [...list].sort((a, b) => b.modified - a.modified);
  else list = [...list].sort((a, b) => (a.display_name || a.name).localeCompare(b.display_name || b.name));

  return list;
}

function missingCount() {
  return state.models.filter((model) => !model.has_info || !model.has_preview).length;
}

// ── 卡片 ───────────────────────────────────────────────────────────────────

function renderCard(model) {
  const card = el("div", "mk-mm-card");
  card.dataset.id = model.id;
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.title = model.full_path || model.name;
  card.classList.toggle("is-active", state.activeId === model.id);

  const cover = el("div", "mk-mm-cover");
  if (model.has_preview) {
    const image = document.createElement("img");
    image.src = thumbUrl(model);
    image.alt = model.name;
    image.loading = "lazy";
    image.decoding = "async";
    cover.append(image);
    if (!model.has_info) cover.append(el("span", "mk-mm-badge", "无信息"));
  } else {
    cover.classList.add("is-empty");
    const icon = el("span");
    icon.innerHTML = ICON.image;
    cover.append(icon, el("span", "", "无预览"));
  }

  const body = el("div", "mk-mm-card-body");
  const title = model.display_name || model.name;
  const nameNode = el("div", "mk-mm-card-name", title);
  nameNode.title = title === model.name ? model.name : `${title}\n文件名：${model.name}`;
  body.append(nameNode);
  const meta = el("div", "mk-mm-card-meta");
  meta.append(document.createTextNode(formatBytes(model.size)));
  meta.append(el("span", "mk-mm-dot", "·"));
  meta.append(document.createTextNode(model.model_type_label || model.model_type));
  body.append(meta);

  card.append(cover, body);

  const open = () => openDrawer(model);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });

  return card;
}

// ── 渲染 ───────────────────────────────────────────────────────────────────

function renderList() {
  if (!state.listEl) return;
  const list = visibleModels();
  const frag = document.createDocumentFragment();

  if (state.loading) frag.append(el("div", "mk-mm-empty", "正在读取模型目录…"));
  else if (state.error) frag.append(el("div", "mk-mm-empty", state.error));
  else if (list.length === 0) frag.append(el("div", "mk-mm-empty", "当前条件下没有模型"));
  else for (const model of list) frag.append(renderCard(model));

  state.listEl.replaceChildren(frag);
  renderToolbar(list.length);
}

function renderToolbar(shown) {
  if (!state.crumbsEl) return;
  const parts = [state.filter === "all" ? "全部模型" : CATEGORY_LABELS[state.filter] || state.filter, ...state.pathSel];
  state.crumbsEl.replaceChildren();
  parts.forEach((part, index) => {
    if (index > 0) state.crumbsEl.append(el("span", "", "/"));
    state.crumbsEl.append(document.createTextNode(part));
  });
  state.countEl.textContent = String(shown);
}

function renderStatus() {
  if (!state.footStatus) return;
  const total = state.models.length;
  const shown = visibleModels().length;
  const missing = missingCount();
  const head = state.missingOnly ? `只看缺失 · ${shown} / ${total} 个` : `共 ${total} 个${shown !== total ? ` · 当前 ${shown} 个` : ""}`;
  state.footStatus.textContent = missing ? `${head} · 缺信息/缺图 ${missing} 个` : head;
  state.scannedEl.textContent = state.scannedAt ? `上次扫描 ${formatClock(state.scannedAt)}` : "";
}

function renderAll() {
  if (!state.panel) return;
  renderTree(state.panel.querySelector(".mk-mm-side"));
  const totalSize = state.models.reduce((sum, model) => sum + (model.size || 0), 0);
  state.subEl.textContent = state.models.length
    ? `${state.models.length} 个模型 · ${formatBytes(totalSize)} · ${state.models.filter((m) => m.has_info).length} 个有信息`
    : state.loading
      ? "正在读取…"
      : "没有找到模型";
  state.missingBtn.classList.toggle("is-on", state.missingOnly);
  renderList();
  renderStatus();
}

// ── 详情抽屉 ───────────────────────────────────────────────────────────────

function currentModel() {
  return state.models.find((model) => model.id === state.activeId) || null;
}

function currentMeta() {
  const model = currentModel();
  const cached = model ? state.infoCache.get(model.id) : null;
  return cached?.data || { url: "", name: "", trigger_words: [], base_model: "", weight: "", notes: "" };
}

function fieldMarkup(key, label, tip, withOpen = false) {
  return `
    <div class="mk-mm-field">
      <span class="mk-mm-k">${label}</span>
      <div class="mk-mm-v">
        <span class="mk-mm-val${key === "url" ? " mono" : ""}" data-field="${key}"></span>
        <button class="mk-mm-mini${withOpen ? " is-pinned" : ""}" type="button" data-copy="${key}" title="${tip}">${ICON.copy}</button>
        ${withOpen ? `<button class="mk-mm-mini is-pinned" type="button" data-open title="在浏览器打开">${ICON.open}</button>` : ""}
      </div>
      <input class="mk-mm-input mk-mm-editor" data-editor="${key}" hidden />
    </div>`;
}

function ensureDrawer() {
  if (state.drawer?.isConnected) return state.drawer;

  const drawer = el("aside", "mk-mm-drawer");
  drawer.innerHTML = `
    <header class="mk-mm-dhead">
      <div>
        <h2 class="mk-mm-title"></h2>
        <p class="mk-mm-sub"></p>
      </div>
      <button class="mk-mm-icon-btn mk-mm-dclose" type="button" title="关闭">${ICON.close}</button>
    </header>

    <div class="mk-mm-dbody">
      <div class="mk-mm-hero">
        <label class="mk-mm-ghost" title="替换预览图">
          ${ICON.image}
          <span>替换图片</span>
          <input class="mk-mm-file" type="file" accept="image/png,image/jpeg,image/webp" />
        </label>
      </div>

      <section class="mk-mm-block">
        <h3>规格</h3>
        <dl class="mk-mm-specs">
          <div class="wide"><dt>路径</dt><dd class="mono" data-spec="path"></dd></div>
          <div><dt>大小</dt><dd data-spec="size"></dd></div>
          <div><dt>类型</dt><dd data-spec="type"></dd></div>
          <div><dt>修改</dt><dd data-spec="time"></dd></div>
          <div><dt>分类</dt><dd data-spec="cat"></dd></div>
        </dl>
      </section>

      <section class="mk-mm-block">
        <h3>信息</h3>
        <div class="mk-mm-fields">
          ${fieldMarkup("url", "网页地址", "复制地址", true)}
          ${fieldMarkup("name", "名称", "复制名称")}
          ${fieldMarkup("base_model", "基础模型", "复制基础模型")}
          ${fieldMarkup("weight", "模型权重", "复制模型权重")}
        </div>
      </section>

      <section class="mk-mm-block">
        <h3>触发词</h3>
        <div class="mk-mm-chips"></div>
      </section>

      <section class="mk-mm-block">
        <h3>备注</h3>
        <div class="mk-mm-note is-empty" tabindex="0"></div>
      </section>
    </div>

    <footer class="mk-mm-dfoot">
      <input class="mk-mm-input mk-mm-civitai-input" type="text" spellcheck="false" placeholder="Civitai URL / ID（可选，hash 查不到时填）" />
      <button class="mk-mm-btn primary mk-mm-civitai" type="button">${ICON.download}下载</button>
    </footer>
  `;

  (state.panel.querySelector(".mk-mm-body") || state.panel).append(drawer);
  state.drawer = drawer;

  drawer.querySelector(".mk-mm-dclose").addEventListener("click", closeDrawer);
  drawer.querySelector(".mk-mm-civitai").addEventListener("click", () => downloadCivitai());
  drawer.querySelector(".mk-mm-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) uploadPreview(file);
  });

  for (const button of drawer.querySelectorAll(".mk-mm-mini[data-copy]")) {
    button.addEventListener("click", () => copyField(button.dataset.copy, button));
  }
  drawer.querySelector(".mk-mm-mini[data-open]")?.addEventListener("click", () => {
    const value = metaValue("url");
    if (!value) return;
    window.open(/^https?:\/\//i.test(value) ? value : `https://${value}`, "_blank", "noopener");
  });

  for (const field of drawer.querySelectorAll(".mk-mm-field")) {
    const view = field.querySelector(".mk-mm-v");
    const editor = field.querySelector(".mk-mm-editor");
    const key = editor.dataset.editor;

    view.addEventListener("dblclick", (event) => {
      if (event.target.closest("button")) return;
      event.preventDefault();
      beginEdit(key);
    });
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelEdit(key);
      } else if (event.key === "Enter") {
        event.preventDefault();
        commitField(key, editor.value);
      }
    });
    editor.addEventListener("blur", () => {
      if (!editor.hidden) commitField(key, editor.value);
    });
  }

  bindChipsEditing(drawer.querySelector(".mk-mm-chips"));
  bindNoteEditing(drawer.querySelector(".mk-mm-note"));

  return drawer;
}

// ── 抽屉填充 ───────────────────────────────────────────────────────────────

function setFieldValue(key, text) {
  const node = state.drawer?.querySelector(`[data-field="${key}"]`);
  if (!node) return;
  node.textContent = text || "未填写";
  node.classList.toggle("is-empty", !text);
}

function setWeight(value) {
  const node = state.drawer?.querySelector('[data-field="weight"]');
  if (!node) return;
  node.replaceChildren();
  node.classList.toggle("is-empty", !value);
  if (value) {
    const text = /strength|权重|强度/i.test(value) ? value : `Strength ${value}`;
    node.append(el("span", "mk-mm-weight", text));
  } else {
    node.textContent = "未填写";
  }
}

function fillChips(words) {
  const box = state.drawer?.querySelector(".mk-mm-chips");
  if (!box) return;
  box.replaceChildren();
  if (!words.length) {
    box.append(el("span", "is-empty", "没有触发词，双击填写"));
    return;
  }
  for (const word of words) {
    const tag = el("span", "mk-mm-tag", word);
    tag.title = "单击复制 · 双击编辑整块";
    box.append(tag);
  }
}

function fillNote(text) {
  const note = state.drawer?.querySelector(".mk-mm-note");
  if (!note) return;
  note.textContent = text || "双击写备注，保存后自动存到模型信息里";
  note.classList.toggle("is-empty", !text);
  note.dataset.raw = text || "";
}

function renderHero(model) {
  const hero = state.drawer?.querySelector(".mk-mm-hero");
  if (!hero) return;
  hero.querySelector("img")?.remove();
  hero.querySelector(".mk-mm-hero-empty")?.remove();
  hero.classList.toggle("is-empty", !model.has_preview);

  if (model.has_preview) {
    const image = document.createElement("img");
    image.src = fullUrl(model);
    image.alt = model.name;
    hero.prepend(image);
  } else {
    const empty = el("div", "mk-mm-hero-empty");
    empty.innerHTML = `${ICON.image}<span>无预览</span>`;
    hero.prepend(empty);
  }
}

function fillDrawer(model) {
  const drawer = state.drawer;
  const cached = state.infoCache.get(model.id);
  const meta = cached?.data || null;

  drawer.querySelector(".mk-mm-title").textContent = model.display_name || model.name;
  drawer.querySelector(".mk-mm-title").title = model.name;
  drawer.querySelector(".mk-mm-sub").textContent = `${model.model_type_label || model.model_type} · ${formatBytes(model.size)}`;

  drawer.querySelector('[data-spec="path"]').textContent = model.relative_path || model.full_path || model.file;
  drawer.querySelector('[data-spec="size"]').textContent = formatBytes(model.size);
  drawer.querySelector('[data-spec="type"]').textContent = model.model_type_label || model.model_type;
  drawer.querySelector('[data-spec="time"]').textContent = formatTime(model.modified);
  drawer.querySelector('[data-spec="cat"]').textContent = CATEGORY_LABELS[model.category] || model.category;

  setFieldValue("url", meta?.url || "");
  setFieldValue("name", meta?.name || "");
  setFieldValue("base_model", meta?.base_model || "");
  setWeight(meta?.weight || "");
  fillChips(meta?.trigger_words || []);
  fillNote(meta?.notes || "");

  renderHero(model);
  renderDrawerState();
}

function openDrawer(model) {
  state.activeId = model.id;
  ensureDrawer();
  state.panel.classList.add("is-detail");

  for (const card of state.listEl?.querySelectorAll(".mk-mm-card") || []) {
    card.classList.toggle("is-active", card.dataset.id === model.id);
  }

  fillDrawer(model);

  const cached = state.infoCache.get(model.id);
  if (model.has_info && !cached) loadInfo(model);
}

function closeDrawer() {
  state.activeId = null;
  state.panel?.classList.remove("is-detail");
  for (const card of state.listEl?.querySelectorAll(".mk-mm-card.is-active") || []) {
    card.classList.remove("is-active");
  }
}

// ── 字段编辑 ───────────────────────────────────────────────────────────────

function metaValue(key) {
  const meta = currentMeta();
  if (key === "trigger_words") return (meta.trigger_words || []).join(", ");
  return meta[key] || "";
}

function fieldParts(key) {
  const editor = state.drawer?.querySelector(`[data-editor="${key}"]`);
  if (!editor) return null;
  const field = editor.closest(".mk-mm-field");
  return { editor, view: field?.querySelector(".mk-mm-v") };
}

function beginEdit(key) {
  const model = currentModel();
  if (model && state.busy.get(model.id)) return;
  const parts = fieldParts(key);
  if (!parts) return;

  parts.editor.value = metaValue(key);
  parts.editor.hidden = false;
  if (parts.view) parts.view.hidden = true;
  parts.editor.focus();
  parts.editor.select();
}

function cancelEdit(key) {
  const parts = fieldParts(key);
  if (!parts) return;
  parts.editor.hidden = true;
  if (parts.view) parts.view.hidden = false;
}

async function commitField(key, raw) {
  const model = currentModel();
  const parts = fieldParts(key);
  if (!model || !parts) return;

  const value = String(raw || "").trim();
  const previous = String(currentMeta()[key] || "").trim();

  parts.editor.hidden = true;
  if (parts.view) parts.view.hidden = false;
  if (value === previous) return;

  if (key === "weight") setWeight(value);
  else setFieldValue(key, value);

  await persistMeta({ [key]: value });
}

function bindChipsEditing(box) {
  if (!box) return null;
  let session = null;
  let clickTimer = 0;

  // 整块双击（点在 chip 上也算）进入编辑
  box.addEventListener("dblclick", (event) => {
    event.preventDefault();
    window.clearTimeout(clickTimer);
    startEdit();
  });

  // chip 单击复制：延迟 220ms，双击时取消
  box.addEventListener("click", (event) => {
    const tag = event.target.closest(".mk-mm-tag");
    if (!tag) return;
    window.clearTimeout(clickTimer);
    const text = tag.textContent;
    clickTimer = window.setTimeout(() => {
      copyText(text).then((ok) => {
        if (ok) notify(`已复制：${text}`);
      });
    }, 220);
  });

  function startEdit() {
    if (session) return;
    const model = currentModel();
    if (model && state.busy.get(model.id)) return;

    const words = [...(currentMeta().trigger_words || [])];
    session = buildWordsEditor(box, words, {
      onCancel() {
        session = null;
        fillChips(currentMeta().trigger_words || []);
      },
      async onSave(next) {
        session = null;
        fillChips(next);
        await persistMeta({ trigger_words: next });
      },
    });
  }

  return { startEdit };
}

/**
 * 触发词编辑器：一条一个输入框。
 * 触发词本身常含逗号、分号甚至换行（例如 "…amateur, candid manner.\n64K photo"），
 * 用「文本 + 分隔符」编辑必然会把整句切碎，所以这里不做任何分隔符解析。
 */
function buildWordsEditor(container, words, handlers) {
  const wrap = el("div", "mk-mm-wedit");
  const list = el("div", "mk-mm-wedit-list");
  const rows = [];
  wrap.append(list);

  const grow = (input) => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  };

  function addRow(value = "") {
    const row = el("div", "mk-mm-wrow");

    const input = document.createElement("textarea");
    input.className = "mk-mm-winput";
    input.rows = 1;
    input.spellcheck = false;
    input.value = value;
    input.placeholder = "这一条触发词";
    input.addEventListener("input", () => grow(input));

    const del = el("button", "mk-mm-mini mk-mm-wdel");
    del.type = "button";
    del.innerHTML = ICON.close;
    del.title = "删除这一条";

    const entry = { row, input };
    del.addEventListener("click", () => {
      const index = rows.indexOf(entry);
      if (index >= 0) rows.splice(index, 1);
      row.remove();
      if (rows.length === 0) addRow();
    });

    row.append(input, del);
    list.append(row);
    rows.push(entry);
    requestAnimationFrame(() => grow(input));
    return entry;
  }

  if (words.length === 0) addRow();
  else words.forEach((word) => addRow(word));

  const foot = el("div", "mk-mm-wfoot");
  const add = el("button", "mk-mm-linkbtn", "+ 添加一条");
  add.type = "button";
  add.addEventListener("click", () => addRow().input.focus());
  foot.append(add, el("span", "mk-mm-whint", "点击空白处保存 · Esc 取消"));
  wrap.append(foot);

  // 点编辑器以外的任何地方就算保存（唯一出口，不再有按钮）
  let closed = false;
  function finish(save) {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", onOutside, true);
    if (save) handlers.onSave(rows.map((item) => item.input.value.trim()).filter(Boolean));
    else handlers.onCancel();
  }

  function onOutside(event) {
    if (!wrap.contains(event.target)) finish(true);
  }

  // 等这一帧过去再挂监听，避免打开它的那次 pointerdown 直接把编辑器关掉
  requestAnimationFrame(() => {
    if (!closed) document.addEventListener("pointerdown", onOutside, true);
  });

  wrap.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });

  wrap.addEventListener("focusout", () => {
    window.setTimeout(() => {
      if (!closed && !wrap.contains(document.activeElement)) finish(true);
    }, 0);
  });

  container.replaceChildren(wrap);
  rows[0]?.input.focus();
  return wrap;
}

function bindNoteEditing(note) {
  if (!note) return;

  // 用 textarea 编辑：contenteditable 的回车会插 <div>/<br>，
  // 取 textContent 时换行会被吃掉，备注就变一行了。
  note.addEventListener("dblclick", () => {
    const model = currentModel();
    if (model && state.busy.get(model.id)) return;
    if (note.dataset.editing === "1") return;
    note.dataset.editing = "1";

    const area = document.createElement("textarea");
    area.className = "mk-mm-note mk-mm-note-area";
    area.value = note.dataset.raw || "";
    area.placeholder = "备注内容，可以换行";
    area.spellcheck = false;

    const grow = () => {
      area.style.height = "auto";
      area.style.height = `${Math.min(area.scrollHeight, 280)}px`;
    };

    note.hidden = true;
    note.after(area);
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
    grow();

    let closed = false;
    async function finish(save) {
      if (closed) return;
      closed = true;

      const text = (save ? area.value : note.dataset.raw || "").trim();
      area.remove();
      note.hidden = false;
      note.dataset.editing = "0";

      const previous = String(currentMeta().notes || "").trim();
      fillNote(text);
      if (!save || text === previous) return;
      await persistMeta({ notes: text });
    }

    area.addEventListener("input", grow);
    area.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        finish(true);
      }
    });
    area.addEventListener("blur", () => finish(true));
  });
}

async function persistMeta(patch) {
  const model = currentModel();
  if (!model) return;

  const data = { ...currentMeta(), ...patch };
  setBusy("save", "正在保存…");
  try {
    const response = await api.fetchApi(model.save_info_url, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    });
    const payload = await readPayload(response);
    if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`);

    const saved = payload.data || data;
    state.infoCache.set(model.id, { loading: false, kind: payload.kind || "json", data: saved, error: false });
    model.has_info = true;
    if (payload.info_url) model.info_url = payload.info_url;

    model.display_name = String(saved.name || "").trim();
    fillDrawer(model);
    refreshCardBadge(model);
    refreshCardTitle(model);
    notify("已保存");
  } catch (error) {
    fillDrawer(model);
    notify(`保存失败：${error.message}`, true);
  } finally {
    setBusy(null);
  }
}

// ── 数据操作 ───────────────────────────────────────────────────────────────

function setBusy(kind, message) {
  const model = currentModel();
  if (!model) return;
  if (kind) state.busy.set(model.id, { kind, message });
  else state.busy.delete(model.id);
  renderDrawerState();
}

function renderDrawerState() {
  if (!state.drawer) return;
  const model = currentModel();
  const busy = model ? state.busy.get(model.id) : null;

  for (const selector of [".mk-mm-civitai", ".mk-mm-civitai-input", ".mk-mm-ghost", ".mk-mm-editor", ".mk-mm-mini"]) {
    for (const node of state.drawer.querySelectorAll(selector)) {
      node.toggleAttribute("disabled", !!busy);
    }
  }
  const file = state.drawer.querySelector(".mk-mm-file");
  if (file) file.disabled = !!busy;
  const ghost = state.drawer.querySelector(".mk-mm-ghost");
  if (ghost) ghost.style.opacity = busy ? "0.5" : "";
}

let toastTimer = 0;
function notify(text, isError = false) {
  const toast = state.panel?.querySelector(".mk-mm-toast");
  if (!toast) return;
  toast.textContent = text;
  toast.classList.toggle("is-error", isError);
  toast.classList.add("is-on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-on"), isError ? 3800 : 1600);
}

async function loadInfo(model) {
  if (!model.info_url) return;
  const existing = state.infoCache.get(model.id);
  const editing = !!state.drawer?.querySelector(".mk-mm-editor:not([hidden])");
  state.infoCache.set(model.id, { loading: true, kind: existing?.kind, data: existing?.data || null });

  try {
    const response = await api.fetchApi(model.info_url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const entry = { loading: false, kind: payload.kind || "json", data: payload.data || null, error: false };
    state.infoCache.set(model.id, entry);
    if (state.activeId === model.id && !editing) fillDrawer(model);
  } catch (error) {
    state.infoCache.set(model.id, { loading: false, kind: null, data: null, error: true });
    console.error("[MKTheme] 读取模型信息失败", error);
  }
}

async function downloadCivitai() {
  const model = currentModel();
  if (!model || state.busy.get(model.id)) return;

  const input = state.drawer.querySelector(".mk-mm-civitai-input");
  setBusy("civitai", "civitai");
  notify("正在计算 hash 并请求 C 站…（大模型需要几分钟）");

  try {
    const response = await api.fetchApi(model.civitai_url, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_url_or_id: input.value || "" }),
    });
    const payload = await readPayload(response);
    if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`);

    state.infoCache.set(model.id, { loading: false, kind: payload.kind || "json", data: payload.data || null, error: false });
    model.has_info = true;
    if (payload.info_url) model.info_url = payload.info_url;
    if (payload.preview_url) {
      model.preview_url = payload.preview_url;
      model.has_preview = true;
      model.preview_version = Date.now();
    }

    model.display_name = String(payload.data?.name || "").trim();
    fillDrawer(model);
    refreshCardBadge(model);
    refreshCardCover(model);
    refreshCardTitle(model);

    const saved = [payload.saved_info, payload.saved_image].filter(Boolean).join(" · ");
    const extra = payload.image_error ? `（图片失败：${payload.image_error}）` : "";
    notify(`已保存：${saved || "信息"}${extra}`, !!payload.image_error);
  } catch (error) {
    notify(`下载失败：${error.message}`, true);
  } finally {
    setBusy(null);
  }
}

async function uploadPreview(file) {
  const model = currentModel();
  if (!model || state.busy.get(model.id)) return;

  setBusy("upload", "upload");
  notify("正在替换预览图…");
  try {
    const form = new FormData();
    form.append("image", file, file.name);
    const response = await api.fetchApi(model.upload_preview_url, { method: "POST", cache: "no-store", body: form });
    const payload = await readPayload(response);
    if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`);

    if (payload.preview_url) model.preview_url = payload.preview_url;
    model.has_preview = true;
    model.preview_version = Date.now();   // 立刻换新 URL，不用刷新页面
    renderHero(model);
    refreshCardCover(model);
    refreshCardBadge(model);
    notify(`已替换：${payload.saved_image || "预览图"}`);
  } catch (error) {
    notify(`替换失败：${error.message}`, true);
  } finally {
    setBusy(null);
  }
}

async function readPayload(response) {
  const raw = await response.text();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // 后端报错时可能是纯文本
  }
  return { message: raw.slice(0, 200) };
}

function refreshCardTitle(model) {
  const card = state.listEl?.querySelector(`.mk-mm-card[data-id="${model.id}"]`);
  const node = card?.querySelector(".mk-mm-card-name");
  if (!node) return;
  const title = model.display_name || model.name;
  node.textContent = title;
  node.title = title === model.name ? model.name : `${title}\n文件名：${model.name}`;
}

function refreshCardBadge(model) {
  const card = state.listEl?.querySelector(`.mk-mm-card[data-id="${model.id}"]`);
  const cover = card?.querySelector(".mk-mm-cover");
  if (!cover) return;
  cover.querySelector(".mk-mm-badge")?.remove();
  if (model.has_preview && !model.has_info) cover.append(el("span", "mk-mm-badge", "无信息"));
}

function refreshCardCover(model) {
  const card = state.listEl?.querySelector(`.mk-mm-card[data-id="${model.id}"]`);
  const cover = card?.querySelector(".mk-mm-cover");
  if (!cover || !model.has_preview) return;

  cover.classList.remove("is-empty");
  for (const node of [...cover.children]) {
    if (!node.classList.contains("mk-mm-badge")) node.remove();
  }
  let image = cover.querySelector("img");
  if (!image) {
    image = document.createElement("img");
    image.alt = model.name;
    image.loading = "lazy";
    cover.prepend(image);
  }
  image.src = thumbUrl(model);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

async function copyField(key, button) {
  const text = metaValue(key);
  if (!text) return;
  const ok = await copyText(text);
  if (!ok) return;
  button.classList.add("is-copied");
  notify("已复制");
  setTimeout(() => button.classList.remove("is-copied"), 900);
}

// ── 数据加载 ───────────────────────────────────────────────────────────────

async function loadModels(force = false) {
  if (state.loading) return;
  state.loading = true;
  state.error = "";
  renderList();

  try {
    const response = await api.fetchApi(MODELS_ENDPOINT, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const models = Array.isArray(payload.models) ? payload.models : [];

    state.models = models.map((model) => ({
      ...model,
      _search: [
        model.name,
        model.display_name,
        model.file,
        model.relative_path,
        model.directory,
        model.model_type,
        model.model_type_label,
        CATEGORY_LABELS[model.category],
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    }));
    state.dataDir = payload.data_dir || "";
    state.scannedAt = Number(payload.scanned_at) || 0;
    state.infoCache.clear();

    if (force) {
      state.activeId = null;
      closeDrawer();
    }
  } catch (error) {
    state.error = `模型列表读取失败：${error.message}`;
    console.error("[MKTheme] 模型列表读取失败", error);
  } finally {
    state.loading = false;
    renderAll();
  }
}

// ── 面板骨架 ───────────────────────────────────────────────────────────────

function buildPanel() {
  injectStyles();

  const backdrop = el("div", "mk-mm-backdrop");
  backdrop.id = ROOT_ID;

  const panel = el("section", "mk-mm-panel");
  panel.style.width = `${state.width}px`;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "模型管理器");

  panel.innerHTML = `
    <header class="mk-mm-head">
      <div class="mk-mm-brand">
        <span class="mk-mm-mark">MK</span>
        <div class="mk-mm-titles">
          <h1>模型管理器</h1>
          <p class="mk-mm-sub"></p>
        </div>
      </div>
      <div class="mk-mm-tools">
        <label class="mk-mm-search">
          ${ICON.search}
          <input type="search" placeholder="搜索模型名 / 路径 / 类型" />
        </label>
        <button class="mk-mm-icon-btn mk-mm-refresh" type="button" title="重新扫描">${ICON.refresh}</button>
        <button class="mk-mm-icon-btn mk-mm-close" type="button" title="关闭">${ICON.close}</button>
      </div>
    </header>

    <div class="mk-mm-body">
      <nav class="mk-mm-side"></nav>
      <section class="mk-mm-main">
        <div class="mk-mm-toolbar">
          <div class="mk-mm-crumbs"></div>
          <span class="mk-mm-count">0</span>
          <div class="mk-mm-toolbar-right">
            <div class="mk-mm-seg"></div>
          </div>
        </div>
        <div class="mk-mm-grid"></div>
      </section>
      <div class="mk-mm-scrim"></div>
    </div>

    <footer class="mk-mm-foot">
      <span class="mk-mm-status"></span>
      <div class="mk-mm-foot-right">
        <span class="mk-mm-scanned"></span>
        <button class="mk-mm-chip mk-mm-missing" type="button">只看缺失</button>
        <button class="mk-mm-btn mk-mm-reload" type="button">刷新列表</button>
      </div>
    </footer>

    <div class="mk-mm-toast"></div>
    <div class="mk-mm-resize" title="拖动调整宽度"></div>
  `;

  backdrop.append(panel);
  document.body.append(backdrop);

  state.root = backdrop;
  state.panel = panel;
  state.listEl = panel.querySelector(".mk-mm-grid");
  state.crumbsEl = panel.querySelector(".mk-mm-crumbs");
  state.countEl = panel.querySelector(".mk-mm-count");
  state.footStatus = panel.querySelector(".mk-mm-status");
  state.scannedEl = panel.querySelector(".mk-mm-scanned");
  state.subEl = panel.querySelector(".mk-mm-sub");
  state.missingBtn = panel.querySelector(".mk-mm-missing");

  const seg = panel.querySelector(".mk-mm-seg");
  for (const sort of SORTS) {
    const button = el("button", sort.id === state.sort ? "is-on" : "", sort.label);
    button.type = "button";
    button.dataset.sort = sort.id;
    button.addEventListener("click", () => {
      state.sort = sort.id;
      for (const node of seg.querySelectorAll("button")) node.classList.toggle("is-on", node.dataset.sort === sort.id);
      renderList();
    });
    seg.append(button);
  }

  panel.querySelector(".mk-mm-close").addEventListener("click", close);
  panel.querySelector(".mk-mm-refresh").addEventListener("click", () => loadModels(true));
  panel.querySelector(".mk-mm-reload").addEventListener("click", () => loadModels(true));
  panel.querySelector(".mk-mm-missing").addEventListener("click", () => {
    state.missingOnly = !state.missingOnly;
    state.missingBtn.classList.toggle("is-on", state.missingOnly);
    renderList();
    renderStatus();
  });

  const search = panel.querySelector(".mk-mm-search input");
  let searchTimer = 0;
  search.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.search = search.value;
      renderList();
      renderStatus();
    }, 150);
  });

  backdrop.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    if (event.target === backdrop) close();
  });
  panel.addEventListener("pointerdown", (event) => event.stopPropagation());
  panel.querySelector(".mk-mm-scrim").addEventListener("click", closeDrawer);

  bindResize(panel.querySelector(".mk-mm-resize"));

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isOpen()) return;
    if (panel.classList.contains("is-detail")) closeDrawer();
    else close();
  });

  state.mounted = true;
}

function bindResize(handle) {
  if (!handle) return;
  let start = null;

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = state.panel.getBoundingClientRect();
    state.panel.style.position = "absolute";
    state.panel.style.left = `${Math.round(rect.left)}px`;
    state.panel.style.top = `${Math.round(rect.top)}px`;
    state.panel.style.height = `${Math.round(rect.height)}px`;
    state.panel.classList.add("is-resizing");
    start = { x: event.clientX, width: rect.width, left: rect.left };
    handle.setPointerCapture?.(event.pointerId);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  });

  function onMove(event) {
    if (!start) return;
    const maxWidth = Math.max(MIN_WIDTH, window.innerWidth - start.left - 16);
    const width = Math.min(maxWidth, Math.max(MIN_WIDTH, start.width + (event.clientX - start.x)));
    state.panel.style.width = `${Math.round(width)}px`;
  }

  function onUp() {
    if (!start) return;
    start = null;
    state.panel.classList.remove("is-resizing");
    const width = Math.round(state.panel.getBoundingClientRect().width);
    state.width = width;
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      // 忽略写入失败
    }
    state.panel.style.position = "";
    state.panel.style.left = "";
    state.panel.style.top = "";
    state.panel.style.height = "";
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onUp, true);
  }
}

// ── 开关 ───────────────────────────────────────────────────────────────────

function isOpen() {
  return !!state.root?.classList.contains("is-open");
}

function open() {
  if (!state.mounted) buildPanel();
  state.root.classList.add("is-open");
  state.panel.style.width = `${state.width}px`;
  if (!state.models.length && !state.loading) loadModels();
  else renderAll();
  state.panel.querySelector(".mk-mm-search input")?.focus({ preventScroll: true });
}

function close() {
  if (!state.root) return;
  closeDrawer();
  state.root.classList.remove("is-open");
}

window.MKThemeModelManager = { open, close, isOpen };

console.log("[MKTheme] 模型管理器面板已加载", MODELS_ENDPOINT, app ? "" : "");
