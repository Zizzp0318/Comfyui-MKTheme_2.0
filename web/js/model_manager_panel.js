/**
 * MKTheme · 模型管理器面板
 * ---------------------------------------------------------------------------
 * 由 Run 栏 MK 菜单的「模型管理器」唤起（window.MKThemeModelManager.open()）。
 * 本文件独立于 mk_runbar_button.js：ComfyUI 会把 web/ 下所有 .js 当扩展加载，
 * 所以这里不 import 别的扩展文件，只挂一个全局入口，避免模块被执行两遍。
 *
 * 布局：顶栏（搜索/刷新/关闭） + 左目录树 + 右模型网格 + 底栏
 *       点卡片 → 右侧 400px 详情抽屉（目录树不动）
 *
 * 数据：GET /mk-theme-2/model-manager/models 一次性拿全量，前端做树/过滤/排序。
 * 预览图走 /preview/<token>?w=320 缩略图，详情里才取原图。
 * 预览图与 .txt 都保存在 <ComfyUI>/user/default/MKTheme_2.0/。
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
const THUMB_WIDTH = 320;
const DEFAULT_WIDTH = 1180;
const MIN_WIDTH = 880;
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
  infoCache: new Map(), // id -> { loading, text, error }
  busy: new Map(), // id -> { kind, message, error }
  width: readWidth(),
};

// ── 工具 ───────────────────────────────────────────────────────────────────

function readWidth() {
  const value = Number(localStorage.getItem(WIDTH_KEY));
  if (!Number.isFinite(value) || value < MIN_WIDTH) return DEFAULT_WIDTH;
  return Math.min(value, Math.max(MIN_WIDTH, window.innerWidth - 60));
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
    // 隐私模式写不进去也不影响当前会话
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
  if (!model.preview_url) return "";
  return apiUrl(`${model.preview_url}?w=${THUMB_WIDTH}`);
}

function fullUrl(model, stamp = 0) {
  if (!model.preview_url) return "";
  const suffix = stamp ? `${model.preview_url.includes("?") ? "&" : "?"}v=${stamp}` : "";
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

function setBusy(id, value) {
  if (value) state.busy.set(id, value);
  else state.busy.delete(id);
  renderStatus();
}

// ── 样式 ───────────────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.mk-mm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10070;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4vh 2vw;
  background: rgba(8, 9, 11, 0.55);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
.mk-mm-backdrop.is-open {
  opacity: 1;
  pointer-events: auto;
}

.mk-mm-panel {
  position: relative;
  height: min(780px, 86vh);
  max-width: calc(100vw - 40px);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  overflow: hidden;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 14px;
  background: var(--comfy-menu-bg, #1d1f23);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  color: var(--fg-color, #e6e6e6);
  font: 400 13px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0;
  transform: translateY(10px) scale(0.994);
  transition: transform 0.16s ease;
}
.mk-mm-backdrop.is-open .mk-mm-panel {
  transform: none;
}
.mk-mm-panel.is-resizing {
  transition: none;
  user-select: none;
}

/* ── 顶栏 ── */
.mk-mm-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
}
.mk-mm-head-icon {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: rgba(79, 140, 255, 0.14);
  color: #9dc0ff;
  font-size: 12px;
}
.mk-mm-head-titles {
  min-width: 0;
}
.mk-mm-head-title {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.2;
}
.mk-mm-head-sub {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}
.mk-mm-head-spacer {
  flex: 1 1 auto;
}
.mk-mm-search {
  width: 300px;
  max-width: 40vw;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 7px;
  background: var(--comfy-input-bg, rgba(0, 0, 0, 0.22));
  color: var(--fg-color, #e6e6e6);
  font: inherit;
  font-size: 12px;
  outline: none;
}
.mk-mm-search:focus {
  border-color: rgba(79, 140, 255, 0.6);
}
.mk-mm-icon-btn {
  width: 30px;
  height: 30px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.04);
  color: inherit;
  font-size: 13px;
  cursor: pointer;
}
.mk-mm-icon-btn:hover {
  background: rgba(255, 255, 255, 0.1);
}

/* ── 主体 ── */
.mk-mm-body {
  position: relative;
  min-height: 0;
  display: grid;
  grid-template-columns: 246px minmax(0, 1fr);
}

.mk-mm-tree {
  min-height: 0;
  overflow: auto;
  padding: 8px 6px 12px;
  border-right: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  background: rgba(0, 0, 0, 0.14);
}
.mk-mm-tree-label {
  padding: 6px 8px 4px;
  color: var(--descrip-text, #8a8f98);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.mk-mm-row {
  width: 100%;
  height: 30px;
  display: grid;
  grid-template-columns: 12px minmax(0, 1fr) auto;
  gap: 6px;
  align-items: center;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-color, #e6e6e6);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.mk-mm-row:hover {
  background: rgba(255, 255, 255, 0.05);
}
.mk-mm-row.is-active {
  background: rgba(79, 140, 255, 0.16);
  border-color: rgba(79, 140, 255, 0.45);
}
.mk-mm-row.is-active .mk-mm-row-name {
  color: #cfe0ff;
  font-weight: 600;
}
.mk-mm-chev,
.mk-mm-chev-btn {
  color: #767c86;
  font-size: 10px;
  line-height: 1;
  text-align: center;
}
.mk-mm-chev-btn {
  cursor: pointer;
  border-radius: 3px;
}
.mk-mm-chev-btn:hover {
  color: #cfe0ff;
}
.mk-mm-row-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mk-mm-row-count {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.mk-mm-main {
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
}
.mk-mm-crumb {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
}
.mk-mm-crumb-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #d6d9de;
  font-size: 12px;
  font-weight: 600;
}
.mk-mm-crumb-count {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  white-space: nowrap;
}
.mk-mm-seg {
  margin-left: auto;
  display: flex;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 7px;
  overflow: hidden;
}
.mk-mm-seg-item {
  padding: 4px 9px;
  border: 0;
  background: rgba(255, 255, 255, 0.03);
  color: var(--descrip-text, #8a8f98);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.mk-mm-seg-item.is-on {
  background: rgba(255, 255, 255, 0.1);
  color: var(--fg-color, #e6e6e6);
}

.mk-mm-grid {
  min-height: 0;
  overflow: auto;
  padding: 14px;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 14px 12px;
  align-content: start;
}
.mk-mm-card {
  min-width: 0;
  cursor: pointer;
  outline: none;
}
.mk-mm-cover {
  position: relative;
  aspect-ratio: 3 / 4;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: linear-gradient(
    145deg,
    hsl(var(--mk-mm-h, 220) 30% 30%),
    hsl(var(--mk-mm-h, 220) 28% 16%)
  );
  overflow: hidden;
  display: grid;
  place-items: center;
}
.mk-mm-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.mk-mm-cover::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0) 60%, rgba(0, 0, 0, 0.35));
}
.mk-mm-letter {
  font-size: 26px;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.3);
  letter-spacing: 0.04em;
}
.mk-mm-badges {
  position: absolute;
  top: 6px;
  left: 6px;
  display: flex;
  gap: 4px;
  z-index: 1;
}
.mk-mm-badge {
  height: 17px;
  padding: 0 4px;
  display: inline-flex;
  align-items: center;
  border-radius: 4px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(0, 0, 0, 0.6);
  color: #d4d7dc;
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
}
.mk-mm-badge.is-warn {
  color: #ffcf7a;
  border-color: rgba(255, 207, 122, 0.35);
}
.mk-mm-card.is-active .mk-mm-cover {
  border-color: rgba(79, 140, 255, 0.85);
  box-shadow: 0 0 0 2px rgba(79, 140, 255, 0.35);
}
.mk-mm-card:focus-visible .mk-mm-cover {
  border-color: rgba(79, 140, 255, 0.6);
}
.mk-mm-card-name {
  margin-top: 6px;
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mk-mm-card-meta {
  margin-top: 2px;
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ── 底栏 ── */
.mk-mm-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}
.mk-mm-status {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mk-mm-foot-spacer {
  flex: 1 1 auto;
}
.mk-mm-scanned {
  white-space: nowrap;
}
.mk-mm-btn {
  height: 28px;
  padding: 0 11px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--fg-color, #e6e6e6);
  font: 600 12px/1 system-ui, sans-serif;
  cursor: pointer;
  white-space: nowrap;
}
.mk-mm-btn:hover:not(:disabled):not(.is-disabled) {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(79, 140, 255, 0.5);
}
.mk-mm-btn.is-primary {
  background: rgba(79, 140, 255, 0.16);
  border-color: rgba(79, 140, 255, 0.5);
  color: #dbe7ff;
}
.mk-mm-btn.is-on {
  background: rgba(255, 207, 122, 0.16);
  border-color: rgba(255, 207, 122, 0.45);
  color: #ffe6b8;
}
.mk-mm-btn:disabled,
.mk-mm-btn.is-disabled {
  opacity: 0.55;
  cursor: default;
}

.mk-mm-empty {
  grid-column: 1 / -1;
  margin-top: 24px;
  color: var(--descrip-text, #8a8f98);
  font-size: 12px;
  text-align: center;
}

/* ── 详情抽屉 ── */
.mk-mm-scrim {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 246px;
  z-index: 1;
  background: rgba(0, 0, 0, 0.34);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.18s ease;
}
.mk-mm-panel.is-detail .mk-mm-scrim {
  opacity: 1;
  pointer-events: auto;
}

.mk-mm-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 400px;
  max-width: 92%;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  z-index: 2;
  border-left: 1px solid var(--border-color, rgba(255, 255, 255, 0.12));
  background: #22252a;
  box-shadow: -18px 0 48px rgba(0, 0, 0, 0.36);
  transform: translateX(101%);
  transition: transform 0.18s ease;
}
.mk-mm-panel.is-detail .mk-mm-drawer {
  transform: none;
}

.mk-mm-drawer-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
}
.mk-mm-drawer-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 700;
}
.mk-mm-drawer-body {
  min-height: 0;
  overflow: auto;
  padding: 12px;
  display: grid;
  gap: 10px;
  align-content: start;
}
.mk-mm-hero {
  position: relative;
  width: 100%;
  height: 200px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  background: linear-gradient(
    145deg,
    hsl(var(--mk-mm-h, 220) 30% 30%),
    hsl(var(--mk-mm-h, 220) 28% 16%)
  );
  display: grid;
  place-items: center;
  overflow: hidden;
}
.mk-mm-hero img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.mk-mm-hero .mk-mm-letter {
  font-size: 30px;
}
.mk-mm-hero-replace {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 1;
  height: 24px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.56);
  color: #f2f2f2;
  font: 600 11px/1 system-ui, sans-serif;
  white-space: nowrap;
  cursor: pointer;
  overflow: hidden;
  opacity: 0.82;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}
.mk-mm-hero-replace:hover {
  opacity: 1;
  background: rgba(0, 0, 0, 0.72);
}
.mk-mm-hero-replace.is-disabled {
  opacity: 0.4;
  cursor: default;
}
.mk-mm-hero-replace .mk-mm-file {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.mk-mm-kv {
  display: grid;
  grid-template-columns: 52px minmax(0, 1fr);
  gap: 3px 8px;
  margin: 0;
  font-size: 12px;
}
.mk-mm-kv dt {
  color: var(--descrip-text, #8a8f98);
}
.mk-mm-kv dd {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mk-mm-fields {
  display: grid;
  gap: 8px;
}
.mk-mm-field {
  display: grid;
  gap: 4px;
}
.mk-mm-field-label {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}
.mk-mm-field-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.mk-mm-field-view {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
}
.mk-mm-field-view[hidden] {
  display: none;
}
.mk-mm-field-value {
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 0;
  border-bottom: 1px dashed transparent;
  color: #d6d9de;
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}
.mk-mm-field-value:hover {
  border-bottom-color: rgba(255, 255, 255, 0.18);
}
.mk-mm-field-value.is-empty {
  color: var(--descrip-text, #8a8f98);
}
.mk-mm-field-editor {
  width: 100%;
  height: 26px;
}
.mk-mm-field-editor[hidden] {
  display: none;
}
.mk-mm-copy,
.mk-mm-open-url {
  flex: none;
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--descrip-text, #8a8f98);
  cursor: pointer;
  padding: 0;
}
.mk-mm-copy:hover,
.mk-mm-open-url:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--fg-color, #e6e6e6);
}
.mk-mm-copy.is-copied {
  color: #8fd14f;
  border-color: rgba(143, 209, 79, 0.5);
}
.mk-mm-copy svg,
.mk-mm-open-url svg {
  width: 13px;
  height: 13px;
  display: block;
}
.mk-mm-info-note {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  line-height: 1.4;
}
.mk-mm-info-note:empty {
  display: none;
}

/* ── 使用提示 / 作者说明 ── */
.mk-mm-docs {
  display: grid;
  gap: 8px;
  align-content: start;
}
.mk-mm-doc {
  align-self: start;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.16);
  overflow: hidden;
}
.mk-mm-doc-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 6px 5px 8px;
  background: rgba(255, 255, 255, 0.035);
  cursor: pointer;
  user-select: none;
}
.mk-mm-doc-head:hover {
  background: rgba(255, 255, 255, 0.06);
}
.mk-mm-doc-chev {
  color: #767c86;
  font-size: 10px;
  line-height: 1;
}
.mk-mm-doc-title {
  font-size: 12px;
  font-weight: 600;
}
.mk-mm-doc-hint {
  color: var(--descrip-text, #8a8f98);
  font-size: 10px;
  margin-left: 2px;
}
.mk-mm-doc-head .mk-mm-copy {
  margin-left: auto;
  width: 22px;
  height: 22px;
}
.mk-mm-doc-body {
  max-height: 150px;
  overflow: auto;
  padding: 8px;
  color: #cfd3d9;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  cursor: text;
}
.mk-mm-doc-body.is-empty {
  color: var(--descrip-text, #8a8f98);
  cursor: default;
}
.mk-mm-doc-body[hidden] {
  display: none;
}
.mk-mm-doc-editor {
  width: 100%;
  min-height: 130px;
  max-height: 260px;
  border: 0;
  border-radius: 0;
  padding: 8px;
  font: 11px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  resize: vertical;
}
.mk-mm-doc-editor[hidden] {
  display: none;
}
.mk-mm-drawer-actions {
  display: grid;
  gap: 6px;
}
.mk-mm-file {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.mk-mm-input {
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 7px;
  background: rgba(0, 0, 0, 0.2);
  color: var(--fg-color, #e6e6e6);
  font: inherit;
  font-size: 11px;
  outline: none;
}
.mk-mm-input:focus {
  border-color: rgba(79, 140, 255, 0.6);
}
.mk-mm-drawer-status {
  min-height: 16px;
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  line-height: 1.4;
  word-break: break-word;
}
.mk-mm-drawer-status.is-error {
  color: #ff9d9d;
}

.mk-mm-resize {
  position: absolute;
  top: 0;
  right: -3px;
  width: 9px;
  height: 100%;
  cursor: col-resize;
  z-index: 3;
}
.mk-mm-resize::after {
  content: "";
  position: absolute;
  top: 50%;
  right: 3px;
  width: 2px;
  height: 44px;
  margin-top: -22px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.16);
  opacity: 0;
  transition: opacity 0.15s ease;
}
.mk-mm-resize:hover::after,
.mk-mm-panel.is-resizing .mk-mm-resize::after {
  opacity: 1;
}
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
  const head = el("div", "mk-mm-tree-label", "库");
  frag.append(head);

  const rows = [];
  rows.push({ node: tree, depth: 0 });
  while (rows.length) {
    const { node, depth } = rows.shift();
    frag.append(renderTreeRow(node, depth));
    const expanded = depth === 0 || !state.collapsed.has(node.key);
    if (expanded) {
      const children = sortedChildren(node);
      for (let i = children.length - 1; i >= 0; i -= 1) {
        rows.unshift({ node: children[i], depth: depth + 1 });
      }
    } else {
      // 折叠时把子树整体跳过
      continue;
    }
  }

  container.replaceChildren(frag);
}

function renderTreeRow(node, depth) {
  const children = sortedChildren(node);
  const expanded = depth === 0 || !state.collapsed.has(node.key);
  const active =
    node.key === "root"
      ? state.filter === "all" && state.pathSel.length === 0
      : state.filter === node.category && state.pathSel.join("/") === node.path.join("/");

  const row = el("button", "mk-mm-row");
  row.type = "button";
  row.style.paddingLeft = `${8 + depth * 14}px`;
  row.classList.toggle("is-active", active);
  row.title = node.path.length ? node.path.join(" / ") : node.label;

  const chev = el("span", "mk-mm-chev", children.length ? (expanded ? "▾" : "▸") : "");
  row.append(chev);

  row.append(el("span", "mk-mm-row-name", node.label));
  row.append(el("span", "mk-mm-row-count", String(node.count)));

  row.addEventListener("click", () => {
    state.filter = node.category;
    state.pathSel = [...node.path];
    state.activeId = null;
    closeDrawer();
    loadIfNeeded();
    renderList();
  });

  const box = el("div", "mk-mm-row-wrap");
  box.append(row);

  if (children.length) {
    const toggle = el("span", "mk-mm-chev-btn", expanded ? "▾" : "▸");
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      if (state.collapsed.has(node.key)) state.collapsed.delete(node.key);
      else state.collapsed.add(node.key);
      saveCollapsed();
      renderAll();
    });
    chev.replaceWith(toggle);
  }

  return box;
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
  else list = [...list].sort((a, b) => a.name.localeCompare(b.name));

  return list;
}

function missingCount() {
  return state.models.filter((model) => !model.has_info || !model.has_preview).length;
}

// ── 卡片 ───────────────────────────────────────────────────────────────────

function hashHue(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) % 360;
  return hash;
}

function badge(label, tone) {
  return el("span", `mk-mm-badge${tone ? ` is-${tone}` : ""}`, label);
}

function renderCard(model) {
  const card = el("article", "mk-mm-card");
  card.dataset.id = model.id;
  card.tabIndex = 0;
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
  } else {
    cover.classList.add("is-empty");
    cover.style.setProperty("--mk-mm-h", String(hashHue(model.id)));
    cover.append(el("span", "mk-mm-letter", (model.name[0] || "?").toUpperCase()));
  }

  const badges = el("div", "mk-mm-badges");
  badges.append(model.has_info ? badge("txt") : badge("无 txt", "warn"));
  if (!model.has_preview) badges.append(badge("无图", "warn"));
  cover.append(badges);
  card.append(cover);

  card.append(el("div", "mk-mm-card-name", model.name));
  card.append(el("div", "mk-mm-card-meta", `${formatBytes(model.size)} · ${model.model_type_label || model.model_type}`));

  const open = () => openDrawer(model);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open();
  });

  return card;
}

// ── 列表渲染 ───────────────────────────────────────────────────────────────

function renderList() {
  if (!state.listEl) return;
  const list = visibleModels();
  const frag = document.createDocumentFragment();

  if (state.loading) {
    frag.append(el("div", "mk-mm-empty", "正在读取模型目录…"));
  } else if (state.error) {
    frag.append(el("div", "mk-mm-empty", state.error));
  } else if (list.length === 0) {
    frag.append(el("div", "mk-mm-empty", "当前条件下没有模型"));
  } else {
    for (const model of list) frag.append(renderCard(model));
  }

  state.listEl.replaceChildren(frag);
  renderCrumb();
  renderStatus();
}

function renderCrumb() {
  if (!state.crumbEl) return;
  const parts = [];
  parts.push(state.filter === "all" ? "全部模型" : CATEGORY_LABELS[state.filter] || state.filter);
  parts.push(...state.pathSel);
  const text = parts.join(" / ");
  state.crumbEl.textContent = text;
  if (state.countEl) state.countEl.textContent = `${visibleModels().length} 个`;
}

function renderStatus() {
  if (!state.statusEl) return;
  const total = state.models.length;
  const shown = visibleModels().length;
  const missing = missingCount();
  const busy = [...state.busy.values()].map((item) => item.message).filter(Boolean);

  const head = state.missingOnly ? `只看缺失 · ${shown} / ${total} 个` : `共 ${total} 个${shown !== total ? ` · 当前 ${shown} 个` : ""}`;
  const tail = missing ? ` · 缺信息/缺图 ${missing} 个` : "";
  state.statusEl.textContent = busy.length ? `${busy[0]}` : `${head}${tail}`;
}

// ── 顶部/底栏交互 ──────────────────────────────────────────────────────────

function setSort(id) {
  state.sort = id;
  for (const button of state.sortBar.querySelectorAll("[data-sort]")) {
    button.classList.toggle("is-on", button.dataset.sort === id);
  }
  renderList();
}

function toggleMissing() {
  state.missingOnly = !state.missingOnly;
  state.missingBtn.classList.toggle("is-on", state.missingOnly);
  renderList();
}

// ── 详情抽屉 ───────────────────────────────────────────────────────────────

function ensureDrawer() {
  if (state.drawer?.isConnected) return state.drawer;

  const drawer = el("aside", "mk-mm-drawer");
  drawer.innerHTML = `
    <header class="mk-mm-drawer-head">
      <div class="mk-mm-drawer-title"></div>
      <button class="mk-mm-icon-btn mk-mm-drawer-close" type="button" title="关闭详情">✕</button>
    </header>
    <div class="mk-mm-drawer-body">
      <div class="mk-mm-hero">
        <label class="mk-mm-hero-replace" title="替换预览图">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="9.5" r="1.6"/><path d="M4.5 17l4.8-5 3.4 3.6 3-3.4L19.5 17"/></svg>
          <span>替换图片</span>
          <input class="mk-mm-file" type="file" accept="image/png,image/jpeg,image/webp" />
        </label>
      </div>
      <dl class="mk-mm-kv">
        <dt>路径</dt><dd data-kv="path"></dd>
        <dt>大小</dt><dd data-kv="size"></dd>
        <dt>类型</dt><dd data-kv="type"></dd>
        <dt>修改</dt><dd data-kv="time"></dd>
      </dl>
      <div class="mk-mm-fields">
        <div class="mk-mm-field">
          <span class="mk-mm-field-label">网页地址</span>
          <div class="mk-mm-field-view">
            <span class="mk-mm-field-value" data-field="url"></span>
            <button class="mk-mm-copy" type="button" data-copy="url" title="复制地址">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
            </button>
            <button class="mk-mm-open-url" type="button" title="在浏览器打开">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6"/><path d="M10 14 20 4"/><path d="M20 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4"/></svg>
            </button>
          </div>
          <input class="mk-mm-input mk-mm-field-editor" data-editor="url" hidden />
        </div>
        <div class="mk-mm-field">
          <span class="mk-mm-field-label">名称</span>
          <div class="mk-mm-field-view">
            <span class="mk-mm-field-value" data-field="name"></span>
            <button class="mk-mm-copy" type="button" data-copy="name" title="复制名称">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
            </button>
          </div>
          <input class="mk-mm-input mk-mm-field-editor" data-editor="name" hidden />
        </div>
        <div class="mk-mm-field">
          <span class="mk-mm-field-label">触发词</span>
          <div class="mk-mm-field-view">
            <span class="mk-mm-field-value" data-field="trigger_words"></span>
            <button class="mk-mm-copy" type="button" data-copy="trigger_words" title="复制触发词">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
            </button>
          </div>
          <input class="mk-mm-input mk-mm-field-editor" data-editor="trigger_words" hidden />
        </div>
        <div class="mk-mm-field">
          <span class="mk-mm-field-label">基础模型</span>
          <div class="mk-mm-field-view">
            <span class="mk-mm-field-value" data-field="base_model"></span>
            <button class="mk-mm-copy" type="button" data-copy="base_model" title="复制基础模型">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
            </button>
          </div>
          <input class="mk-mm-input mk-mm-field-editor" data-editor="base_model" hidden />
        </div>
        <div class="mk-mm-info-note"></div>
      </div>
      <div class="mk-mm-drawer-actions">
        <input class="mk-mm-input mk-mm-civitai-input" type="text" spellcheck="false" placeholder="Civitai URL / ID（可选，hash 查不到时填）" />
        <button class="mk-mm-btn is-primary mk-mm-civitai" type="button">从 C 站下载信息</button>
      </div>
      <div class="mk-mm-docs">
      <section class="mk-mm-doc" data-doc="usage_tips">
        <div class="mk-mm-doc-head" role="button" tabindex="0" aria-expanded="false">
          <span class="mk-mm-doc-chev">▸</span>
          <span class="mk-mm-doc-title">使用提示</span>
          <span class="mk-mm-doc-hint"></span>
          <button class="mk-mm-copy" type="button" data-copy-doc="usage_tips" title="复制使用提示">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
          </button>
        </div>
        <div class="mk-mm-doc-body" hidden></div>
        <textarea class="mk-mm-input mk-mm-doc-editor" hidden></textarea>
      </section>
      <section class="mk-mm-doc" data-doc="description">
        <div class="mk-mm-doc-head" role="button" tabindex="0" aria-expanded="false">
          <span class="mk-mm-doc-chev">▸</span>
          <span class="mk-mm-doc-title">作者说明</span>
          <span class="mk-mm-doc-hint"></span>
          <button class="mk-mm-copy" type="button" data-copy-doc="description" title="复制作者说明">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>
          </button>
        </div>
        <div class="mk-mm-doc-body" hidden></div>
        <textarea class="mk-mm-input mk-mm-doc-editor" hidden></textarea>
      </section>
      </div>
          <div class="mk-mm-drawer-status" aria-live="polite"></div>
    </div>
  `;

  drawer.querySelector(".mk-mm-drawer-close").addEventListener("click", closeDrawer);

  (state.panel.querySelector(".mk-mm-body") || state.panel).append(drawer);
  state.drawer = drawer;

  drawer.querySelector(".mk-mm-civitai").addEventListener("click", () => downloadCivitai());
  drawer.querySelector(".mk-mm-file").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) uploadPreview(file);
  });

  drawer.querySelector(".mk-mm-open-url").addEventListener("click", () => {
    const value = metaValue("url");
    if (!value) return;
    const url = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    window.open(url, "_blank", "noopener");
  });

  for (const button of drawer.querySelectorAll(".mk-mm-copy[data-copy]")) {
    button.addEventListener("click", () => copyField(button.dataset.copy, button));
  }

  for (const button of drawer.querySelectorAll("[data-copy-doc]")) {
    button.addEventListener("click", () => copyDoc(button.dataset.copyDoc, button));
  }

  // 使用提示 / 作者说明：点头部展开折叠，双击正文进入编辑，失焦保存、Esc 取消
  for (const doc of drawer.querySelectorAll(".mk-mm-doc")) {
    const key = doc.dataset.doc;
    const head = doc.querySelector(".mk-mm-doc-head");
    const body = doc.querySelector(".mk-mm-doc-body");
    const editor = doc.querySelector(".mk-mm-doc-editor");

    head.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      toggleDoc(key);
    });
    head.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      toggleDoc(key);
    });

    body.addEventListener("dblclick", (event) => {
      if (event.target.closest("button")) return;
      event.preventDefault();
      beginDocEdit(key);
    });
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelDocEdit(key);
      }
    });
    editor.addEventListener("blur", () => {
      if (!editor.hidden) commitDoc(key, editor.value);
    });
  }

  // 字段平时是只读文本，双击才变输入框：回车 / 失焦保存，Esc 取消
  for (const field of drawer.querySelectorAll(".mk-mm-field")) {
    const view = field.querySelector(".mk-mm-field-view");
    const editor = field.querySelector(".mk-mm-field-editor");
    const key = editor.dataset.editor;

    view.addEventListener("dblclick", (event) => {
      if (event.target.closest("button")) return; // 别把复制/打开按钮的连击也算进来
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

  return drawer;
}

function currentModel() {
  return state.models.find((model) => model.id === state.activeId) || null;
}

function setDrawerBusy(kind, message) {
  const model = currentModel();
  if (!model) return;
  if (kind) state.busy.set(model.id, { kind, message });
  else state.busy.delete(model.id);
  renderDrawerStatus();
  renderStatus();
}

function renderDrawerStatus() {
  if (!state.drawer) return;
  const model = currentModel();
  const statusEl = state.drawer.querySelector(".mk-mm-drawer-status");
  const busy = model ? state.busy.get(model.id) : null;
  statusEl.textContent = busy?.message || "";
  statusEl.classList.toggle("is-error", !!busy?.error);

  for (const selector of [
    ".mk-mm-civitai",
    ".mk-mm-civitai-input",
    ".mk-mm-hero-replace",
    ".mk-mm-open-url",
    ".mk-mm-field-editor",
    ".mk-mm-doc-editor",
    ".mk-mm-copy",
  ]) {
    for (const node of state.drawer.querySelectorAll(selector)) {
      node.toggleAttribute("disabled", !!busy);
    }
  }
  const fileInput = state.drawer.querySelector(".mk-mm-file");
  if (fileInput) fileInput.disabled = !!busy;
  state.drawer.querySelector(".mk-mm-hero-replace")?.classList.toggle("is-disabled", !!busy);
}

function setFieldValue(key, text) {
  const node = state.drawer?.querySelector(`[data-field="${key}"]`);
  if (!node) return;
  node.textContent = text || "未填写";
  node.classList.toggle("is-empty", !text);
}

function fillInfoFields(data) {
  setFieldValue("url", data?.url || "");
  setFieldValue("name", data?.name || "");
  setFieldValue("trigger_words", (data?.trigger_words || []).join(", "));
  setFieldValue("base_model", data?.base_model || "");
  fillDocs(data);

  for (const editor of state.drawer?.querySelectorAll(".mk-mm-field-editor") || []) {
    if (editor.hidden) continue;
    editor.hidden = true;
    const view = editor.closest(".mk-mm-field")?.querySelector(".mk-mm-field-view");
    if (view) view.hidden = false;
  }
}

const DOC_EMPTY = {
  usage_tips: "C 站公开接口没有这个字段，双击可以手动填",
  description: "还没有作者说明",
};

function fillDocs(data) {
  for (const doc of state.drawer?.querySelectorAll(".mk-mm-doc") || []) {
    const key = doc.dataset.doc;
    const body = doc.querySelector(".mk-mm-doc-body");
    const editor = doc.querySelector(".mk-mm-doc-editor");
    const hint = doc.querySelector(".mk-mm-doc-hint");
    const text = String(data?.[key] || "").trim();

    body.textContent = text || DOC_EMPTY[key] || "暂无";
    body.classList.toggle("is-empty", !text);
    body.dataset.raw = text;
    if (hint) hint.textContent = text ? `${text.length} 字` : "空";

    if (editor && !editor.hidden) {
      editor.hidden = true;
      body.hidden = !doc.classList.contains("is-open");
    }
  }
}

function toggleDoc(key) {
  const parts = docParts(key);
  if (!parts) return;
  const open = !parts.doc.classList.contains("is-open");
  parts.doc.classList.toggle("is-open", open);
  parts.body.hidden = !open;
  parts.doc.querySelector(".mk-mm-doc-chev").textContent = open ? "▾" : "▸";
  parts.doc.querySelector(".mk-mm-doc-head")?.setAttribute("aria-expanded", String(open));
}

function docParts(key) {
  const doc = state.drawer?.querySelector(`.mk-mm-doc[data-doc="${key}"]`);
  if (!doc) return null;
  return {
    doc,
    body: doc.querySelector(".mk-mm-doc-body"),
    editor: doc.querySelector(".mk-mm-doc-editor"),
  };
}

function beginDocEdit(key) {
  const model = currentModel();
  if (model && state.busy.get(model.id)) return;
  const parts = docParts(key);
  if (!parts) return;

  if (!parts.doc.classList.contains("is-open")) toggleDoc(key);
  parts.editor.value = parts.body.dataset.raw || "";
  parts.editor.hidden = false;
  parts.body.hidden = true;
  parts.editor.focus();
}

function cancelDocEdit(key) {
  const parts = docParts(key);
  if (!parts) return;
  parts.editor.hidden = true;
  parts.body.hidden = !parts.doc.classList.contains("is-open");
}

async function commitDoc(key, value) {
  const parts = docParts(key);
  if (!parts) return;

  const text = String(value || "").trim();
  const previous = String(currentMeta()[key] || "").trim();

  parts.editor.hidden = true;
  parts.body.hidden = !parts.doc.classList.contains("is-open");
  if (text === previous) return;

  await persistMeta({ [key]: text });
}

async function copyDoc(key, button) {
  const parts = docParts(key);
  const text = parts?.body.dataset.raw || "";
  if (!text) return;
  const ok = await copyText(text);
  if (!ok) return;
  button.classList.add("is-copied");
  setTimeout(() => button.classList.remove("is-copied"), 900);
}

function currentMeta() {
  const model = currentModel();
  const cached = model ? state.infoCache.get(model.id) : null;
  return cached?.data || { url: "", name: "", trigger_words: [] };
}

function metaValue(key) {
  const meta = currentMeta();
  if (key === "trigger_words") return (meta.trigger_words || []).join(", ");
  return meta[key] || "";
}

function fieldParts(key) {
  const editor = state.drawer?.querySelector(`[data-editor="${key}"]`);
  if (!editor) return null;
  const field = editor.closest(".mk-mm-field");
  return { editor, view: field?.querySelector(".mk-mm-field-view") };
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

  const value = (raw || "").trim();
  const previous = metaValue(key);
  parts.editor.hidden = true;
  if (parts.view) parts.view.hidden = false;
  if (value === previous) return;

  if (key === "trigger_words") {
    const words = value
      .split(/[,，\n]/)
      .map((word) => word.trim())
      .filter(Boolean);
    setFieldValue(key, words.join(", "));
    await persistMeta({ trigger_words: words });
  } else {
    setFieldValue(key, value);
    await persistMeta({ [key]: value });
  }
}

async function persistMeta(patch) {
  const model = currentModel();
  if (!model) return;

  const base = currentMeta();
  const data = { ...base, ...patch };

  setDrawerBusy("save", "正在保存…");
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
    fillInfoFields(saved);
    refreshBadge(model);

    const note = state.drawer.querySelector(".mk-mm-info-note");
    if (note) note.textContent = "";
    setDrawerBusy("save", "已保存");
    setTimeout(() => setDrawerBusy(null), 1500);
  } catch (error) {
    fillInfoFields(currentMeta()); // 回滚显示
    setDrawerBusy("save", `保存失败：${error.message}`);
    const entry = state.busy.get(model.id);
    if (entry) entry.error = true;
    renderDrawerStatus();
  }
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
  setTimeout(() => button.classList.remove("is-copied"), 900);
}

function describeInfoSource(model, cached) {
  if (cached?.kind === "txt") return "读到的是模型旁的旧 .txt，保存后转成结构化信息";
  if (cached?.loading) return "读取中…";
  if (!model.has_info) return "还没有信息，可以手动填，或点「从 C 站下载信息」";
  return "";
}

function openDrawer(model) {
  state.activeId = model.id;
  const drawer = ensureDrawer();
  state.panel.classList.add("is-detail");

  drawer.querySelector(".mk-mm-drawer-title").textContent = model.name;
  drawer.querySelector('[data-kv="path"]').textContent = model.relative_path || model.full_path || model.file;
  drawer.querySelector('[data-kv="size"]').textContent = formatBytes(model.size);
  drawer.querySelector('[data-kv="type"]').textContent = `${model.model_type_label || model.model_type} · ${CATEGORY_LABELS[model.category] || model.category}`;
  drawer.querySelector('[data-kv="time"]').textContent = formatTime(model.modified);

  renderHero(model);
  renderDrawerStatus();

  const cached = state.infoCache.get(model.id);
  fillInfoFields(cached?.data);
  const note = drawer.querySelector(".mk-mm-info-note");
  if (note) note.textContent = describeInfoSource(model, cached);

  // 高亮当前卡片
  for (const card of state.listEl?.querySelectorAll(".mk-mm-card") || []) {
    card.classList.toggle("is-active", card.dataset.id === model.id);
  }

  if (model.has_info && !cached) loadInfo(model);
}

function renderHero(model, stamp = 0) {
  const hero = state.drawer?.querySelector(".mk-mm-hero");
  if (!hero) return;
  // 只换图，保留右上角的「替换图片」按钮
  hero.querySelector("img")?.remove();
  hero.querySelector(".mk-mm-letter")?.remove();
  hero.classList.toggle("is-empty", !model.has_preview);

  if (model.has_preview) {
    const image = document.createElement("img");
    image.src = fullUrl(model, stamp);
    image.alt = model.name;
    hero.prepend(image);
  } else {
    hero.style.setProperty("--mk-mm-h", String(hashHue(model.id)));
    hero.prepend(el("span", "mk-mm-letter", (model.name[0] || "?").toUpperCase()));
  }
}

function closeDrawer() {
  state.activeId = null;
  state.panel?.classList.remove("is-detail");
  for (const card of state.listEl?.querySelectorAll(".mk-mm-card.is-active") || []) {
    card.classList.remove("is-active");
  }
}

// ── 详情操作 ───────────────────────────────────────────────────────────────

async function loadInfo(model) {
  if (!model.info_url) return;
  const existing = state.infoCache.get(model.id);
  // 用户正在编辑某个字段时不去覆盖
  const editing = !!state.drawer?.querySelector(".mk-mm-field-editor:not([hidden])");
  state.infoCache.set(model.id, { loading: true, kind: existing?.kind, data: existing?.data || null });

  try {
    const response = await api.fetchApi(model.info_url, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    const entry = {
      loading: false,
      kind: payload.kind || "json",
      data: payload.data || null,
      error: false,
    };
    state.infoCache.set(model.id, entry);

    if (state.activeId === model.id && !editing) {
      fillInfoFields(entry.data);
      const note = state.drawer.querySelector(".mk-mm-info-note");
      if (note) note.textContent = describeInfoSource(model, entry);
    }
  } catch (error) {
    state.infoCache.set(model.id, { loading: false, kind: null, data: null, error: true });
    console.error("[MKTheme] 读取模型信息失败", error);
  }
}

async function downloadCivitai() {
  const model = currentModel();
  if (!model || state.busy.get(model.id)) return;

  const input = state.drawer.querySelector(".mk-mm-civitai-input");
  setDrawerBusy("civitai", "正在计算 hash 并请求 C 站…（大模型需要几分钟）");

  try {
    const response = await api.fetchApi(model.civitai_url, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_url_or_id: input.value || "" }),
    });
    const payload = await readPayload(response);
    if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`);

    const data = payload.data || null;
    state.infoCache.set(model.id, {
      loading: false,
      kind: payload.kind || "json",
      data,
      error: false,
    });
    fillInfoFields(data);
    const note = state.drawer.querySelector(".mk-mm-info-note");
    if (note) note.textContent = "";

    model.has_info = true;
    if (payload.info_url) model.info_url = payload.info_url;
    if (payload.preview_url) {
      model.preview_url = payload.preview_url;
      model.has_preview = true;
      renderHero(model, Date.now());
      refreshCardCover(model);
    }
    refreshBadge(model);

    const saved = [payload.saved_info, payload.saved_image].filter(Boolean).join(" · ");
    const extra = payload.image_error ? `（图片失败：${payload.image_error}）` : "";
    setDrawerBusy("civitai", `已保存：${saved || "信息"}${extra}`);
    setTimeout(() => setDrawerBusy(null), 2600);
  } catch (error) {
    setDrawerBusy("civitai", `下载失败：${error.message}`);
    state.busy.get(model.id).error = true;
    renderDrawerStatus();
  }
}

async function uploadPreview(file) {
  const model = currentModel();
  if (!model || state.busy.get(model.id)) return;

  setDrawerBusy("upload", "正在替换预览图…");
  try {
    const form = new FormData();
    form.append("image", file, file.name);
    const response = await api.fetchApi(model.upload_preview_url, { method: "POST", cache: "no-store", body: form });
    const payload = await readPayload(response);
    if (!response.ok) throw new Error(payload.message || `HTTP ${response.status}`);

    if (payload.preview_url) model.preview_url = payload.preview_url;
    model.has_preview = true;
    renderHero(model, Date.now());
    refreshCardCover(model);
    refreshBadge(model);
    setDrawerBusy("upload", `已替换：${payload.saved_image || "预览图"}`);
    setTimeout(() => setDrawerBusy(null), 2200);
  } catch (error) {
    setDrawerBusy("upload", `替换失败：${error.message}`);
    state.busy.get(model.id).error = true;
    renderDrawerStatus();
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

function refreshBadge(model) {
  const card = state.listEl?.querySelector(`.mk-mm-card[data-id="${model.id}"]`);
  if (!card) return;
  const cover = card.querySelector(".mk-mm-cover");
  const badges = cover?.querySelector(".mk-mm-badges");
  if (!badges) return;
  badges.replaceChildren();
  badges.append(model.has_info ? badge("txt") : badge("无 txt", "warn"));
  if (!model.has_preview) badges.append(badge("无图", "warn"));
}

function refreshCardCover(model) {
  const card = state.listEl?.querySelector(`.mk-mm-card[data-id="${model.id}"]`);
  const cover = card?.querySelector(".mk-mm-cover");
  if (!cover) return;
  if (!model.has_preview) return;
  cover.classList.remove("is-empty");
  cover.querySelector(".mk-mm-letter")?.remove();
  let image = cover.querySelector("img");
  if (!image) {
    image = document.createElement("img");
    image.alt = model.name;
    image.loading = "lazy";
    image.decoding = "async";
    cover.prepend(image);
  }
  image.src = thumbUrl(model);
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

function loadIfNeeded() {
  if (!state.models.length && !state.loading) loadModels();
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
      <div class="mk-mm-head-icon">▤</div>
      <div class="mk-mm-head-titles">
        <div class="mk-mm-head-title">模型管理器</div>
        <div class="mk-mm-head-sub"></div>
      </div>
      <div class="mk-mm-head-spacer"></div>
      <input class="mk-mm-search" type="search" placeholder="搜索模型名 / 路径 / 类型" />
      <button class="mk-mm-icon-btn mk-mm-refresh" type="button" title="重新扫描">⟳</button>
      <button class="mk-mm-icon-btn mk-mm-close" type="button" title="关闭">✕</button>
    </header>
    <div class="mk-mm-body">
      <nav class="mk-mm-tree"></nav>
      <section class="mk-mm-main">
        <div class="mk-mm-crumb">
          <span class="mk-mm-crumb-path"></span>
          <span class="mk-mm-crumb-count"></span>
          <div class="mk-mm-seg mk-mm-sort"></div>
        </div>
        <div class="mk-mm-grid"></div>
      </section>
      <div class="mk-mm-scrim"></div>
    </div>
    <footer class="mk-mm-foot">
      <span class="mk-mm-status"></span>
      <span class="mk-mm-foot-spacer"></span>
      <span class="mk-mm-scanned"></span>
      <button class="mk-mm-btn mk-mm-missing" type="button">只看缺失</button>
      <button class="mk-mm-btn is-primary mk-mm-reload" type="button">刷新列表</button>
    </footer>
    <div class="mk-mm-resize" title="拖动调整宽度"></div>
  `;

  backdrop.append(panel);
  document.body.append(backdrop);

  state.root = backdrop;
  state.panel = panel;
  state.listEl = panel.querySelector(".mk-mm-grid");
  state.crumbEl = panel.querySelector(".mk-mm-crumb-path");
  state.countEl = panel.querySelector(".mk-mm-crumb-count");
  state.statusEl = panel.querySelector(".mk-mm-status");
  state.sortBar = panel.querySelector(".mk-mm-sort");
  state.missingBtn = panel.querySelector(".mk-mm-missing");

  for (const sort of SORTS) {
    const button = el("button", `mk-mm-seg-item${sort.id === state.sort ? " is-on" : ""}`, sort.label);
    button.type = "button";
    button.dataset.sort = sort.id;
    button.addEventListener("click", () => setSort(sort.id));
    state.sortBar.append(button);
  }

  panel.querySelector(".mk-mm-close").addEventListener("click", close);
  panel.querySelector(".mk-mm-refresh").addEventListener("click", () => loadModels(true));
  panel.querySelector(".mk-mm-reload").addEventListener("click", () => loadModels(true));
  panel.querySelector(".mk-mm-missing").addEventListener("click", toggleMissing);

  const search = panel.querySelector(".mk-mm-search");
  let searchTimer = 0;
  search.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.search = search.value;
      renderList();
    }, 150);
  });

  backdrop.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
    if (event.target === backdrop) close();
  });

  panel.querySelector(".mk-mm-scrim").addEventListener("click", closeDrawer);

  panel.addEventListener("pointerdown", (event) => event.stopPropagation());
  bindResize(panel.querySelector(".mk-mm-resize"));

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isOpen()) return;
    if (state.panel.classList.contains("is-detail")) closeDrawer();
    else close();
  });

  state.mounted = true;
}

function renderAll() {
  if (!state.panel) return;
  renderTree(state.panel.querySelector(".mk-mm-tree"));
  const sub = state.panel.querySelector(".mk-mm-head-sub");
  const totalSize = state.models.reduce((sum, model) => sum + (model.size || 0), 0);
  sub.textContent = state.models.length
    ? `${state.models.length} 个模型 · ${formatBytes(totalSize)}`
    : state.loading
      ? "正在读取…"
      : "没有找到模型";
  state.panel.querySelector(".mk-mm-scanned").textContent = state.scannedAt ? `上次扫描 ${formatClock(state.scannedAt)}` : "";
  state.missingBtn.classList.toggle("is-on", state.missingOnly);
  renderList();
}

function bindResize(handle) {
  if (!handle) return;
  let start = null;

  handle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = state.panel.getBoundingClientRect();
    // 居中布局下拖右侧边缘：先固定左边界，再按位移改宽度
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
    // 恢复居中布局，避免换窗口大小后位置漂移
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
  state.panel.querySelector(".mk-mm-search")?.focus({ preventScroll: true });
}

function close() {
  if (!state.root) return;
  closeDrawer();
  state.root.classList.remove("is-open");
}

window.MKThemeModelManager = { open, close, isOpen };

console.log("[MKTheme] 模型管理器面板已加载", MODELS_ENDPOINT, app ? "" : "");
