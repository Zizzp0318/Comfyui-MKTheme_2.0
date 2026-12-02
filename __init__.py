"""Comfyui-MKTheme_2.0 —— MK 主题前端扩展包。

纯前端插件：不注册任何节点，只通过 ``WEB_DIRECTORY`` 把 ``web/`` 下的 JS
扩展注入 ComfyUI 前端（当前是 Run 栏上的占位按钮）。

目录约定：
    web/js/   前端扩展脚本，ComfyUI 启动时自动扫描并加载
"""

WEB_DIRECTORY = "./web"

# 纯前端插件，没有节点；保留空字典是为了兼容按 V1 方式加载的旧版本
NODE_CLASS_MAPPINGS: dict[str, type] = {}
NODE_DISPLAY_NAME_MAPPINGS: dict[str, str] = {}

__all__ = ["WEB_DIRECTORY", "NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS"]
