"""MK 模型管理器后端。

从 Comfyui-MK-Theme 迁移而来，路由前缀统一改为 ``/mk-theme-2/model-manager``，
这样新旧两个插件可以同时装在同一套 ComfyUI 里而不会争抢路由。

功能：
- 扫描 models 目录，按模型类型 / 子目录返回模型清单
- 读写模型同名 .txt 信息文件
- 上传 / 替换模型预览图
- 按文件 hash 或手动填写的 Civitai URL/ID 抓取 C 站信息（含首图）
"""

import asyncio
import base64
import hashlib
import json
import os
import re
import time
from html import unescape
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from aiohttp import ClientError, ClientSession, ClientTimeout, web

import folder_paths
from server import PromptServer


MODEL_EXTENSIONS = {
    ".safetensors",
    ".ckpt",
    ".pt",
    ".pth",
    ".bin",
    ".gguf",
    ".onnx",
    ".engine",
    ".sft",
}

PREVIEW_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp")
INFO_TEXT_LIMIT = 64 * 1024
META_TEXT_LIMIT = 20000  # 作者说明 / 使用提示的存储上限（纯文本）
# 用户主站是 civitai.red（civitai.com 分家后基本不用），
# 所以模型页地址统一生成 .red 的链接，镜像也优先试 .red。
CIVITAI_SITE_URL = "https://civitai.red"
CIVITAI_API_MIRRORS = (
    "https://civitai.red",
    "https://civitai.work",
    "https://civitai.top",
    "https://civitai.com",
)
CIVITAI_HEADERS = {
    "User-Agent": "Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    "Referer": f"{CIVITAI_SITE_URL}/",
}
CIVITAI_TIMEOUT_SECONDS = 60
CIVITAI_IMAGE_LIMIT = 32 * 1024 * 1024
MAIN_MODEL_TYPES = {"checkpoints", "diffusion_models", "unet"}
LORA_MODEL_TYPES = {"loras"}
MAIN_MODEL_DIR_NAMES = {"checkpoints", "clip", "clip_vision", "diffusers", "diffusion_models", "unet"}
LORA_MODEL_DIR_NAMES = {"loras", "lora", "locon", "lycoris"}
MODEL_TYPE_DIR_ALIASES = {
    "checkpoints": {"checkpoints", "checkpoint", "stable_diffusion"},
    "unet": {"unet"},
    "diffusion_models": {"diffusion_models", "diffusion_model"},
    "loras": LORA_MODEL_DIR_NAMES,
    "vae": {"vae"},
    "vae_approx": {"vae_approx"},
    "clip": {"clip"},
    "clip_vision": {"clip_vision"},
    "text_encoders": {"text_encoders", "text_encoder"},
    "controlnet": {"controlnet", "controlnets"},
    "embeddings": {"embeddings", "embedding"},
    "hypernetworks": {"hypernetworks", "hypernetwork"},
    "upscale_models": {"upscale_models", "upscale_model"},
    "style_models": {"style_models", "style_model"},
    "gligen": {"gligen"},
    "sams": {"sams", "sam", "sam3"},
    "sam3": {"sam3", "sams", "sam"},
    "ultralytics": {"ultralytics", "yolo", "detection"},
    "yolo": {"yolo", "detection", "ultralytics"},
    "detection": {"detection", "yolo", "ultralytics"},
    "photomaker": {"photomaker"},
    "diffusers": {"diffusers"},
    "rembg": {"rembg", "rmbg", "background_removal"},
    "RMBG": {"rembg", "rmbg", "background_removal"},
    "LLM": {"llm"},
    "llm": {"llm"},
    "audio_encoders": {"audio_encoders", "audio_encoder"},
    "frame_interpolation": {"frame_interpolation"},
    "geometry_estimation": {"geometry_estimation"},
    "latent_upscale_models": {"latent_upscale_models", "latent_upscale_model"},
    "model_patches": {"model_patches", "model_patch"},
    "optical_flow": {"optical_flow"},
}
MODEL_TYPE_PRIORITY = {
    "checkpoints": 0,
    "loras": 1,
    "unet": 2,
    "diffusion_models": 3,
}
MODEL_TYPE_LABELS = {
    "checkpoints": "Checkpoints",
    "diffusion_models": "Diffusion Models",
    "unet": "UNet",
    "loras": "LoRA",
}

_ROUTES_REGISTERED = False


def _safe_realpath(path):
    try:
        return os.path.realpath(path)
    except (OSError, TypeError):
        return ""


def _is_inside(path, roots):
    real_path = _safe_realpath(path)
    if not real_path:
        return False

    for root in roots:
        real_root = _safe_realpath(root)
        if not real_root:
            continue
        try:
            if os.path.commonpath([real_path, real_root]) == real_root:
                return True
        except ValueError:
            continue
    return False


def _is_custom_nodes_path(path):
    return "custom_nodes" in _path_parts(path)


def _dedupe_paths(paths):
    result = []
    seen = set()
    for path in paths:
        real_path = _safe_realpath(path)
        if not real_path or not os.path.isdir(real_path):
            continue
        key = os.path.normcase(real_path)
        if key in seen or _is_custom_nodes_path(real_path):
            continue
        seen.add(key)
        result.append(real_path)
    return result


def _models_root_from_path(path):
    parts = list(Path(path).parts)
    normalized = [_normalized_name(part) for part in parts]
    models_index = -1
    for index, part in enumerate(normalized):
        if part == "models":
            models_index = index
    if models_index < 0:
        return ""
    return str(Path(*parts[:models_index + 1]))


def _model_roots():
    roots = []
    models_dir = getattr(folder_paths, "models_dir", None)
    if models_dir:
        roots.append(models_dir)

    registered = getattr(folder_paths, "folder_names_and_paths", {})
    for value in registered.values():
        paths = value[0] if isinstance(value, (list, tuple)) and value else []
        for path in paths:
            models_root = _models_root_from_path(path)
            if models_root:
                roots.append(models_root)

    return _dedupe_paths(roots)


def _model_types():
    registered = getattr(folder_paths, "folder_names_and_paths", {})
    names = set(registered.keys())
    names.update(MAIN_MODEL_TYPES)
    names.update(LORA_MODEL_TYPES)
    return sorted(names, key=lambda name: (MODEL_TYPE_PRIORITY.get(name, 100), name))


def _normalized_name(value):
    return (value or "").lower().replace("-", "_").replace(" ", "_")


def _path_parts(path):
    return [_normalized_name(part) for part in Path(path or "").parts]


def _model_category(model_type, root=None, path=None):
    top_dir = _normalized_name(model_type)
    if top_dir in MAIN_MODEL_DIR_NAMES:
        return "main"
    if top_dir in LORA_MODEL_DIR_NAMES:
        return "lora"
    return "other"


def _model_type_label(model_type):
    return MODEL_TYPE_LABELS.get(model_type, model_type.replace("_", " ").title())


def _path_matches_model_type(model_type, root, path):
    parts = _path_parts(root or "") + _path_parts(path or "")
    aliases = MODEL_TYPE_DIR_ALIASES.get(model_type)
    if aliases:
        return any(part in aliases for part in parts)

    root_name = _normalized_name(os.path.basename(os.path.normpath(root)))
    if root_name in {"models", "model"}:
        return _normalized_name(model_type) in parts
    return True


def _relative_path(path, root):
    try:
        return os.path.relpath(path, root).replace(os.sep, "/")
    except ValueError:
        return os.path.basename(path)


def _actual_directory_info(model_type, root, path):
    category = _model_category(model_type, root, path)
    parent_parts = list(Path(path).parent.parts)
    normalized_parts = [_normalized_name(part) for part in parent_parts]
    models_index = -1
    for index, part in enumerate(normalized_parts):
        if part == "models":
            models_index = index

    if models_index >= 0 and models_index + 1 < len(parent_parts):
        root_name = parent_parts[models_index + 1]
        directory = "/".join(parent_parts[models_index + 2:])
        return root_name, directory

    if category == "main":
        anchor_names = MAIN_MODEL_DIR_NAMES
    elif category == "lora":
        anchor_names = LORA_MODEL_DIR_NAMES
    else:
        anchor_names = {_normalized_name(model_type), _normalized_name(os.path.basename(os.path.normpath(root)))}

    anchor_index = -1
    for index, part in enumerate(normalized_parts):
        if part in anchor_names:
            anchor_index = index

    if anchor_index >= 0:
        root_name = parent_parts[anchor_index]
        directory = "/".join(parent_parts[anchor_index + 1:])
        return root_name, directory

    root_name = os.path.basename(os.path.normpath(root)) or _model_type_label(model_type)
    relative_path = _relative_path(path, root)
    directory = os.path.dirname(relative_path).replace("\\", "/")
    return root_name, directory


def _preview_token(path):
    raw = _safe_realpath(path).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_preview_token(token):
    try:
        padding = "=" * (-len(token) % 4)
        return base64.urlsafe_b64decode(f"{token}{padding}").decode("utf-8")
    except Exception:
        return ""


def _find_preview(model_path):
    base = os.path.splitext(model_path)[0]
    folder = os.path.dirname(model_path)
    stem = Path(model_path).stem

    candidates = []
    for ext in PREVIEW_EXTENSIONS:
        candidates.append(f"{base}{ext}")
        candidates.append(f"{base}.preview{ext}")

    for preview_folder in ("preview", "previews", ".preview", ".previews"):
        for ext in PREVIEW_EXTENSIONS:
            candidates.append(os.path.join(folder, preview_folder, f"{stem}{ext}"))
            candidates.append(os.path.join(folder, preview_folder, f"{stem}.preview{ext}"))

    for candidate in candidates:
        if os.path.isfile(candidate):
            return _safe_realpath(candidate)
    return None


def _find_model_info(model_path):
    candidate = f"{os.path.splitext(model_path)[0]}.txt"
    if os.path.isfile(candidate):
        return _safe_realpath(candidate)
    return None


# ── 插件自有数据目录 ──────────────────────────────────────────────────────
# 预览图和 C 站信息不再写到模型旁边，而是集中放在：
#   <ComfyUI>/user/default/MKTheme_2.0/
#       previews/<model_id>.<ext>
#       info/<model_id>.txt
#       cache/thumbs/<hash>.jpg
# 这样升级/重装插件、甚至移动模型目录都不会把数据冲掉。
DATA_DIR_NAME = "MKTheme_2.0"


def _data_root():
    try:
        user_dir = folder_paths.get_user_directory()
    except Exception:
        user_dir = os.path.join(getattr(folder_paths, "base_path", ""), "user")
    return os.path.abspath(os.path.join(user_dir, "default", DATA_DIR_NAME))


def _data_dir(*parts):
    path = os.path.join(_data_root(), *parts)
    os.makedirs(path, exist_ok=True)
    return path


def _data_file(*parts):
    path = os.path.join(_data_root(), *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return path


def _model_id(model_path):
    return hashlib.sha256(_safe_realpath(model_path).encode("utf-8")).hexdigest()[:16]


def _stored_preview(model_id):
    folder = os.path.join(_data_root(), "previews")
    for ext in PREVIEW_EXTENSIONS:
        candidate = os.path.join(folder, f"{model_id}{ext}")
        if os.path.isfile(candidate):
            return _safe_realpath(candidate)
    return None


def _stored_meta(model_id):
    """结构化信息：info/<id>.json（新格式）。"""
    candidate = os.path.join(_data_root(), "info", f"{model_id}.json")
    return _safe_realpath(candidate) if os.path.isfile(candidate) else None


def _stored_info(model_id):
    """旧的纯文本信息：info/<id>.txt（只读兼容）。"""
    candidate = os.path.join(_data_root(), "info", f"{model_id}.txt")
    return _safe_realpath(candidate) if os.path.isfile(candidate) else None


def _html_to_text(raw, limit=META_TEXT_LIMIT):
    """C 站说明是富文本 HTML，这里转成可读纯文本（保留段落换行）。"""
    if not raw:
        return ""
    text = re.sub(r"(?is)<(script|style).*?</\1>", " ", raw)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|h[1-6]|li|tr|blockquote)>", "\n", text)
    text = re.sub(r"(?i)<li[^>]*>", "· ", text)
    text = re.sub(r"(?s)<[^>]+>", "", text)
    text = unescape(text).replace("\xa0", " ")

    lines = []
    blank_run = 0
    for line in text.splitlines():
        line = re.sub(r"[ \t]+", " ", line).strip()
        if line:
            lines.append(line)
            blank_run = 0
        elif blank_run == 0:
            lines.append("")
            blank_run = 1

    result = "\n".join(lines).strip()
    return result[:limit]


USAGE_TIP_TITLES = ("usage tips", "usage tip", "使用提示", "使用说明", "使用技巧", "用法")


def _extract_html_section(raw, titles):
    """从说明 HTML 里捞出标题命中的那一节（到同/更高层级的下一个标题为止）。"""
    if not raw:
        return ""
    for match in re.finditer(r"(?is)<h([1-6])[^>]*>(.*?)</h\1>", raw):
        title = _html_to_text(match.group(2)).strip().lower()
        if any(word in title for word in titles):
            start = match.end()
            level = match.group(1)
            nxt = re.search(rf"(?is)<h[1-{level}][^>]*>", raw[start:])
            end = start + nxt.start() if nxt else len(raw)
            return _html_to_text(raw[start:end])
    return ""


def _canonical_civitai_url(url):
    """任何 civitai 域的模型页地址都归一成用户主站（.red），并保留 modelVersionId。"""
    if not isinstance(url, str):
        return ""
    url = url.strip()
    if not url:
        return ""

    match = _CIVITAI_URL_RE.search(url)
    if not match:
        return url

    model_id, query = match.group(1), match.group(2) or ""
    version = re.search(r"modelVersionId=(\d+)", query)
    canonical = f"{CIVITAI_SITE_URL}/models/{model_id}"
    if version:
        canonical += f"?modelVersionId={version.group(1)}"
    return canonical


def _normalize_meta(raw):
    """把结构化信息收敛成固定字段，缺的补空值。"""
    raw = raw if isinstance(raw, dict) else {}
    words = raw.get("trigger_words")
    if isinstance(words, str):
        words = [item.strip() for item in words.split(",")]
    if not isinstance(words, list):
        words = []
    words = [str(item).strip() for item in words if str(item).strip()]

    return {
        "url": _canonical_civitai_url(raw.get("url")),
        "name": str(raw.get("name") or "").strip(),
        "trigger_words": words,
        "base_model": str(raw.get("base_model") or "").strip(),
        "usage_tips": str(raw.get("usage_tips") or "").strip()[:META_TEXT_LIMIT],
        "description": str(raw.get("description") or "").strip()[:META_TEXT_LIMIT],
        "model_id": raw.get("model_id"),
        "version_id": raw.get("version_id"),
        "source": str(raw.get("source") or "civitai"),
        "sha256": str(raw.get("sha256") or ""),
        "updated_at": int(raw.get("updated_at") or 0),
    }


_CIVITAI_URL_RE = re.compile(
    r"https?://civitai\.(?:com|work|top|red)/models/(\d+)(?:/[^\s?]*)?(?:\?(\S*))?"
)


def _parse_legacy_info_text(text):
    """从旧版 .txt 里尽力解析出地址 / 名字 / 触发词，方便老数据直接显示。

    老文件有两种写法：一种是 `键: 值` 多行，另一种只有一行下载地址，例如
    `https://civitai.red/models/1318945/one-obsession?modelVersionId=3218603`。
    """
    text = text or ""
    meta = {"url": "", "name": "", "trigger_words": []}

    match = _CIVITAI_URL_RE.search(text)
    if match:
        model_id, query = match.group(1), match.group(2) or ""
        version = re.search(r"modelVersionId=(\d+)", query)
        meta["url"] = f"{CIVITAI_SITE_URL}/models/{model_id}"
        if version:
            meta["url"] += f"?modelVersionId={version.group(1)}"

    legacy_ids = {"model": "", "version": ""}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        key = key.strip()
        value = value.strip()
        if key in ("模型名称", "model"):
            meta["name"] = value
        elif key in ("触发词", "trigger words", "trainedWords"):
            meta["trigger_words"] = [item.strip() for item in value.split(",") if item.strip()]
        elif key in ("模型ID", "model id"):
            legacy_ids["model"] = value
        elif key in ("版本ID", "version id"):
            legacy_ids["version"] = value

    # 老文件里可能写着 civitai.com / civitai.top，统一归到用户主站
    if not meta["url"] and legacy_ids["model"]:
        meta["url"] = f"{CIVITAI_SITE_URL}/models/{legacy_ids['model']}"
        if legacy_ids["version"]:
            meta["url"] += f"?modelVersionId={legacy_ids['version']}"

    return meta


def _meta_to_text(meta):
    """给旧版侧栏/兼容接口用的纯文本视图。"""
    lines = [
        "来源: Civitai",
        f"网页地址: {meta.get('url') or '—'}",
        f"名称: {meta.get('name') or '—'}",
        f"触发词: {', '.join(meta.get('trigger_words') or []) or '—'}",
    ]
    if meta.get("base_model"):
        lines.insert(3, f"基础模型: {meta['base_model']}")
    return "\n".join(lines) + "\n"


def _allowed_read_roots():
    """读文件（预览图 / 信息文本）允许的根目录：模型目录 + 插件数据目录。"""
    return [*_model_roots(), _data_root()]


def _write_text_atomic(path, text):
    temp = f"{path}.{os.getpid()}.tmp"
    try:
        with open(temp, "w", encoding="utf-8") as file:
            file.write(text)
        os.replace(temp, path)
    except Exception:
        try:
            if os.path.exists(temp):
                os.remove(temp)
        finally:
            raise


def _remove_stored_previews(model_id, keep=None):
    folder = os.path.join(_data_root(), "previews")
    for ext in PREVIEW_EXTENSIONS:
        candidate = os.path.join(folder, f"{model_id}{ext}")
        if keep and os.path.abspath(candidate) == os.path.abspath(keep):
            continue
        try:
            if os.path.isfile(candidate):
                os.remove(candidate)
        except OSError:
            continue


def _ensure_thumb(path, width):
    """按宽度生成缩略图缓存；Pillow 不可用或处理失败时返回 None（回退原图）。"""
    try:
        stat = os.stat(path)
    except OSError:
        return None

    key = hashlib.sha256(
        f"{_safe_realpath(path)}\0{stat.st_mtime_ns}\0{width}".encode("utf-8")
    ).hexdigest()[:24]
    target = os.path.join(_data_dir("cache", "thumbs"), f"{key}.jpg")
    if os.path.isfile(target):
        return target

    try:
        from PIL import Image
    except Exception:
        return None

    temp = f"{target}.{os.getpid()}.tmp.jpg"
    try:
        with Image.open(path) as image:
            image = image.convert("RGB")
            resample = getattr(getattr(Image, "Resampling", Image), "LANCZOS")
            image.thumbnail((width, width * 4), resample)
            image.save(temp, "JPEG", quality=82, optimize=True)
        os.replace(temp, target)
        return target
    except Exception:
        try:
            if os.path.exists(temp):
                os.remove(temp)
        except OSError:
            pass
        return None


def _iter_model_files(model_type):
    try:
        roots = folder_paths.get_folder_paths(model_type)
    except Exception:
        return

    seen = set()
    for root in roots:
        if not os.path.isdir(root):
            continue

        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [name for name in dirnames if not name.startswith(".")]
            for filename in filenames:
                suffix = Path(filename).suffix.lower()
                if suffix not in MODEL_EXTENSIONS:
                    continue

                path = _safe_realpath(os.path.join(dirpath, filename))
                if not path or path in seen:
                    continue
                if not _path_matches_model_type(model_type, root, path):
                    continue

                seen.add(path)
                yield root, path


def _iter_library_model_files():
    seen = set()
    for models_root in _model_roots():
        for top_name in sorted(os.listdir(models_root), key=str.lower):
            top_path = os.path.join(models_root, top_name)
            if not os.path.isdir(top_path) or _is_custom_nodes_path(top_path):
                continue

            for dirpath, dirnames, filenames in os.walk(top_path):
                dirnames[:] = [name for name in dirnames if not name.startswith(".") and _normalized_name(name) != "custom_nodes"]
                for filename in filenames:
                    suffix = Path(filename).suffix.lower()
                    if suffix not in MODEL_EXTENSIONS:
                        continue

                    path = _safe_realpath(os.path.join(dirpath, filename))
                    if not path or _is_custom_nodes_path(path):
                        continue

                    seen_key = os.path.normcase(path)
                    if seen_key in seen:
                        continue

                    seen.add(seen_key)
                    yield top_name, models_root, path


def _model_info(model_type, root, path):
    stat = os.stat(path)
    model_id = _model_id(path)
    # 插件数据目录优先，其次回退到模型旁边的旧同名文件（兼容老数据）
    preview = _stored_preview(model_id) or _find_preview(path)
    meta_path = _stored_meta(model_id)
    legacy_info = _stored_info(model_id) or _find_model_info(path)
    info_path = meta_path or legacy_info
    relative_path = _relative_path(path, root)
    root_name, directory = _actual_directory_info(model_type, root, path)

    return {
        "id": model_id,
        "name": Path(path).stem,
        "file": os.path.basename(path),
        "full_path": path,
        "relative_path": relative_path,
        "directory": directory,
        "root_name": root_name,
        "model_type": model_type,
        "model_type_label": _model_type_label(model_type),
        "category": _model_category(model_type, root, path),
        "size": stat.st_size,
        "modified": int(stat.st_mtime),
        "has_preview": bool(preview),
        "has_info": bool(info_path),
        "info_kind": "json" if meta_path else ("txt" if legacy_info else None),
        "preview_url": f"/mk-theme-2/model-manager/preview/{_preview_token(preview)}" if preview else None,
        "info_url": f"/mk-theme-2/model-manager/info/{_preview_token(info_path)}" if info_path else None,
        "save_info_url": f"/mk-theme-2/model-manager/save-info/{_preview_token(path)}",
        "upload_preview_url": f"/mk-theme-2/model-manager/upload-preview/{_preview_token(path)}",
        "civitai_url": f"/mk-theme-2/model-manager/civitai/{_preview_token(path)}",
    }


def _list_models():
    models = []
    for model_type, root, path in _iter_library_model_files():
        try:
            models.append(_model_info(model_type, root, path))
        except OSError:
            continue

    category_order = {"main": 0, "lora": 1, "other": 2}
    models.sort(key=lambda item: (category_order[item["category"]], item["model_type_label"], item["name"].lower()))
    return models


async def _models_route(_request):
    models = await asyncio.to_thread(_list_models)
    return web.json_response({
        "models": models,
        "total": len(models),
        "data_dir": _data_root(),
        "scanned_at": int(time.time()),
    })


async def _preview_route(request):
    path = _decode_preview_token(request.match_info.get("token", ""))
    if Path(path).suffix.lower() not in PREVIEW_EXTENSIONS:
        raise web.HTTPNotFound()

    if not os.path.isfile(path) or not _is_inside(path, _allowed_read_roots()):
        raise web.HTTPNotFound()

    width_raw = request.query.get("w", "")
    if width_raw.isdigit():
        width = max(64, min(2048, int(width_raw)))
        thumb = await asyncio.to_thread(_ensure_thumb, path, width)
        if thumb:
            return web.FileResponse(thumb)

    return web.FileResponse(path)


def _read_info_text(path):
    with open(path, "rb") as file:
        data = file.read(INFO_TEXT_LIMIT + 1)

    truncated = len(data) > INFO_TEXT_LIMIT
    data = data[:INFO_TEXT_LIMIT]
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding), truncated
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace"), truncated


async def _info_route(request):
    path = _decode_preview_token(request.match_info.get("token", ""))
    suffix = Path(path).suffix.lower()
    if suffix not in (".json", ".txt"):
        raise web.HTTPNotFound()

    if not os.path.isfile(path) or not _is_inside(path, _allowed_read_roots()):
        raise web.HTTPNotFound()

    if suffix == ".json":
        try:
            with open(path, "r", encoding="utf-8") as file:
                meta = _normalize_meta(json.load(file))
        except (OSError, ValueError, UnicodeDecodeError):
            meta = _normalize_meta({})
        return web.json_response({"kind": "json", "data": meta, "text": _meta_to_text(meta), "truncated": False})

    text, truncated = _read_info_text(path)
    meta = _normalize_meta(_parse_legacy_info_text(text))
    return web.json_response({"kind": "txt", "data": meta, "text": text, "truncated": truncated})


def _validate_model_path(path):
    if Path(path).suffix.lower() not in MODEL_EXTENSIONS:
        raise web.HTTPNotFound()

    roots = _model_roots()
    if not os.path.isfile(path) or not _is_inside(path, roots):
        raise web.HTTPNotFound()


async def _save_info_route(request):
    model_path = _decode_preview_token(request.match_info.get("token", ""))
    _validate_model_path(model_path)

    try:
        payload = await request.json()
    except Exception as error:
        raise web.HTTPBadRequest(text="保存信息失败：请求内容不是 JSON") from error

    model_id = _model_id(model_path)
    data = payload.get("data")

    if isinstance(data, dict):
        meta = _normalize_meta(data)
        meta["updated_at"] = int(time.time())
        info_path = _data_file("info", f"{model_id}.json")
        _write_text_atomic(info_path, json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
        return web.json_response({
            "kind": "json",
            "data": meta,
            "text": _meta_to_text(meta),
            "info_url": f"/mk-theme-2/model-manager/info/{_preview_token(info_path)}",
            "saved_info": f"info/{model_id}.json",
        })

    # 兼容旧侧栏：{ text } 仍然写 .txt
    text = payload.get("text")
    if not isinstance(text, str):
        raise web.HTTPBadRequest(text="保存信息失败：需要 data 或 text")

    info_path = _data_file("info", f"{model_id}.txt")
    _write_text_atomic(info_path, text)
    return web.json_response({
        "kind": "txt",
        "data": _normalize_meta(_parse_legacy_info_text(text)),
        "text": text,
        "info_url": f"/mk-theme-2/model-manager/info/{_preview_token(info_path)}",
        "saved_info": f"info/{model_id}.txt",
    })


def _content_type_extension(content_type, fallback):
    content_type = (content_type or "").lower()
    if "jpeg" in content_type or "jpg" in content_type:
        return ".jpg"
    if "png" in content_type:
        return ".png"
    if "webp" in content_type:
        return ".webp"
    return fallback if fallback in PREVIEW_EXTENSIONS else ".png"


def _remove_existing_previews(model_path):
    base = os.path.splitext(model_path)[0]
    for ext in PREVIEW_EXTENSIONS:
        for candidate in (f"{base}{ext}", f"{base}.preview{ext}"):
            try:
                if os.path.isfile(candidate):
                    os.remove(candidate)
            except OSError:
                continue


async def _upload_preview_route(request):
    model_path = _decode_preview_token(request.match_info.get("token", ""))
    _validate_model_path(model_path)

    reader = await request.multipart()
    field = await reader.next()
    if field is None or field.name != "image":
        raise web.HTTPBadRequest(text="上传图片失败：缺少 image 字段")

    model_id = _model_id(model_path)
    filename = field.filename or ""
    fallback_ext = Path(filename).suffix.lower()
    ext = _content_type_extension(field.headers.get("Content-Type"), fallback_ext)
    target = _data_file("previews", f"{model_id}{ext}")
    temp_target = f"{target}.tmp"
    uploaded = 0

    try:
        with open(temp_target, "wb") as file:
            while True:
                chunk = await field.read_chunk(size=1024 * 256)
                if not chunk:
                    break
                uploaded += len(chunk)
                if uploaded > CIVITAI_IMAGE_LIMIT:
                    raise web.HTTPBadRequest(text="上传图片失败：图片过大")
                file.write(chunk)

        # 先落盘再清旧图，避免中途失败把已有预览弄丢
        os.replace(temp_target, target)
        _remove_stored_previews(model_id, keep=target)
    except Exception:
        try:
            if os.path.exists(temp_target):
                os.remove(temp_target)
        finally:
            raise

    preview_path = _safe_realpath(target)
    return web.json_response({
        "preview_url": f"/mk-theme-2/model-manager/preview/{_preview_token(preview_path)}",
        "saved_image": f"previews/{os.path.basename(preview_path)}",
    })


def _file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest().upper()


def _old_auto_v1_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as file:
        file.seek(0x100000)
        chunk = file.read(0x10000)
        if not chunk:
            return ""
        digest.update(chunk)
    return digest.hexdigest()[:8].upper()


def _safetensors_metadata_hashes(path):
    if Path(path).suffix.lower() != ".safetensors":
        return []

    try:
        with open(path, "rb") as file:
            header_size = int.from_bytes(file.read(8), "little")
            if header_size <= 0 or header_size > 16 * 1024 * 1024:
                return []
            header = json.loads(file.read(header_size).decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return []

    metadata = header.get("__metadata__") or {}
    keys = ("sshs_model_hash", "sshs_legacy_hash", "modelspec.hash_sha256")
    return [str(metadata[key]).strip().upper() for key in keys if metadata.get(key)]


def _hash_candidates(path):
    sha256 = _file_sha256(path)
    candidates = []
    for value in [sha256, *_safetensors_metadata_hashes(path), sha256[:10], _old_auto_v1_hash(path)]:
        value = (value or "").strip().upper()
        if value and value not in candidates:
            candidates.append(value)
    return sha256, candidates


def _image_extension(url, content_type):
    content_type = (content_type or "").lower()
    if "jpeg" in content_type or "jpg" in content_type:
        return ".jpg"
    if "png" in content_type:
        return ".png"
    if "webp" in content_type:
        return ".webp"

    suffix = Path(urlparse(url).path).suffix.lower()
    if suffix in PREVIEW_EXTENSIONS:
        return suffix
    return ".png"


def _first_civitai_image(payload):
    for image in payload.get("images") or []:
        if image.get("url"):
            return image
    return None


def _civitai_meta(model_path, sha256, payload, image, model_payload=None):
    """收敛成要存的信息：地址 / 名字 / 触发词 / 基础模型 / 使用提示 / 作者说明。"""
    model = model_payload or payload.get("model") or {}
    model_id = payload.get("modelId") or model.get("id")
    version_id = payload.get("id")

    url = f"{CIVITAI_SITE_URL}/models/{model_id}" if model_id else ""
    if url and version_id:
        url += f"?modelVersionId={version_id}"

    trained_words = payload.get("trainedWords") or []
    description_html = model.get("description") or payload.get("description") or ""

    # Usage Tips：公开 v1 接口没有独立字段，先看有没有（万一有），
    # 否则从作者说明里抽同名小节；都没有就留空，交由用户手填。
    usage_tips = str(payload.get("usageTips") or model.get("usageTips") or "").strip()
    if not usage_tips:
        usage_tips = _extract_html_section(description_html, USAGE_TIP_TITLES)

    return _normalize_meta({
        "url": url,
        "name": model.get("name") or payload.get("name") or "",
        "trigger_words": [str(word) for word in trained_words if str(word).strip()],
        "base_model": payload.get("baseModel") or "",
        "usage_tips": usage_tips,
        "description": _html_to_text(description_html),
        "model_id": model_id,
        "version_id": version_id,
        "source": "civitai",
        "sha256": sha256,
        "updated_at": int(time.time()),
    })


async def _fetch_civitai_model(session, model_id):
    """取模型主页数据（作者说明、完整名称等），版本接口里只有精简版。"""
    try:
        return await _civitai_get_json(session, f"/api/v1/models/{model_id}")
    except Exception as error:
        print(f"[Comfyui-MKTheme_2.0] Civitai model doc skipped: {error}")
        return None


async def _civitai_get_json(session, path):
    errors = []
    connection_failed = False
    not_found_seen = False
    transient_statuses = {403, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527}
    for mirror in CIVITAI_API_MIRRORS:
        url = f"{mirror}{path}"
        try:
            async with session.get(url) as response:
                if response.status == 200:
                    return await response.json()

                message = await response.text()
                errors.append(f"{mirror}: HTTP {response.status}")
                if response.status == 404:
                    not_found_seen = True
                    continue
                if response.status in transient_statuses:
                    connection_failed = True
                    continue
                raise web.HTTPBadGateway(text=f"Civitai 请求失败: HTTP {response.status} {message[:240]}")
        except (ClientError, TimeoutError, asyncio.TimeoutError) as error:
            connection_failed = True
            errors.append(f"{mirror}: {error}")
            continue

    if not_found_seen:
        raise web.HTTPNotFound(text="Civitai 未找到匹配信息。部分镜像可能不可用，但可用镜像返回的是未收录/未匹配；可以填入 Civitai URL/ID 手动绑定。")
    if connection_failed:
        raise web.HTTPBadGateway(text=f"Civitai API 镜像连接失败。已尝试: {', '.join(errors)}")
    raise web.HTTPNotFound(text=f"Civitai 未找到匹配信息。已尝试: {', '.join(errors)}")


async def _fetch_civitai_version_by_hash(session, hash_values):
    attempted = []
    for hash_value in hash_values:
        for variant in (hash_value, hash_value.lower()):
            if variant in attempted:
                continue
            attempted.append(variant)
            try:
                return await _civitai_get_json(session, f"/api/v1/model-versions/by-hash/{variant}")
            except web.HTTPNotFound:
                continue

    raise web.HTTPNotFound(text=f"Civitai 未找到相同模型。已尝试 {len(attempted)} 个常见 hash；如果 C 站文件 hash 记录不一致，请填入 Civitai URL/ID 手动绑定。")


def _parse_civitai_input(value):
    value = (value or "").strip()
    if not value:
        return None, ""
    if value.isdigit():
        return "model", value

    parsed = urlparse(value)
    query = parse_qs(parsed.query)
    version_id = (query.get("modelVersionId") or [""])[0]
    if version_id.isdigit():
        return "version", version_id

    parts = [part for part in parsed.path.split("/") if part]
    for index, part in enumerate(parts):
        if part == "models" and index + 1 < len(parts) and parts[index + 1].isdigit():
            return "model", parts[index + 1]
        if part == "model-versions" and index + 1 < len(parts) and parts[index + 1].isdigit():
            return "version", parts[index + 1]

    return None, ""


async def _fetch_civitai_version_by_input(session, value):
    kind, item_id = _parse_civitai_input(value)
    if not kind or not item_id:
        raise web.HTTPBadRequest(text="Civitai URL/ID 无效")

    if kind == "version":
        return await _civitai_get_json(session, f"/api/v1/model-versions/{item_id}")

    model_info = await _civitai_get_json(session, f"/api/v1/models/{item_id}")
    versions = model_info.get("modelVersions") or []
    if not versions:
        raise web.HTTPNotFound(text="Civitai 模型没有可用版本信息")

    version_info = versions[0]
    version_info["model"] = {
        "id": model_info.get("id"),
        "name": model_info.get("name"),
        "type": model_info.get("type"),
        "creator": model_info.get("creator"),
        "tags": model_info.get("tags"),
    }
    return version_info


def _referer_for(url):
    """图片 CDN（image.civitai.red 之类）按域名反推站点 Referer，避免防盗链 403。"""
    host = urlparse(url).netloc.lower()
    parts = host.split(".")
    if len(parts) >= 3 and parts[0] in ("image", "images", "img", "cdn", "static"):
        return f"https://{'.'.join(parts[1:])}/"
    return f"{CIVITAI_SITE_URL}/"


async def _download_civitai_image(session, image, model_path, model_id):
    if not image or not image.get("url"):
        return None

    urls = [image["url"]]
    if "/original=true/" in image["url"]:
        urls.append(re.sub(r"/original=true/", "/width=1024/", image["url"]))
        urls.append(re.sub(r"/original=true/", "/width=450/", image["url"]))

    last_error = ""
    for image_url in dict.fromkeys(urls):
        try:
            async with session.get(image_url, headers={"Referer": _referer_for(image_url)}) as response:
                if response.status >= 400:
                    last_error = f"HTTP {response.status}"
                    continue

                ext = _image_extension(image_url, response.headers.get("Content-Type"))
                target = _data_file("previews", f"{model_id}{ext}")
                temp_target = f"{target}.tmp"
                downloaded = 0

                try:
                    with open(temp_target, "wb") as file:
                        async for chunk in response.content.iter_chunked(1024 * 256):
                            downloaded += len(chunk)
                            if downloaded > CIVITAI_IMAGE_LIMIT:
                                raise web.HTTPBadGateway(text="Civitai 图片过大，已取消下载")
                            file.write(chunk)

                    os.replace(temp_target, target)
                    _remove_stored_previews(model_id, keep=target)
                except Exception:
                    try:
                        if os.path.exists(temp_target):
                            os.remove(temp_target)
                    finally:
                        raise
                return _safe_realpath(target)
        except (ClientError, TimeoutError, asyncio.TimeoutError) as error:
            last_error = str(error)
            continue

    raise web.HTTPBadGateway(text=f"Civitai 图片下载失败: {last_error or '所有图片地址均不可用'}")


async def _civitai_route(request):
    model_path = _decode_preview_token(request.match_info.get("token", ""))
    if Path(model_path).suffix.lower() not in MODEL_EXTENSIONS:
        raise web.HTTPNotFound()

    roots = _model_roots()
    if not os.path.isfile(model_path) or not _is_inside(model_path, roots):
        raise web.HTTPNotFound()

    try:
        try:
            body = await request.json()
        except Exception:
            body = {}

        civitai_input = str(body.get("model_url_or_id") or "").strip()
        model_id = _model_id(model_path)
        sha256 = ""
        timeout = ClientTimeout(total=CIVITAI_TIMEOUT_SECONDS, connect=12, sock_connect=12, sock_read=30)
        async with ClientSession(timeout=timeout, headers=CIVITAI_HEADERS, trust_env=True) as session:
            if civitai_input:
                payload = await _fetch_civitai_version_by_input(session, civitai_input)
                sha256, _hash_values = await asyncio.to_thread(_hash_candidates, model_path)
            else:
                sha256, hash_values = await asyncio.to_thread(_hash_candidates, model_path)
                payload = await _fetch_civitai_version_by_hash(session, hash_values)
            civitai_model_id = payload.get("modelId") or (payload.get("model") or {}).get("id")
            model_payload = await _fetch_civitai_model(session, civitai_model_id) if civitai_model_id else None

            image = _first_civitai_image(payload)
            image_error = ""
            try:
                image_path = await _download_civitai_image(session, image, model_path, model_id)
            except web.HTTPException as error:
                image_path = None
                image_error = getattr(error, "text", str(error))
                print(f"[Comfyui-MKTheme_2.0] Civitai image download failed for {os.path.basename(model_path)}: {image_error}")

        meta = _civitai_meta(model_path, sha256, payload, image, model_payload)
        info_path = _data_file("info", f"{model_id}.json")
        _write_text_atomic(info_path, json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
        info_text = _meta_to_text(meta)
    except web.HTTPException as error:
        print(f"[Comfyui-MKTheme_2.0] Civitai download failed for {os.path.basename(model_path)}: {getattr(error, 'text', error)}")
        raise
    except (ClientError, OSError, TimeoutError) as error:
        print(f"[Comfyui-MKTheme_2.0] Civitai download failed for {os.path.basename(model_path)}: {error}")
        raise web.HTTPBadGateway(text=f"Civitai 信息下载失败: {error}") from error

    return web.json_response({
        "kind": "json",
        "data": meta,
        "text": info_text,
        "info_url": f"/mk-theme-2/model-manager/info/{_preview_token(info_path)}",
        "preview_url": f"/mk-theme-2/model-manager/preview/{_preview_token(image_path)}" if image_path else None,
        "saved_image": f"previews/{os.path.basename(image_path)}" if image_path else "",
        "saved_info": f"info/{os.path.basename(info_path)}",
        "image_error": image_error,
    })


def register_model_manager_routes():
    global _ROUTES_REGISTERED
    if _ROUTES_REGISTERED:
        return

    routes = PromptServer.instance.routes
    routes.get("/mk-theme-2/model-manager/models")(_models_route)
    routes.get("/mk-theme-2/model-manager/preview/{token}")(_preview_route)
    routes.get("/mk-theme-2/model-manager/info/{token}")(_info_route)
    routes.post("/mk-theme-2/model-manager/save-info/{token}")(_save_info_route)
    routes.post("/mk-theme-2/model-manager/upload-preview/{token}")(_upload_preview_route)
    routes.post("/mk-theme-2/model-manager/civitai/{token}")(_civitai_route)
    _ROUTES_REGISTERED = True
    print("[Comfyui-MKTheme_2.0] Model manager routes registered", flush=True)
