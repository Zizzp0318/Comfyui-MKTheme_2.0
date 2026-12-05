/**
 * MKTheme · Run 栏按钮 + 节点工具菜单
 * ---------------------------------------------------------------------------
 * 背景（ComfyUI 前端 1.59.x）：
 *   Run 栏不是独立窗口，而是 TopMenuSection.vue 里的一整块 floating-panel，
 *   内部顺序为：
 *       [ActionBarButtons] [legacy 容器] [ComfyActionbar: ⠿ 次数 ▶运行 ✕ 队列]
 *   其中 ActionBarButtons 就是官方的扩展按钮位（截图里「翻译开启」占的就是它），
 *   由扩展对象的 actionBarButtons 字段驱动，最稳，推荐用这个。
 *
 * 当前功能（第一版）：
 *   鼠标移到 MK 按钮上 → 弹出下拉菜单 → 复制节点尺寸 / 粘贴节点尺寸
 *   · 复制：取当前选中节点里第一个的尺寸，存到 localStorage
 *   · 粘贴：把存下来的尺寸套用到所有选中节点
 *   · 点按钮 = 把菜单钉住，再点一次 / 点空白处收起（不想悬停时用）
 * ---------------------------------------------------------------------------
 */

// 前端把核心模块挂在 window.comfyAPI 上；用绝对路径兜底，避免依赖本文件的目录深度
const MODULE = window.comfyAPI?.app ?? (await import("/scripts/app.js"));
const app = MODULE.app;

const EXT_NAME = "MKTheme.RunBarButton";
const SETTING_ID = "MKTheme.ShowRunBarButton";
const SIZE_KEY = "MKTheme.NodeSize";
const MENU_WIDTH = 214;

// ═══ 改这里 ════════════════════════════════════════════════════════════════
const PLACEMENT = "actionbar"; // "actionbar"(官方扩展位) | "runbar"(注入进 Run 组)

const BUTTON = {
  label: "MK", // 按钮文字（窄屏时原生按钮只留图标）
  icon: "mk-runbar-icon", // 图形由 CSS mask 提供，置空则只显示文字
  class: "mk-runbar-btn",
  // 原生 tooltip 会和悬停菜单打架，所以这里不设；提示交给菜单本身
  onClick: (event) => toggleMenu(event?.currentTarget),
};
// ═══════════════════════════════════════════════════════════════════════════

const state = {
  copiedSize: readStoredSize(),
  menu: null,
  toast: null,
  panel: null,
  pinned: false,
  openTimer: 0,
  closeTimer: 0,
  toastTimer: 0,
};

// ── 图标：三方扩展不能直接用 icon-[lucide--xxx]（Tailwind 只在构建期生成
//    已知类名的 CSS），所以这里用一条 SVG 做 CSS mask，颜色跟随文字色。
const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
  'stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936' +
  "A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937" +
  "l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135" +
  'a.5.5 0 0 1-.962 0z"/></svg>';

const ICON_URL = `url("data:image/svg+xml,${encodeURIComponent(ICON_SVG)}")`;

// 菜单 / 面板里的小图标：同一套 SVG mask 思路，颜色跟随 currentColor
function maskIcon(body) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
    'stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    body +
    "</svg>";
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

const ICON_DB_URL = maskIcon(
  '<ellipse cx="12" cy="5" rx="9" ry="3"/>' +
    '<path d="M3 5v14a9 3 0 0 0 18 0V5"/>' +
    '<path d="M3 12a9 3 0 0 0 18 0"/>',
);
const ICON_COPY_URL = maskIcon(
  '<rect width="14" height="14" x="8" y="8" rx="2"/>' +
    '<path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
);
const ICON_PASTE_URL = maskIcon(
  '<rect width="8" height="4" x="8" y="2" rx="1"/>' +
    '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
);
const ICON_CLOSE_URL = maskIcon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');

// ── 样式 ───────────────────────────────────────────────────────────────────

function injectStyles() {
  if (document.getElementById("mk-runbar-style")) return;

  const style = document.createElement("style");
  style.id = "mk-runbar-style";
  style.textContent = `
/* 图标：mask 让图形颜色始终等于 currentColor，亮暗主题都不用改 */
.mk-runbar-icon {
  display: inline-block;
  flex: none;
  width: 16px;
  height: 16px;
  background-color: currentColor;
  -webkit-mask-image: ${ICON_URL};
  mask-image: ${ICON_URL};
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
}

/* 原生扩展位只需要一点点 hover 反馈，其余交给 ComfyUI 的 Button 组件 */
.mk-runbar-btn:hover {
  color: var(--mk-runbar-accent, #6cb6ff);
}

/* DOM 注入模式下自己画的按钮，尽量贴近 Run 栏原生样式 */
.mk-runbar-dom {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--fg-color, #d9d9d9);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.mk-runbar-dom:hover {
  background-color: color-mix(in srgb, currentColor 12%, transparent);
}
.mk-runbar-dom[aria-expanded="true"] {
  background-color: color-mix(in srgb, currentColor 14%, transparent);
}

/* ── 下拉菜单：挂在 body 上做 fixed 定位，不会被 Run 栏的 overflow 裁掉 ── */
.mk-menu {
  position: fixed;
  z-index: 10050;
  width: ${MENU_WIDTH}px;
  padding: 5px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 10px;
  background: var(--comfy-menu-bg, #202226);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38);
  color: var(--fg-color, #e6e6e6);
  font: 400 12px/1.4 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0;
  user-select: none;
  opacity: 0;
  pointer-events: none;
  transform: translateY(-4px) scale(0.99);
  transform-origin: top center;
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.mk-menu.is-open {
  opacity: 1;
  pointer-events: auto;
  transform: none;
}

.mk-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.mk-menu-item:hover:not(:disabled) {
  background: color-mix(in srgb, currentColor 11%, transparent);
}
.mk-menu-item:disabled {
  cursor: default;
  opacity: 0.42;
}
.mk-menu-label {
  flex: 1 1 auto;
  min-width: 0;
  white-space: nowrap;
}
.mk-menu-hint {
  flex: none;
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.mk-menu-note {
  padding: 4px 9px 2px;
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
  line-height: 1.35;
}
.mk-menu-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border-color, rgba(255, 255, 255, 0.12));
}

/* ── 操作反馈小气泡 ── */
.mk-toast {
  position: fixed;
  z-index: 10060;
  padding: 5px 10px;
  border: 1px solid var(--border-color, rgba(255, 255, 255, 0.14));
  border-radius: 8px;
  background: var(--comfy-menu-bg, #202226);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.32);
  color: var(--fg-color, #e6e6e6);
  font: 400 12px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  transform: translateY(-3px);
  transition: opacity 0.16s ease, transform 0.16s ease;
}
.mk-toast.is-open {
  opacity: 1;
  transform: none;
}

/* ── 小图标（mask 上色，跟随 currentColor / 主题） ── */
.mk-icon-db,
.mk-icon-copy,
.mk-icon-paste,
.mk-icon-close {
  display: inline-block;
  flex: none;
  background-color: currentColor;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}
.mk-icon-db {
  -webkit-mask-image: ${ICON_DB_URL};
  mask-image: ${ICON_DB_URL};
}
.mk-icon-copy {
  -webkit-mask-image: ${ICON_COPY_URL};
  mask-image: ${ICON_COPY_URL};
}
.mk-icon-paste {
  -webkit-mask-image: ${ICON_PASTE_URL};
  mask-image: ${ICON_PASTE_URL};
}
.mk-icon-close {
  -webkit-mask-image: ${ICON_CLOSE_URL};
  mask-image: ${ICON_CLOSE_URL};
}
.mk-menu-icon {
  width: 14px;
  height: 14px;
  opacity: 0.72;
}
.mk-menu-item:hover:not(:disabled) .mk-menu-icon {
  opacity: 0.95;
}

/* ── 模型管理器面板（当前为占位壳） ── */
.mk-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 10070;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4vh 2vw;
  background: rgba(8, 9, 11, 0.52);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;
}
.mk-modal-backdrop.is-open {
  opacity: 1;
  pointer-events: auto;
}

.mk-modal {
  width: min(1080px, 94vw);
  height: min(720px, 86vh);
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
.mk-modal-backdrop.is-open .mk-modal {
  transform: none;
}

.mk-modal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
}
.mk-modal-icon {
  width: 18px;
  height: 18px;
  opacity: 0.85;
}
.mk-modal-titles {
  flex: 1 1 auto;
  min-width: 0;
  display: grid;
  gap: 1px;
}
.mk-modal-title {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.3;
}
.mk-modal-sub {
  margin: 0;
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}
.mk-modal-close {
  flex: none;
  width: 26px;
  height: 26px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  transition: background-color 0.15s ease;
}
.mk-modal-close:hover {
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.mk-modal-close i {
  width: 14px;
  height: 14px;
}

.mk-modal-body {
  min-height: 0;
  padding: 14px;
  overflow: auto;
  display: grid;
}
.mk-modal-placeholder {
  place-self: center;
  display: grid;
  justify-items: center;
  gap: 8px;
  text-align: center;
}
.mk-placeholder-icon {
  width: 34px;
  height: 34px;
  opacity: 0.42;
}
.mk-placeholder-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--fg-color, #e6e6e6);
}
.mk-placeholder-note {
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}

.mk-modal-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  border-top: 1px solid var(--border-color, rgba(255, 255, 255, 0.1));
  color: var(--descrip-text, #8a8f98);
  font-size: 11px;
}
`;
  document.head.append(style);
}

function isEnabled() {
  try {
    const v = app.ui?.settings?.getSettingValue?.(SETTING_ID);
    return v === undefined ? true : Boolean(v);
  } catch {
    return true;
  }
}

// ── 节点尺寸读写 ────────────────────────────────────────────────────────────

function normalizeSize(size) {
  const w = Number(size?.[0]);
  const h = Number(size?.[1]);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
}

function readStoredSize() {
  try {
    return normalizeSize(JSON.parse(localStorage.getItem(SIZE_KEY)));
  } catch {
    return null;
  }
}

function saveStoredSize(size) {
  try {
    localStorage.setItem(SIZE_KEY, JSON.stringify(size));
  } catch {
    // 隐私模式下写不进去，也不影响当前会话继续用
  }
}

function selectedNodes() {
  const selected = app.canvas?.selected_nodes;
  if (!selected) return [];
  return Object.values(selected).filter((node) => node && normalizeSize(node?.size));
}

function sizeText(size) {
  return `${size.w} × ${size.h}`;
}

function markCanvasDirty() {
  const canvas = app.canvas;
  if (typeof canvas?.setDirty === "function") canvas.setDirty(true, true);
  else if (typeof canvas?.setDirtyCanvas === "function") canvas.setDirtyCanvas(true, true);
  else if (typeof app.graph?.setDirtyCanvas === "function") app.graph.setDirtyCanvas(true, true);
}

function applySizeToNode(node, size) {
  if (typeof node.setSize === "function") node.setSize([size.w, size.h]);
  else if (Array.isArray(node.size)) {
    node.size[0] = size.w;
    node.size[1] = size.h;
  } else node.size = [size.w, size.h];
}

function copyNodeSize() {
  const node = selectedNodes()[0];
  const size = normalizeSize(node?.size);
  if (!size) {
    toast("请先在画布上选中节点");
    return;
  }
  state.copiedSize = size;
  saveStoredSize(size);
  toast(`已复制尺寸 ${sizeText(size)}`);
  refreshMenu();
}

function pasteNodeSize() {
  const size = state.copiedSize;
  if (!size) {
    toast("还没有复制过尺寸");
    return;
  }
  const nodes = selectedNodes();
  if (nodes.length === 0) {
    toast("请先在画布上选中节点");
    return;
  }
  for (const node of nodes) applySizeToNode(node, size);
  markCanvasDirty();
  toast(`已粘贴 ${sizeText(size)} → ${nodes.length} 个节点`);
  refreshMenu();
}

// ── 下拉菜单 ───────────────────────────────────────────────────────────────

function getButtonEl() {
  return document.querySelector(".mk-runbar-btn");
}

function isMenuOpen() {
  return !!state.menu?.classList.contains("is-open");
}

function ensureMenu() {
  if (state.menu?.isConnected) return state.menu;

  const menu = document.createElement("div");
  menu.className = "mk-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "MK 节点工具");
  menu.innerHTML = `
    <button class="mk-menu-item" type="button" role="menuitem" data-action="model-manager">
      <i class="mk-menu-icon mk-icon-db"></i>
      <span class="mk-menu-label">模型管理器</span>
      <span class="mk-menu-hint">待接入</span>
    </button>
    <div class="mk-menu-sep"></div>
    <button class="mk-menu-item" type="button" role="menuitem" data-action="copy">
      <i class="mk-menu-icon mk-icon-copy"></i>
      <span class="mk-menu-label">复制节点尺寸</span>
      <span class="mk-menu-hint" data-hint="copy"></span>
    </button>
    <button class="mk-menu-item" type="button" role="menuitem" data-action="paste">
      <i class="mk-menu-icon mk-icon-paste"></i>
      <span class="mk-menu-label">粘贴节点尺寸</span>
      <span class="mk-menu-hint" data-hint="paste"></span>
    </button>
    <div class="mk-menu-sep"></div>
    <div class="mk-menu-note">选中节点后可复制；粘贴会套用到全部选中项</div>
  `;

  // 别让菜单上的点击/拖拽漏到画布上
  menu.addEventListener("pointerdown", (e) => e.stopPropagation(), true);
  menu.addEventListener("click", (e) => {
    const item = e.target.closest(".mk-menu-item");
    if (!item || item.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    const action = item.dataset.action;
    if (action === "model-manager") openModelManagerPanel();
    else if (action === "copy") copyNodeSize();
    else pasteNodeSize();
  });

  document.body.append(menu);
  state.menu = menu;
  return menu;
}

function refreshMenu() {
  const menu = state.menu;
  if (!menu) return;

  const nodes = selectedNodes();
  const selectionSize = normalizeSize(nodes[0]?.size);
  const stored = state.copiedSize;

  menu.querySelector('[data-action="copy"]').disabled = !selectionSize;
  menu.querySelector('[data-action="paste"]').disabled = !stored || nodes.length === 0;

  menu.querySelector('[data-hint="copy"]').textContent = selectionSize ? sizeText(selectionSize) : "未选中";
  menu.querySelector('[data-hint="paste"]').textContent = stored ? sizeText(stored) : "未复制";
}

function positionMenu() {
  const menu = state.menu;
  const button = getButtonEl();
  if (!menu || !button) return;

  const rect = button.getBoundingClientRect();
  const width = menu.offsetWidth || MENU_WIDTH;
  const height = menu.offsetHeight || 0;

  let left = Math.min(rect.left, window.innerWidth - width - 8);
  left = Math.max(8, left);

  let top = rect.bottom + 8;
  if (height && top + height > window.innerHeight - 8) {
    top = Math.max(8, rect.top - height - 8);
  }

  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function openMenu() {
  if (!isEnabled()) return;
  const menu = ensureMenu();
  window.clearTimeout(state.openTimer);
  window.clearTimeout(state.closeTimer);
  refreshMenu();
  menu.classList.add("is-open");
  positionMenu(); // 先展开再量高度，位置才准
  getButtonEl()?.setAttribute("aria-expanded", "true");
}

function closeMenu() {
  window.clearTimeout(state.openTimer);
  window.clearTimeout(state.closeTimer);
  state.pinned = false;
  if (!state.menu) return;
  state.menu.classList.remove("is-open");
  getButtonEl()?.setAttribute("aria-expanded", "false");
}

// 悬停加 140ms 延迟：鼠标只是路过时不会闪出菜单
function scheduleOpen() {
  if (isMenuOpen()) {
    window.clearTimeout(state.closeTimer);
    return;
  }
  window.clearTimeout(state.openTimer);
  state.openTimer = window.setTimeout(openMenu, 140);
}

function scheduleClose() {
  if (state.pinned) return;
  window.clearTimeout(state.openTimer);
  window.clearTimeout(state.closeTimer);
  state.closeTimer = window.setTimeout(closeMenu, 180);
}

function toggleMenu(anchor) {
  if (isMenuOpen()) {
    closeMenu();
    return;
  }
  state.pinned = true;
  openMenu();
  // 原生按钮是 Vue 渲染的，万一事件链上拿不到，退回按类名定位
  if (anchor?.getBoundingClientRect) positionMenu();
}

// ── 模型管理器面板（占位壳，内容后续接） ───────────────────────────────────

function ensureModelManagerPanel() {
  if (state.panel?.isConnected) return state.panel;

  const backdrop = document.createElement("div");
  backdrop.className = "mk-modal-backdrop";
  backdrop.innerHTML = `
    <section class="mk-modal" role="dialog" aria-modal="true" aria-labelledby="mk-mm-title">
      <header class="mk-modal-head">
        <i class="mk-modal-icon mk-icon-db" aria-hidden="true"></i>
        <div class="mk-modal-titles">
          <h2 class="mk-modal-title" id="mk-mm-title">模型管理器</h2>
          <p class="mk-modal-sub">界面占位 · 内容待接入</p>
        </div>
        <button class="mk-modal-close" type="button" aria-label="关闭">
          <i class="mk-modal-close-icon mk-icon-close" aria-hidden="true"></i>
        </button>
      </header>
      <div class="mk-modal-body">
        <div class="mk-modal-placeholder">
          <i class="mk-placeholder-icon mk-icon-db" aria-hidden="true"></i>
          <p class="mk-placeholder-title">这里之后放模型列表</p>
          <span class="mk-placeholder-note">目录树 · 预览图 · 同名 .txt · C 站信息</span>
        </div>
      </div>
      <footer class="mk-modal-foot">
        <span>占位版本，先把壳子定下来</span>
        <span>Esc 关闭</span>
      </footer>
    </section>
  `;

  // 面板内的点击/滚轮不要漏到画布；点背景关闭
  backdrop.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    if (e.target === backdrop) closeModelManagerPanel();
  });

  document.body.append(backdrop);
  state.panel = backdrop;
  return backdrop;
}

function isPanelOpen() {
  return !!state.panel?.classList.contains("is-open");
}

function openModelManagerPanel() {
  closeMenu();
  const backdrop = ensureModelManagerPanel();
  if (isPanelOpen()) return;
  backdrop.classList.add("is-open");
  backdrop.querySelector(".mk-modal-close")?.focus?.();
}

function closeModelManagerPanel() {
  if (!state.panel) return;
  state.panel.classList.remove("is-open");
  getButtonEl()?.focus?.();
}

// ── 操作反馈 ───────────────────────────────────────────────────────────────

function toast(text) {
  if (!state.toast?.isConnected) {
    const el = document.createElement("div");
    el.className = "mk-toast";
    document.body.append(el);
    state.toast = el;
  }

  const el = state.toast;
  el.textContent = text;
  el.classList.add("is-open");

  const button = getButtonEl();
  if (button) {
    const rect = button.getBoundingClientRect();
    const width = el.offsetWidth;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(rect.bottom + 10)}px`;
  }

  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => el.classList.remove("is-open"), 1700);
}

// ── 事件绑定：文档级委托，Vue 重渲染换掉按钮也不用重新绑 ───────────────────

function isInsideTools(el) {
  return !!el?.closest?.(".mk-runbar-btn, .mk-menu");
}

function bindHover() {
  document.addEventListener(
    "pointerover",
    (e) => {
      if (!isInsideTools(e.target)) return;
      if (e.target.closest(".mk-runbar-btn")) scheduleOpen();
      else window.clearTimeout(state.closeTimer);
    },
    true,
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      if (!isInsideTools(e.target)) return;
      if (isInsideTools(e.relatedTarget)) return; // 还在按钮/菜单之间移动
      scheduleClose();
    },
    true,
  );

  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!isMenuOpen()) return;
      if (isInsideTools(e.target)) return;
      closeMenu();
    },
    true,
  );

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (isPanelOpen()) {
      closeModelManagerPanel();
      return;
    }
    if (isMenuOpen()) closeMenu();
  });

  const reposition = () => {
    if (isMenuOpen()) positionMenu();
  };
  window.addEventListener("resize", reposition);
  window.addEventListener("scroll", reposition, true);
}

// ── DOM 注入模式（PLACEMENT = "runbar"，或原生扩展位没渲染出来时兜底） ─────

function createDomButton() {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `${BUTTON.class} mk-runbar-dom`;
  btn.dataset.mkRunbar = "1";
  btn.setAttribute("aria-haspopup", "menu");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-label", "MK 节点工具");

  if (BUTTON.icon) {
    const icon = document.createElement("i");
    icon.className = BUTTON.icon;
    btn.append(icon);
  }
  if (BUTTON.label) {
    const text = document.createElement("span");
    text.textContent = BUTTON.label;
    btn.append(text);
  }

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    BUTTON.onClick(e);
  });
  return btn;
}

function mountDomButton() {
  if (!isEnabled()) return;
  if (getButtonEl()) return; // 已经在位

  const btn = createDomButton();
  const panel = document.querySelector('[data-testid="actionbar-panel"]');

  // ComfyActionbar 的根节点就是 panel 的父元素，插到它前面 = 紧贴 ⠿ 左侧
  if (panel?.parentElement) {
    panel.parentElement.insertAdjacentElement("beforebegin", btn);
    return;
  }

  // 兜底：Run 栏还没渲染出来时先挂在面板最右侧，等下次 mutation 再挪
  document.querySelector('[data-testid="action-bar-card"] .actionbar-container')?.append(btn);
}

function removeDomButton() {
  document.querySelectorAll("[data-mk-runbar]").forEach((el) => el.remove());
  closeMenu();
}

function startDomMode() {
  mountDomButton();
  // Vue 重渲染会把这颗外来节点冲掉，用 observer 补回来；回调本身很便宜
  const observer = new MutationObserver(() => mountDomButton());
  observer.observe(document.body, { childList: true, subtree: true });
}

// ── 注册 ────────────────────────────────────────────────────────────────────

app.registerExtension({
  name: EXT_NAME,

  // 官方扩展位：只在 actionbar 模式且开关打开时返回按钮
  get actionBarButtons() {
    if (PLACEMENT !== "actionbar" || !isEnabled()) return [];
    return [BUTTON];
  },

  async setup() {
    injectStyles();
    bindHover();

    // 设置项失败不影响按钮本身，整体兜一层
    try {
      app.ui?.settings?.addSetting?.({
        id: SETTING_ID,
        name: "MKTheme：在 Run 栏显示节点工具按钮",
        type: "boolean",
        defaultValue: true,
        onChange: (value) => {
          if (!value) {
            removeDomButton();
            closeMenu();
            return;
          }
          if (PLACEMENT === "runbar") mountDomButton();
        },
      });
    } catch (err) {
      console.warn("[MKTheme] 注册设置项失败，按钮仍可用", err);
    }

    if (PLACEMENT === "runbar") {
      startDomMode();
    } else {
      // 保险：原生扩展位没渲染出来（版本差异/布局模式）时自动退回 DOM 注入
      window.setTimeout(() => {
        if (getButtonEl()) return;
        console.warn("[MKTheme] 未找到原生扩展位，改用 DOM 注入");
        startDomMode();
      }, 3000);
    }

    console.log(`[MKTheme] Run 栏节点工具已加载（placement: ${PLACEMENT}）`);
  },
});
