# Comfyui-MKTheme_2.0

MK 主题 2.0：ComfyUI 前端扩展（不含节点）。目前两块功能：

1. **Run 栏节点工具**：Run 栏上一颗 MK 按钮，悬停出菜单：模型管理器 / 复制节点尺寸 / 粘贴节点尺寸。
2. **模型管理器**：从左栏进入改为「Run 栏菜单 → 居中面板」，左目录树 + 右模型网格 + 详情抽屉。

## 一、Run 栏节点工具

鼠标移到 Run 栏的 **MK** 按钮 → 下拉菜单：

| 菜单项 | 行为 | 菜单右侧提示 |
| --- | --- | --- |
| 模型管理器 | 打开模型管理器面板 | — |
| 复制节点尺寸 | 取**当前选中节点里第一个**的尺寸，存到 `localStorage`（键 `MKTheme.NodeSize`） | 当前选中尺寸 |
| 粘贴节点尺寸 | 把存下来的尺寸套到**所有选中节点**上 | 已复制的尺寸 |

- 没选中节点时「复制」置灰；没复制过或没选中时「粘贴」置灰。
- **点一下按钮**把菜单钉住，再点一次或点空白处收起。
- 复制/粘贴后有 1.7 秒小气泡反馈；尺寸持久化，刷新页面后仍可粘贴。

## 二、模型管理器

鼠标移到 Run 栏 MK 按钮 → 菜单最上面的「模型管理器」→ 弹出居中面板（实现见 `web/js/model_manager_panel.js`）。

**布局**：顶栏（搜索 / 刷新 / 关闭）＋ 左目录树 ＋ 右模型网格 ＋ 底栏；点卡片从右侧滑出 400px 详情抽屉，
目录树不动、只压暗网格，点抽屉外的空白处就收起。

- **左树**：库 → 分类（主模型 / LoRA / 其它）→ 目录 → 子目录，每级带数量；折叠状态记在 `localStorage`。
- **右网格**：`auto-fill minmax(172px,1fr)`，**1:1 封面**；卡片标题优先用信息里的 **`name`（C 站 / 备注里的名称）**，没有则回退文件名，最多两行；副标题是 大小 · 类型；无预览用虚线占位面，缺信息时出灰角标。
- **排序**：名称 / 大小 / 时间；底栏「只看缺失」一键筛出缺信息或缺图的模型。
- **详情抽屉**：**1:1 大图**（右上角「替换图片」按钮，上传即替换；点图不放大）、规格表（路径 / 大小 / 类型 / 修改 / 分类）；
  字段顺序：网页地址 / 名称 / 基础模型 / 模型权重 / 触发词，默认只读，**双击才变输入框**
  （回车或失焦保存、Esc 取消），每行右侧有复制图标；触发词下面是「备注」折叠块（自己写，双击正文编辑），
  最后是 Civitai URL/ID 输入框和「从 C 站下载信息」。
- **图片不裁切**：封面与详情图都用 1:1 画框 + `object-fit: contain`，横图竖图都完整显示，不足处留黑边；
  两处读的是同一张 512px 缩略图。
- **面板可拖宽**：拖右边缘调宽，宽度记在 `localStorage`（最小 880）。
- `Esc` 先关抽屉、再关面板。

### 数据存放位置（重要）

预览图和 C 站下载的信息**只存在插件数据目录**，模型旁边的东西既不读也不写：

```text
<ComfyUI>/user/default/MKTheme_2.0/
├─ thumbs/<model_id>.jpg         # 唯一的图：长边 512px JPEG（网格与详情共用）
├─ info/<model_id>.json          # 结构化信息（见下）
└─ cache/                        # 上传/下载时的临时文件，可随时清
```

`info/<id>.json` 只存真正有用的三件事，外加少量辅助字段：

```json
{
  "url": "https://civitai.red/models/1318945?modelVersionId=3218603",
  "name": "One Obsession v24",
  "trigger_words": ["one obsession", "1girl"],
  "base_model": "SDXL 1.0",
  "weight": "Suggested Strength: 0.5-0.7",
  "notes": "自己写的备注（可空）",
  "model_id": 1318945,
  "version_id": 3218603,
  "source": "civitai",
  "updated_at": 1796476432
}
```

- **`url`**：C 站模型页的精确地址（带 `modelVersionId`，点「打开」直接跳转）
- **`name`**：模型 / LoRA 名字
- **`trigger_words`**：触发词数组，界面里按逗号分隔编辑

`model_id` = 模型绝对路径的 sha256 前 16 位。这样升级/重装插件、换 `custom_nodes` 目录都不丢数据。

图片**只有一个文件** `thumbs/<id>.jpg`：上传或从 C 站下载时缩到长边 512px、JPEG q82（约 25–55 KB），
原图不落盘，也不再额外生成第二份缩略图——网格和详情页读的都是它。
下载时优先向 CDN 要 `width=1024` 的小图，失败才退回原图。

**只认这一套**：`info/<id>.json` + `thumbs/<id>.jpg`。模型旁边的同名 `.txt`、同名图片、
`preview/` 子目录都不再读取（旧版侧栏的兼容代码已整体删除），`/info` 也只接受 `.json`。
想让老模型的图/信息回到面板里，只能重新上传预览图或重新「从 C 站下载信息」。

### 后端能力

数据来自 `model_manager.py`：

- 扫描 `models` 目录（含 `extra_model_paths.yaml` 登记的路径），按三类归档：
  **主模型** = `checkpoints` / `diffusion_models` / `unet`；**LoRA** = `loras`（含 `lora`、`locon`、`lycoris` 别名）；
  其余目录（`clip`、`vae`、`upscale_models`、`detection`、`LLM` …）全部归**其它**。
- 预览图支持 `?w=320` 生成缩略图（Pillow 缩放后缓存到 `cache/thumbs`），网格只加载小图，详情里才取原图。
- **从 C 站下载**：按文件 SHA256（含 safetensors 的 `sshs_model_hash` 等元数据、旧版 8 位 hash）查 Civitai，
  把网页地址 / 名字 / 触发词 / 基础模型 / 模型权重写进 `info/<id>.json`，并把版本首图压成 `thumbs/<id>.jpg`；
  hash 匹配不上时可填 Civitai 模型页 URL 或 ID 手动绑定。
  **模型权重**：C 站那栏叫 Usage Tips，但公开 v1 接口没有这个字段（`withUsageTips` 等参数也不返回），
  实际是作者写在说明正文里的建议强度，所以抓 `/api/v1/models/{id}` 的 `description` 后用正则抽
  `Strength: 0.5-0.7` / `Suggested strength: 0.2~1.5` 这类句子（最多 3 条，去重）。
  C 站接口有镜像回退，优先用户主站：`civitai.red` → `civitai.work` → `civitai.top` → `civitai.com`。
  生成的模型页地址统一是 `https://civitai.red/...`（可在 `model_manager.py` 顶部 `CIVITAI_SITE_URL` 改）。

路由前缀是 `/mk-theme-2/model-manager/*`（旧插件用的是 `/mk-theme/*`），新旧两个插件可共存于同一套 ComfyUI。

```text
GET  /mk-theme-2/model-manager/models                 模型清单（含 has_info / info_kind / has_preview / data_dir）
GET  /mk-theme-2/model-manager/preview/{token}?w=320  预览图 / 缩略图
GET  /mk-theme-2/model-manager/info/{token}           返回 {kind: "json", data: {url,name,trigger_words,...}}
POST /mk-theme-2/model-manager/save-info/{token}      写入 info/<id>.json（也兼容旧的 {text}）
POST /mk-theme-2/model-manager/upload-preview/{token} 上传替换预览图
POST /mk-theme-2/model-manager/civitai/{token}        抓取 C 站信息（可带 model_url_or_id）
```

`token` 是绝对路径的 URL-safe base64，后端校验路径必须落在 **models 目录或插件数据目录** 内，避免越权读写。

> 旧的左侧栏版本已删除，模型管理器只保留 Run 栏菜单里的弹窗面板。

## 文件结构

```
Comfyui-MKTheme_2.0/
├─ __init__.py                     # 声明 WEB_DIRECTORY，并注册模型管理器路由
├─ model_manager.py                # 模型管理器后端（扫描/读写/Civitai）
├─ pyproject.toml
├─ README.md
└─ web/js/
   ├─ mk_runbar_button.js          # Run 栏按钮 + 下拉菜单（菜单里唤起面板）
   └─ model_manager_panel.js       # 模型管理器面板 UI（挂 window.MKThemeModelManager）
```

> `web/` 下的 `.js` 会被 ComfyUI 递归扫描并作为扩展模块注入。所以 `model_manager_panel.js` **不被 import**，
> 而是挂一个全局入口让 `mk_runbar_button.js` 调用——否则同一文件会被执行两遍。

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

设置里搜「MKTheme」可以关掉 Run 栏按钮（`MKTheme.ShowRunBarButton`）。

## 关于图标

三方扩展**不能**直接用核心那种 `icon-[lucide--megaphone]` 类——Tailwind 只在构建期生成已知类名的 CSS，运行时拼的类名没有样式。
所以 Run 栏图标用内联 SVG 做 `mask-image`，颜色跟随 `currentColor`。想换图标替换文件里的 `ICON_SVG` 路径即可（可从 https://lucide.dev 拷 path）。

## 调试

1. 改 JS 后浏览器 **Ctrl+F5** 即可，不用重启后端；新增文件首次才需要重启 ComfyUI。
2. 控制台应有 `[MKTheme] Run 栏节点工具已加载（placement: actionbar）` 与 `[MKTheme] 模型管理器面板已加载`；
   后端启动日志应有 `[Comfyui-MKTheme_2.0] Model manager routes registered`。
3. 菜单里点「模型管理器」没反应：看控制台是否报 `window.MKThemeModelManager 不可用`（面板脚本没加载成功）。
4. 模型列表为空：`curl http://127.0.0.1:8188/mk-theme-2/model-manager/models` 看返回；确认 `models` 目录里有
   `.safetensors/.ckpt/.pt/.pth/.bin/.gguf/.onnx/.engine/.sft` 文件（`custom_nodes` 里的文件会被跳过）。
5. 预览图不显示：直接打开 `preview_url` 看是否 200；缩略图生成失败会自动回退原图，`cache/thumbs` 可以整个删掉重建。
6. C 站信息下载失败：报错会带上已尝试的镜像与状态码；hash 查不到时填模型页 URL 或 ID 重试。
7. 信息下载成功但预览图失败（502 / 超时）：C 站图片在 `image.civitai.com`，本机代理若不放行就会失败；
   网页地址 / 名字 / 触发词仍会正常保存，只是没有首图。
