#!/usr/bin/env python3
"""从夜航横幅 docs/media/banner.png 可复现地生成纸本浅色横幅 docs/media/banner-light.png。

原理与色彩依据：
1. 配色严格取自 src/styles/prototype.css 的纸本（默认）与夜航（data-theme="night"）真实 CSS 变量：
   - 纸本底色 --paper:     #F4F5F2  (夜航 #122029)
   - 主墨色   --ink:       #1C2A35  (夜航 #E4DFD1)
   - 次要文字 --secondary: #5B6871  (夜航 #A3AEB4)
   - 强调玫红 --now:       #C8206A  (夜航 #EC5C97)
2. 为彻底消除普通反色/阈值抠图产生的暗色毛边、脏光晕与抗锯齿损失：
   - 先将前景包围盒外侧真实背景插值并做大半径高斯平滑，重建逐像素深色背景场 B_dark(x, y)；
   - 在各语义分区内沿前景纯色方向向量 (C_dark - B_dark) 正交投影解出亚像素抗锯齿覆盖率 alpha(x, y)；
   - 在帆船与海平线交界处采用双基色（墨色 + 玫红）非负最小二乘解混，保留两层交接细节；
   - 在叠加了纸本微暗角（对应 prototype.css --vignette）与细腻纸纤维肌理的浅色纸底 B_light(x, y) 上重新合成。

用法（在仓库根目录执行）：
    python docs/media/src/make-banner-light.py
"""

from __future__ import annotations

from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

# ── 纸本（light）主题精确 CSS 变量（取自 src/styles/prototype.css:3,2207） ──
LIGHT_PAPER = np.array([0xF4, 0xF5, 0xF2], dtype=np.float64)      # #F4F5F2
LIGHT_INK = np.array([0x1C, 0x2A, 0x35], dtype=np.float64)        # #1C2A35
LIGHT_SECONDARY = np.array([0x5B, 0x68, 0x71], dtype=np.float64)  # #5B6871
LIGHT_NOW = np.array([0xC8, 0x20, 0x6A], dtype=np.float64)        # #C8206A

# ── 原图（夜航）实测前景基准纯色（与 prototype.css:2210 夜航变量一致） ──
DARK_INK_REF = np.array([235.0, 233.0, 228.0], dtype=np.float64)        # ~#E4DFD1 + 纸纹高光
DARK_SECONDARY_REF = np.array([164.0, 179.0, 185.0], dtype=np.float64)  # ~#A3AEB4
DARK_NOW_REF = np.array([236.0, 95.0, 152.0], dtype=np.float64)         # ~#EC5C97

# 前景区域包围盒：(y0, y1, x0, x1)
FG_BOXES = [
    (30, 295, 580, 1020),   # 书法「潮线」 + TIDELINE
    (285, 488, 260, 1365),  # 玫红帆船 + 海平线 + 水下细波纹与倒影
    (520, 600, 440, 1140),  # 标语「让今天的推进，接上长远的方向。」
    (610, 660, 680, 920),   # 底部「Obsidian 插件」
]


def estimate_dark_background(arr: np.ndarray) -> np.ndarray:
    """挖除前景包围盒并由两侧背景平滑插值 + 高斯低通滤波，重建无前景的夜航背景场。"""
    bg = arr.copy()
    for y0, y1, x0, x1 in FG_BOXES:
        left = arr[y0:y1, x0 - 24 : x0].mean(axis=1, keepdims=True)
        right = arr[y0:y1, x1 : x1 + 24].mean(axis=1, keepdims=True)
        t = np.linspace(0.0, 1.0, x1 - x0, dtype=np.float64)[None, :, None]
        bg[y0:y1, x0:x1] = (1.0 - t) * left + t * right

    channels = []
    for c in range(3):
        ch_img = Image.fromarray(bg[:, :, c].clip(0, 255).astype(np.uint8))
        blurred = ch_img.filter(ImageFilter.GaussianBlur(radius=28))
        channels.append(np.array(blurred, dtype=np.float64))
    return np.stack(channels, axis=2)


def build_light_paper_canvas(height: int, width: int, seed: int = 7) -> np.ndarray:
    """构建带极柔和暗角（--vignette）与细腻纸纤维肌理的 #F4F5F2 纸本底图。"""
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float64)
    # 对应 prototype.css:2207 radial-gradient(ellipse 78% 70% at 50% 46%, transparent 58%, rgba(70,58,40,.07) 100%) * 0.32
    nx = (xx / width - 0.50) / 0.78
    ny = (yy / height - 0.46) / 0.70
    r = np.sqrt(nx * nx + ny * ny)
    vig_t = np.clip((r - 0.58) / (1.0 - 0.58), 0.0, 1.0) ** 1.5
    vig_alpha = vig_t * (0.07 * 0.34)
    vignette_tint = np.array([70.0, 58.0, 40.0], dtype=np.float64)

    canvas = LIGHT_PAPER[None, None, :] * (1.0 - vig_alpha[:, :, None]) + vignette_tint[None, None, :] * vig_alpha[:, :, None]

    # 右上微暖天光呼应原横幅构图（幅度约 +1.8 灰度级，柔和自然）
    gx = (xx / width - 0.75) / 0.24
    gy = (yy / height - 0.20) / 0.28
    glow = np.exp(-0.5 * (gx * gx + gy * gy))
    canvas += glow[:, :, None] * np.array([2.0, 2.0, 1.6], dtype=np.float64)

    # 低频水彩纸斑驳感（--mottle）+ 轻柔纸纹（控制幅度使 PNG 保持无损且 < 350 KB）
    rng = np.random.default_rng(seed)
    raw_noise = rng.normal(0.0, 1.0, size=(height, width))
    noise_u8 = np.clip(raw_noise * 32.0 + 128.0, 0, 255).astype(np.uint8)
    mottle = (np.array(Image.fromarray(noise_u8).filter(ImageFilter.GaussianBlur(radius=18)), dtype=np.float64) - 128.0) / 32.0
    fiber = (np.array(Image.fromarray(noise_u8).filter(ImageFilter.GaussianBlur(radius=1.6)), dtype=np.float64) - 128.0) / 32.0

    paper_tex = mottle * 2.4 + fiber * 0.85
    canvas += paper_tex[:, :, None] * np.array([0.95, 0.95, 0.88], dtype=np.float64)
    return np.clip(canvas, 0.0, 255.0)


def project_alpha(patch: np.ndarray, bg_patch: np.ndarray, fg_dark_ref: np.ndarray, floor: float = 0.018) -> np.ndarray:
    """沿 (fg_dark_ref - bg_patch) 方向正交投影解出干净的标量不透明度 alpha in [0, 1]。"""
    v = fg_dark_ref[None, None, :] - bg_patch
    denom = np.sum(v * v, axis=2) + 1e-8
    raw = np.sum((patch - bg_patch) * v, axis=2) / denom
    alpha = np.clip((raw - floor) / (1.0 - floor), 0.0, 1.0)
    return alpha


def unmix_two_colors(patch: np.ndarray, bg_patch: np.ndarray, fg1_ref: np.ndarray, fg2_ref: np.ndarray, floor: float = 0.016) -> tuple[np.ndarray, np.ndarray]:
    """在海平线与帆船交界区同时解混墨色分量 alpha1 与玫红分量 alpha2。"""
    delta = patch - bg_patch
    v1 = fg1_ref[None, None, :] - bg_patch
    v2 = fg2_ref[None, None, :] - bg_patch

    g11 = np.sum(v1 * v1, axis=2)
    g12 = np.sum(v1 * v2, axis=2)
    g22 = np.sum(v2 * v2, axis=2)
    b1 = np.sum(delta * v1, axis=2)
    b2 = np.sum(delta * v2, axis=2)

    det = g11 * g22 - g12 * g12 + 1e-8
    a1 = (g22 * b1 - g12 * b2) / det
    a2 = (g11 * b2 - g12 * b1) / det

    # 对负分量回退到单基色正交投影（对应纯墨色或纯玫红像素）
    only1 = np.sum(delta * v1, axis=2) / (g11 + 1e-8)
    only2 = np.sum(delta * v2, axis=2) / (g22 + 1e-8)

    use_only1 = (a2 <= 0.02) & (a1 > 0.0)
    use_only2 = (a1 <= 0.02) & (a2 > 0.0)
    a1 = np.where(use_only1, only1, np.maximum(a1, 0.0))
    a2 = np.where(use_only1, 0.0, a2)
    a2 = np.where(use_only2, only2, np.maximum(a2, 0.0))
    a1 = np.where(use_only2, 0.0, a1)

    a1 = np.clip((a1 - floor) / (1.0 - floor), 0.0, 1.0)
    a2 = np.clip((a2 - floor) / (1.0 - floor), 0.0, 1.0)

    total = a1 + a2
    over = total > 1.0
    safe_total = np.maximum(total, 1e-8)
    a1 = np.where(over, a1 / safe_total, a1)
    a2 = np.where(over, a2 / safe_total, a2)
    return a1, a2


def blend_single(out: np.ndarray, arr: np.ndarray, bg_dark: np.ndarray, box: tuple[int, int, int, int], fg_dark_ref: np.ndarray, fg_light: np.ndarray, floor: float = 0.018, gain: float = 1.0) -> None:
    y0, y1, x0, x1 = box
    alpha = project_alpha(arr[y0:y1, x0:x1], bg_dark[y0:y1, x0:x1], fg_dark_ref, floor=floor)
    if gain != 1.0:
        alpha = np.clip(alpha * gain, 0.0, 1.0)
    base = out[y0:y1, x0:x1]
    out[y0:y1, x0:x1] = base * (1.0 - alpha[:, :, None]) + fg_light[None, None, :] * alpha[:, :, None]


def generate_banner_light(repo_root: Path) -> Path:
    src_path = repo_root / "docs" / "media" / "banner.png"
    dst_path = repo_root / "docs" / "media" / "banner-light.png"

    im = Image.open(src_path).convert("RGB")
    arr = np.array(im, dtype=np.float64)
    h, w, _ = arr.shape

    bg_dark = estimate_dark_background(arr)
    out = build_light_paper_canvas(h, w, seed=7)

    # 1. 书法「潮线」 -> --ink (#1C2A35)
    blend_single(out, arr, bg_dark, (34, 234, 590, 1010), DARK_INK_REF, LIGHT_INK, floor=0.020, gain=1.02)

    # 2. 英文副标「T I D E L I N E」 -> --secondary (#5B6871)
    blend_single(out, arr, bg_dark, (235, 288, 675, 1005), DARK_SECONDARY_REF, LIGHT_SECONDARY, floor=0.022, gain=1.05)

    # 3. 海平线 + 玫红帆船 + 水下细波纹与倒影 (y=288..488, x=260..1365)
    y0, y1, x0, x1 = 288, 488, 260, 1365
    sub_arr = arr[y0:y1, x0:x1]
    sub_bg = bg_dark[y0:y1, x0:x1]
    a_ink, a_now = unmix_two_colors(sub_arr, sub_bg, DARK_INK_REF, DARK_NOW_REF, floor=0.014)
    # 帆船高光像素（G/B 略高于基准玫红）不应混入深墨色：仅在帆船框内吃水线以上及明显偏红像素纯走玫红通道
    only_now_proj = project_alpha(sub_arr, sub_bg, DARK_NOW_REF, floor=0.014)
    yy_abs = np.arange(y0, y1)[:, None]
    xx_abs = np.arange(x0, x1)[None, :]
    in_sail_upper = (yy_abs < 418) & (xx_abs >= 748) & (xx_abs <= 886)
    clearly_pink = ((sub_arr[:, :, 0] - sub_bg[:, :, 0]) - (sub_arr[:, :, 1] - sub_bg[:, :, 1])) > 28.0
    pure_boat = in_sail_upper | clearly_pink
    a_now = np.where(pure_boat, only_now_proj, a_now)
    a_ink = np.where(pure_boat, 0.0, a_ink)
    # 轻微增强水下极淡波纹在浅色纸面上的可读度，同时保持主线与帆船饱和度自然
    ripple_band = np.zeros_like(a_ink, dtype=bool)
    ripple_band[434 - y0 : 485 - y0, :] = True
    a_ink = np.where(ripple_band, np.clip(a_ink * 1.18, 0.0, 1.0), a_ink)
    a_now = np.where(ripple_band, np.clip(a_now * 1.20, 0.0, 1.0), a_now)

    base = out[y0:y1, x0:x1]
    out[y0:y1, x0:x1] = (
        base * (1.0 - a_ink[:, :, None] - a_now[:, :, None])
        + LIGHT_INK[None, None, :] * a_ink[:, :, None]
        + LIGHT_NOW[None, None, :] * a_now[:, :, None]
    )

    # 4. 标语「让今天的推进，接上长远的方向。」分段精确映射（字间完全无重叠）
    #    「让」(450..500) | 「今天的推进」(501..733) | 「，接上」(734..868) | 「长远的方向」(869..1096) | 「。」(1097..1125)
    blend_single(out, arr, bg_dark, (528, 592, 450, 501), DARK_INK_REF, LIGHT_INK, floor=0.020, gain=1.03)
    blend_single(out, arr, bg_dark, (528, 592, 501, 734), DARK_NOW_REF, LIGHT_NOW, floor=0.020, gain=1.04)
    blend_single(out, arr, bg_dark, (528, 592, 734, 869), DARK_INK_REF, LIGHT_INK, floor=0.020, gain=1.03)
    blend_single(out, arr, bg_dark, (528, 592, 869, 1097), DARK_NOW_REF, LIGHT_NOW, floor=0.020, gain=1.04)
    blend_single(out, arr, bg_dark, (528, 592, 1097, 1125), DARK_INK_REF, LIGHT_INK, floor=0.020, gain=1.03)

    # 5. 底部「Obsidian 插件」 -> --secondary (#5B6871)
    blend_single(out, arr, bg_dark, (618, 656, 685, 910), DARK_SECONDARY_REF, LIGHT_SECONDARY, floor=0.022, gain=1.06)

    out_u8 = np.clip(np.rint(out), 0, 255).astype(np.uint8)
    out_img = Image.fromarray(out_u8, mode="RGB")
    out_img.save(dst_path, format="PNG", optimize=True, compress_level=9)
    return dst_path


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[3]
    output = generate_banner_light(root)
    size_kb = output.stat().st_size / 1024.0
    print(f"Generated {output.relative_to(root)} ({size_kb:.1f} KB)")
    if size_kb > 500.0:
        raise SystemExit(f"ERROR: {output} exceeds 500 KB limit ({size_kb:.1f} KB)")
