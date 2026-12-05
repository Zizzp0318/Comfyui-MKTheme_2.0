# Comfyui-MKTheme_2.0

MK 主题 2.0：ComfyUI 前端扩展（不含节点）。目前有两块功能：

1. **Run 栏节点工具**：Run 栏上一颗 MK 按钮，悬停出菜单，复制/粘贴节点尺寸。
2. **模型管理器**：左侧栏新增「模型管理」页，浏览本地模型、读写同名 `.txt` 信息、替换预览图、从 C 站（Civitai）下载模型信息与首图。

## 一、Run 栏节点工具

鼠标移到 Run 栏的 **MK** 按钮 → 下拉菜单：

| 菜单项 | 行为 | 菜单右侧提示 |
| --- | --- | --- |
| 复制节点尺寸 | 取**当前选中节点里第一个**的尺寸，存到 `localStorage`（键 `MKTheme.NodeSize`） | 当前选中尺寸 |
| 粘贴节点尺寸 | 把存下来的尺寸套到**所有选中节点**上 | 已复制的尺寸 |

- 没选中节点时「复制」置灰；没复制过或没选中时「粘贴」置灰。
- **点一下按钮**把菜单钉住，再点一次或点空白处收起。
- 复制/粘贴后有 1.7 秒小气泡反馈；尺寸持久化，刷新页面后仍可粘贴。

## 二、模型管理器

左侧栏 →「模型管理」（`pi-database` 图标）。数据全部来自后端 `model_manager.py`：

- 扫描 `models` 目录（含 `extra_model_paths.yaml` 登记的路径），按「主模型 / LoRA / 其它」分类，
  再按 `模型目录 / 子目录` 分层浏览，支持搜索与逐层面包屑。
- 展开单个模型：读同名的 `.txt`（有就显示、可编辑保存）；没有 `.txt` 也能直接写内容保存。
- 预览图：显示 `<模型名>.png/.jpg/.webp`（也认 `preview/` 子目录和 `.preview` 后缀），悬停放大；可上传替换。
- **从 C 站下载模型信息**：按文件 SHA256（含 safetensors 的 `sshs_model_hash` 等元数据、旧版 8 位 hash）查询 Civitai，
  自动写入同名 `.txt` 并下载版本首图；hash 匹配不上时可填 Civitai 模型页 URL 或 ID 手动绑定。
  C 站接口有镜像回退：`civitai.com` → `civitai.work` → `civitai.top` → `civitai.red`。

路由前缀是 `/mk-theme-2/model-manager/*`（旧插件用的是 `/mk-theme/*`），所以新旧两个插件可以共存于同一套 ComfyUI。

```text
GET  /mk-theme-2/model-manager/models                 模型清单
GET  /mk-theme-2/model-manager/preview/{token}        预览图
GET  /mk-theme-2/model-manager/info/{token}           读取同名 .txt
POST /mk-theme-2/model-manager/save-info/{token}      写入同名 .txt
POST /mk-theme-2/model-manager/upload-preview/{token} 上传替换预览图
POST /mk-theme-2/model-manager/civitai/{token}        抓取 C 站信息（可带 model_url_or_id）
```

`token` 是模型/图片绝对路径的 URL-safe base64，后端会校验路径必须落在 models 目录内，避免越权读文件。

## 文件结构

```
Comfyui-MKTheme_2.0/
├─ __init__.py                     # 声明 WEB_DIRECTORY，并注册模型管理器路由
├─ model_manager.py                # 模型管理器后端（扫描/读写/Civitai）
├─ pyproject.toml
├─ README.md
└─ web/js/
   ├─ mk_runbar_button.js          # Run 栏按钮 + 下拉菜单
   └─ model_manager_sidebar.js     # 模型管理器侧栏 UI
```

> `web/` 下的 `.js` 会被 ComfyUI 递归扫描并作为扩展模块注入，所以文件都放在 `web/js/` 也没有问题（注意 import 要用绝对路径 `"/scripts/app.js"` 或 `window.comfyAPI`，不能再按旧插件的相对层级写）。

## 加新菜单项（Run 栏）

在 `ensureMenu()` 的 `menu.innerHTML` 里加一行按钮：

```html
<button class="mk-menu-item" type="button" role="menuitem" data-action="copy-color">
  <span class="mk-menu-label">复制节点颜色</span>
  <span class="mk-menu-hint" data-hint="copy-color"></span>
</button>
```

然后在 `ensureMenu()` 的 click 处理里加分支，最后在 `refreshMenu()` 里更新 `disabled` 和 `data-hint`：

```js
if (item.dataset.action === "copy") copyNodeSize();
else if (item.dataset.action === "paste") pasteNodeSize();
else if (item.dataset.action === "copy-color") copyNodeColor();
```

参考旧版实现：`D:\Comfyui_MK\ComfyUI\custom_nodes\Comfyui-MK-Theme\js\floating_icon.js`（含复制/粘贴颜色与取色器）。

## 两种放置位置（Run 栏按钮）

Run 栏不是独立窗口，而是 `TopMenuSection.vue` 里的一整块 `floating-panel`，内部顺序：

```
[ActionBarButtons]  [legacy 容器]  [ComfyActionbar: ⠿ 次数 ▶运行 ✕ 队列]  [头像]
       ↑ 官方扩展按钮位（截图里「翻译开启」就在这）
```

- **`"actionbar"`（默认，推荐）** —— 走官方扩展字段 `actionBarButtons`，按钮落在整块面板最左侧。Vue 重渲染不会冲掉。若 3 秒内没找到按钮，会自动退回 DOM 注入。
- **`"runbar"`** —— DOM 注入到 Run 组左侧（紧贴 `⠿` 手柄）；靠 `MutationObserver` 保证重渲染后补回。

## 开关

设置里搜「MKTheme」可以关掉 Run 栏按钮（`MKTheme.ShowRunBarButton`）。模型管理器侧栏没有单独开关，注册到侧栏后由侧栏自身的显示/隐藏控制。

## 关于图标

三方扩展**不能**直接用核心那种 `icon-[lucide--megaphone]` 类——Tailwind 只在构建期生成已知类名的 CSS，运行时拼的类名没有样式。
所以 Run 栏图标用内联 SVG 做 `mask-image`，颜色跟随 `currentColor`。想换图标替换文件里的 `ICON_SVG` 路径即可（可从 https://lucide.dev 拷 path）。
模型管理器沿用 ComfyUI 自带的 PrimeIcons（`pi pi-database`、`pi pi-refresh` 等）。

## 调试

1. 改 JS 后浏览器 **Ctrl+F5** 即可，不用重启后端；新增文件首次才需要重启 ComfyUI。
2. 控制台应有 `[MKTheme] Run 栏节点工具已加载（placement: actionbar）`；后端启动日志应有
   `[Comfyui-MKTheme_2.0] Model manager routes registered` 和 `... Loaded: Run bar node tools + model manager`。
3. 侧栏没出现「模型管理」：查控制台是否报 `未找到侧栏注册接口`；1.59.x 的接口是
   `app.extensionManager.sidebarTab.registerSidebarTab`（旧版为 `app.extensionManager.registerSidebarTab`，代码里两种都试）。
4. 模型列表为空：`curl http://127.0.0.1:8188/mk-theme-2/model-manager/models` 看返回；确认 `models` 目录里有
   `.safetensors/.ckpt/.pt/.pth/.bin/.gguf/.onnx/.engine/.sft` 文件（`custom_nodes` 里的文件会被跳过）。
5. C 站信息下载失败：报错会带上已尝试的镜像与状态码；hash 查不到时填模型页 URL 或 ID 重试。
