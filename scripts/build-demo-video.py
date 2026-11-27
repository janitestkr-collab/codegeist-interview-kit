"""Compose the Codegeist 2026 Interview Loop Kit demo video (1920x1080 MP4, H.264)
from real live Atlassian screenshots + clean title/problem/architecture slides and
English narration captions. No music, no stock footage, no voice cloning.

Usage:
    F:/ContestTools/kwater-env/Scripts/python.exe scripts/build-demo-video.py docs/demo-frames.json docs/demo.mp4
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

W, H = 1920, 1080
BG = (15, 23, 42)          # Slate 900
SURFACE = (30, 41, 59)     # Slate 800
BORDER = (51, 65, 85)      # Slate 700
BLUE = (0, 82, 204)        # Atlassian Blue
BLUE_LIGHT = (76, 154, 255)
TEAL = (0, 184, 217)
GREEN = (54, 179, 126)
WHITE = (255, 255, 255)
MUTED = (148, 163, 184)
CAP_BG = (17, 24, 39)

FONTS = Path("C:/Windows/Fonts")


def load_font(names, size):
    for name in names:
        p = FONTS / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


F_BADGE = load_font(["segoeuib.ttf", "arialbd.ttf"], 22)
F_HERO = load_font(["segoeuib.ttf", "arialbd.ttf"], 72)
F_H1 = load_font(["segoeuib.ttf", "arialbd.ttf"], 42)
F_H2 = load_font(["segoeuib.ttf", "arialbd.ttf"], 30)
F_SUB = load_font(["segoeui.ttf", "arial.ttf"], 32)
F_BODY = load_font(["segoeui.ttf", "arial.ttf"], 26)
F_CAP = load_font(["segoeui.ttf", "arial.ttf"], 30)
F_SMALL = load_font(["segoeui.ttf", "arial.ttf"], 22)
F_MONO = load_font(["consolab.ttf", "consola.ttf"], 21)


def wrap_words(text, max_px, font, draw):
    lines = []
    for raw in str(text or "").split("\n"):
        line = ""
        for word in raw.split(" "):
            cand = (line + " " + word).strip()
            if line and draw.textlength(cand, font=font) > max_px:
                lines.append(line)
                line = word
            else:
                line = cand
        if line:
            lines.append(line)
    return lines


def draw_header_and_caption(img, step, headline, caption, idx, total):
    d = ImageDraw.Draw(img)
    # Top bar
    d.rectangle([0, 0, W, 118], fill=CAP_BG)
    d.rectangle([0, 116, W, 119], fill=BLUE)

    # Progress bar along very top
    prog_w = int(W * (idx + 1) / max(total, 1))
    d.rectangle([0, 0, prog_w, 6], fill=TEAL)

    d.text((56, 20), step, font=F_BADGE, fill=BLUE_LIGHT)
    d.text((56, 52), headline, font=F_H1, fill=WHITE)

    # Slide counter right
    counter = f"{idx + 1} / {total}"
    cw = d.textlength(counter, font=F_BADGE)
    d.text((W - cw - 56, 24), counter, font=F_BADGE, fill=MUTED)

    # Bottom caption bar
    cap_top = H - 122
    d.rectangle([0, cap_top, W, H], fill=CAP_BG)
    d.rectangle([0, cap_top, W, cap_top + 3], fill=BORDER)
    lines = wrap_words(caption, W - 120, F_CAP, d)[:2]
    y = cap_top + (122 - len(lines) * 40) // 2
    for line in lines:
        lw = d.textlength(line, font=F_CAP)
        d.text(((W - lw) // 2, y), line, font=F_CAP, fill=WHITE)
        y += 40


def render_title(slide):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    # Subtle accent bars
    d.rectangle([0, 0, W, 10], fill=BLUE)
    d.rectangle([0, H - 10, W, H], fill=TEAL)

    badge = slide.get("badge", "")
    bw = d.textlength(badge, font=F_BADGE)
    bx = (W - bw) // 2
    d.rounded_rectangle([bx - 22, 190, bx + bw + 22, 236], radius=22, fill=SURFACE, outline=BLUE_LIGHT, width=2)
    d.text((bx, 199), badge, font=F_BADGE, fill=BLUE_LIGHT)

    y = 285
    for line in wrap_words(slide["headline"], W - 260, F_HERO, d):
        lw = d.textlength(line, font=F_HERO)
        d.text(((W - lw) // 2, y), line, font=F_HERO, fill=WHITE)
        y += 88

    y += 12
    for line in wrap_words(slide.get("subtitle", ""), W - 320, F_SUB, d):
        lw = d.textlength(line, font=F_SUB)
        d.text(((W - lw) // 2, y), line, font=F_SUB, fill=TEAL)
        y += 46

    bullets = slide.get("bullets", [])
    if bullets:
        box_w = 1320
        box_x = (W - box_w) // 2
        box_y = y + 52
        box_h = len(bullets) * 56 + 44
        d.rounded_rectangle([box_x, box_y, box_x + box_w, box_y + box_h], radius=16, fill=SURFACE, outline=BORDER, width=2)
        by = box_y + 26
        for b in bullets:
            d.ellipse([box_x + 34, by + 11, box_x + 48, by + 25], fill=GREEN)
            d.text((box_x + 68, by), b, font=F_BODY, fill=WHITE)
            by += 56
    return img


def render_bullets(slide, idx, total):
    img = Image.new("RGB", (W, H), BG)
    draw_header_and_caption(img, slide["step"], slide["headline"], slide["caption"], idx, total)
    d = ImageDraw.Draw(img)

    cards = slide["cards"]
    gap = 36
    margin = 72
    card_w = (W - 2 * margin - gap * (len(cards) - 1)) // len(cards)
    card_y = 200
    card_h = 620

    for i, c in enumerate(cards):
        x = margin + i * (card_w + gap)
        accent = tuple(c["color"])
        d.rounded_rectangle([x, card_y, x + card_w, card_y + card_h], radius=18, fill=SURFACE, outline=BORDER, width=2)
        d.rounded_rectangle([x, card_y, x + card_w, card_y + 12], radius=6, fill=accent)

        tag = c["tag"]
        d.text((x + 32, card_y + 42), tag, font=F_BADGE, fill=accent)

        ty = card_y + 92
        for line in wrap_words(c["title"], card_w - 64, F_H2, d):
            d.text((x + 32, ty), line, font=F_H2, fill=WHITE)
            ty += 42

        by = ty + 28
        for line in wrap_words(c["body"], card_w - 64, F_BODY, d):
            d.text((x + 32, by), line, font=F_BODY, fill=MUTED)
            by += 38
    return img


def render_screen(slide, docs_dir, idx, total):
    img = Image.new("RGB", (W, H), BG)
    draw_header_and_caption(img, slide["step"], slide["headline"], slide["caption"], idx, total)

    shot_path = docs_dir / slide["image"]
    shot = Image.open(shot_path).convert("RGB")

    # Fit inside central viewport (below header 119, above caption H-122) with padding
    avail_w = W - 120
    avail_h = (H - 122) - 119 - 44
    scale = min(avail_w / shot.width, avail_h / shot.height)
    new_w = int(shot.width * scale)
    new_h = int(shot.height * scale)
    resized = shot.resize((new_w, new_h), Image.Resampling.LANCZOS)

    px = (W - new_w) // 2
    py = 119 + ((H - 122 - 119) - new_h) // 2

    d = ImageDraw.Draw(img)
    # Subtle drop border
    d.rounded_rectangle([px - 6, py - 6, px + new_w + 6, py + new_h + 6], radius=12, fill=(8, 12, 24), outline=BORDER, width=2)
    img.paste(resized, (px, py))
    return img


def render_architecture(slide, idx, total):
    img = Image.new("RGB", (W, H), BG)
    draw_header_and_caption(img, slide["step"], slide["headline"], slide["caption"], idx, total)
    d = ImageDraw.Draw(img)

    def box(x, y, w, h, title, lines, outline=BLUE_LIGHT, fill=SURFACE):
        d.rounded_rectangle([x, y, x + w, y + h], radius=14, fill=fill, outline=outline, width=2)
        d.text((x + 22, y + 18), title, font=F_H2, fill=WHITE)
        ly = y + 64
        for ln in lines:
            d.text((x + 22, ly), ln, font=F_SMALL, fill=MUTED)
            ly += 30

    # Column 1: Sources
    box(70, 190, 420, 210, "Atlassian Inputs", [
        "• Confluence JD Page (REST v2)",
        "• Jira Candidate Issue (REST v3)",
        "• Interviewer Comments (ADF)",
        "• Zero external data imports"
    ], outline=TEAL)

    box(70, 440, 420, 250, "Hard Guardrails", [
        "• Never auto-decides hiring",
        "  (DRAFT_PENDING_HUMAN_APPROVAL)",
        "• 6 Protected-Characteristic",
        "  Do-Not-Ask alternatives",
        "• Vague-phrase & bias detector",
        "• Human AccountId + timestamp"
    ], outline=GREEN)

    # Column 2: Shared Forge Core
    box(580, 190, 620, 500, "Forge Node.js 24 Runtime (Zero Egress)", [
        "Shared Action Primitives (manifest.yml):",
        "  1. build-interview-kit (CREATE)",
        "  2. analyze-candidate-feedback (UPDATE)",
        "  3. get-interview-kit (GET)",
        "",
        "Pure Domain Engines (9/9 unit tests PASS):",
        "  • kitEngine.js — 4 competencies, 2 STAR Qs,",
        "    follow-ups, 1–4 anchored rubric",
        "  • feedbackEngine.js — evidence grouping,",
        "    vague flags, calibration splits, bias flags",
        "",
        "Atlassian-Only Persistence:",
        "  • @forge/kvs + Jira issue properties"
    ], outline=BLUE_LIGHT)

    # Column 3: 3 Surfaces
    box(1290, 190, 560, 150, "1. Jira Issue Panel (UI Kit v12)", [
        "• Native @forge/react 3-tab workflow",
        "• Kit, Evidence Matrix, Human Approval"
    ], outline=BLUE_LIGHT)

    box(1290, 365, 560, 150, "2. Rovo Agent (rovo:agent)", [
        "• \"Interview Kit Builder\" inside Rovo Chat",
        "• Confirmation-gated live action execution"
    ], outline=TEAL)

    box(1290, 540, 560, 150, "3. Atlassian MCP (rovo:mcp)", [
        "• \"Interview Loop Kit MCP\" tool server",
        "• Exposes all 3 actions to MCP clients"
    ], outline=(159, 143, 239))

    # Arrows
    for ay in [295, 560]:
        d.line([490, ay, 580, ay], fill=TEAL, width=4)
    for ay in [265, 440, 615]:
        d.line([1200, ay, 1290, ay], fill=BLUE_LIGHT, width=4)

    # Bottom verification badge strip
    d.rounded_rectangle([70, 740, 1850, 880], radius=14, fill=(20, 44, 36), outline=GREEN, width=2)
    d.text((100, 764), "VERIFIED LIVE ON ONE-ATLAS-OIPT.ATLASSIAN.NET  (Version 2.2.0 • Eligible for Runs on Atlassian)", font=F_H2, fill=GREEN)
    d.text((100, 814), "App ID: ari:cloud:ecosystem::app/538f857b-bca0-4b20-b250-deea853c2eb9   |   Zero external egress   |   $0 free-tier usage (<0.001%)", font=F_MONO, fill=WHITE)
    return img


def main():
    spec_path = Path(sys.argv[1]).resolve()
    out_path = Path(sys.argv[2]).resolve()
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    docs_dir = spec_path.parent
    slides = spec["slides"]
    total = len(slides)

    work = Path(tempfile.mkdtemp(prefix="ilkit_vid_"))
    try:
        frame_entries = []
        for idx, slide in enumerate(slides):
            kind = slide["type"]
            if kind == "title":
                img = render_title(slide)
            elif kind == "bullets":
                img = render_bullets(slide, idx, total)
            elif kind == "screen":
                img = render_screen(slide, docs_dir, idx, total)
            elif kind == "architecture":
                img = render_architecture(slide, idx, total)
            else:
                raise SystemExit(f"Unknown slide type: {kind}")

            frame_file = work / f"{idx:03d}-{slide['id']}.png"
            img.save(frame_file)
            frame_entries.append((frame_file, float(slide["duration"])))

        concat_file = work / "concat.txt"
        with concat_file.open("w", encoding="utf-8") as f:
            for p, dur in frame_entries:
                f.write(f"file '{p.as_posix()}'\n")
                f.write(f"duration {dur:.3f}\n")
            f.write(f"file '{frame_entries[-1][0].as_posix()}'\n")

        out_path.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([
            "ffmpeg", "-y", "-loglevel", "error",
            "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-vf", f"fps={spec.get('fps', 25)},format=yuv420p",
            "-c:v", "libx264", "-preset", "medium", "-crf", "22",
            "-movflags", "+faststart",
            str(out_path)
        ], check=True)

        total_sec = sum(d for _, d in frame_entries)
        size_mb = out_path.stat().st_size / (1024 * 1024)
        print(f"BUILT {out_path}: {total_sec:.1f}s ({int(total_sec//60)}:{int(total_sec%60):02d}), {len(frame_entries)} slides, {size_mb:.2f} MB")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
