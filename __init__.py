"""Comfyui-MKTheme_2.0 —— MK 主题 2.0 扩展包。

不注册任何节点，只做两件事：

1. ``WEB_DIRECTORY`` 把 ``web/`` 下的 JS 扩展注入 ComfyUI 前端
   （Run 栏节点工具按钮、模型管理器面板）。
2. 启动时注册模型管理器的 HTTP 路由（``/mk-theme-2/model-manager/*``），
   提供模型清单、同名 .txt 信息读写、预览图上传、Civitai 信息抓取。

目录约定：
    model_manager.py  模型管理器后端路由
    web/js/           前端扩展脚本，ComfyUI 启动时自动扫描并加载
                      （mk_runbar_button.js 菜单 → model_manager_panel.js 面板）
"""

WEB_DIRECTORY = "./web"

# 纯前端插件，没有节点；保留空字典是为了兼容按 V1 方式加载的旧版本
NODE_CLASS_MAPPINGS: dict[str, type] = {}
NODE_DISPLAY_NAME_MAPPINGS: dict[str, str] = {}

from .model_manager import register_model_manager_routes  # noqa: E402

register_model_manager_routes()

__all__ = [
    "WEB_DIRECTORY",
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "register_model_manager_routes",
]

print("[Comfyui-MKTheme_2.0] Loaded: Run bar node tools + model manager", flush=True)
