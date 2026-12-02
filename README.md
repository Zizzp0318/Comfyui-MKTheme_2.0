# Comfyui-MKTheme_2.0

MK 主题的前端扩展包（纯 JS，无节点）。在 ComfyUI 的 **Run 栏**上挂一颗 MK 按钮，悬停出下拉菜单，放节点相关的快捷工具。

## 当前功能

鼠标移到 Run 栏的 **MK** 按钮 → 下拉菜单：

| 菜单项 | 行为 | 快捷键提示 |
| --- | --- | --- |
| 复制节点尺寸 | 取**当前选中节点里第一个**的尺寸，存到 `localStorage`（键 `MKTheme.NodeSize`） | 菜单右侧显示当前选中尺寸 |
| 粘贴节点尺寸 | 把存下来的尺寸套到**所有选中节点**上 | 菜单右侧显示已复制的尺寸 |

细节：

- 没选中节点时「复制」置灰；没复制过或没选中时「粘贴」置灰。
- **点一下按钮**会把菜单钉住（`aria-expanded=true`），再点一次或点画布空白处收起——不想悬停时用这个。
- 复制/粘贴后会在按钮下方弹一个 1.7 秒的小气泡反馈。
- 复制下来的尺寸会持久化，刷新页面后还能直接粘贴。

## 文件结构

```
Comfyui-MKTheme_2.0/
├─ __init__.py                 # 只声明 WEB_DIRECTORY，不注册节点
├─ pyproject.toml
└─ web/js/mk_runbar_button.js  # 扩展本体
```

## 加新菜单项

在 `ensureMenu()` 的 `menu.innerHTML` 里加一行按钮：

```html
<button class="mk-menu-item" type="button" role="menuitem" data-action="copy-color">
  <span class="mk-menu-label">复制节点颜色</span>
  <span class="mk-menu-hint" data-hint="copy-color"></span>
</button>
```

然后在 `ensureMenu()` 的 click 处理里加分支：

```js
if (item.dataset.action === "copy") copyNodeSize();
else if (item.dataset.action === "paste") pasteNodeSize();
else if (item.dataset.action === "copy-color") copyNodeColor();
```

最后在 `refreshMenu()` 里更新它的 `disabled` 和 `data-hint` 文案即可。
参考旧版实现：`D:\Comfyui_MK\ComfyUI\custom_nodes\Comfyui-MK-Theme\js\floating_icon.js`（里面还有复制/粘贴颜色、取色器）。

## 两种放置位置

Run 栏不是独立窗口，而是 `TopMenuSection.vue` 里的一整块 `floating-panel`，内部顺序：

```
[ActionBarButtons]  [legacy 容器]  [ComfyActionbar: ⠿ 次数 ▶运行 ✕ 队列]  [头像]
       ↑ 官方扩展按钮位（截图里「翻译开启」就在这）
```

- **`"actionbar"`（默认，推荐）** —— 走官方扩展字段 `actionBarButtons`，按钮落在整块面板最左侧。Vue 重渲染不会冲掉。若 3 秒内没找到按钮，会自动退回 DOM 注入。
- **`"runbar"`** —— DOM 注入到 Run 组左侧（紧贴 `⠿` 手柄），位置更贴运行按钮；靠 `MutationObserver` 保证重渲染后补回，前端大版本升级时可能要跟着改选择器。

## 开关

设置里搜「MKTheme」可以关掉按钮（`MKTheme.ShowRunBarButton`）。

## 关于图标

三方扩展**不能**直接用核心那种 `icon-[lucide--megaphone]` 类——Tailwind 只在构建期生成已知类名的 CSS，运行时拼出来的类名没有对应样式，会渲染成空白。
所以这里用一条内联 SVG 做 `mask-image`，图形颜色自动跟随 `currentColor`，亮/暗主题都不用改。想换图标：替换文件里的 `ICON_SVG` 路径即可（可以从 https://lucide.dev 拷 path）。

菜单、气泡的配色都吃 ComfyUI 的 CSS 变量（`--comfy-menu-bg`、`--fg-color`、`--border-color`、`--descrip-text`），所以亮色主题下不会出现黑底白字错配。

## 调试

1. 改 JS 后**浏览器 Ctrl+F5 强刷**即可，不用重启后端；新增文件首次才需要重启 ComfyUI。
2. F12 控制台应能看到 `[MKTheme] Run 栏节点工具已加载（placement: actionbar）`。
3. 没出现时依次查：Network 里 `/extensions/Comfyui-MKTheme_2.0/js/mk_runbar_button.js` 是否 200 → 控制台是否报语法/导入错误 → 是否看到「未找到原生扩展位，改用 DOM 注入」的 warn。
4. 菜单定位异常时：菜单是 `position: fixed` 挂在 `body` 上，靠 `getBoundingClientRect()` 跟随按钮，窗口滚动/缩放会重新定位。
