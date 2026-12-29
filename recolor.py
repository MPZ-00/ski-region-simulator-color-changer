# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow>=11.3", "numpy", "numba"]
# ///
"""Repaint the PistenBully 600 mods for Ski Region Simulator.

Put the original mod zips into mods/, run this, then copy the zips from
copy-to-game/ into the game's mods folder. Every color becomes its own mod,
the original stays as it is.
"""
import argparse
import json
import re
import shutil
import tempfile
import unicodedata
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

import render

ROOT = Path(__file__).resolve().parent
# mods.json: "paint" maps a texture to the blue it is painted with, "printed" lists
# boxes (x0, y0, x1, y1) with lettering painted straight into the texture
CONFIG = json.loads((ROOT / "mods.json").read_text(encoding="utf-8"))
COLORS, MODS = CONFIG["colors"], CONFIG["mods"]
EXAMPLES = """examples:
  uv run recolor.py white red
  uv run recolor.py yellow=#F0B400/#D8DCE0 "dark green=#0B3D2E"

Without uv: pip install pillow numpy numba, then use python instead of uv run."""
LIGHT, DARK = (235, 235, 235), (14, 14, 15)


def lettering_for(color):
    """Light or dark, whichever has the higher WCAG contrast."""
    c = np.array(color) / 255
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    lum = lin @ np.array([0.2126, 0.7152, 0.0722])
    return DARK if (lum + 0.05) / 0.055 > 0.9 / (lum + 0.05) else LIGHT


def repaint(path, blue, color, lettering, printed):
    img = Image.open(path)
    alpha = img.getchannel("A") if "A" in img.getbands() else None
    px = np.asarray(img.convert("RGB")).astype(np.float32)
    blue, color = np.array(blue, np.float32), np.array(color, np.float32)

    # share of blue paint in each pixel, so snow, dirt and shading survive
    gap = px[..., 2] - px[..., 0]
    amount = (gap / (blue[2] - blue[0])).clip(0, 1)
    # bluish steel and lamp glass are pale, paint is saturated
    amount *= ((gap / np.maximum(px[..., 2], 1) - 0.3) / 0.15).clip(0, 1)
    amount[amount < 0.12] = 0
    if (amount > 0.5).mean() < 0.01:
        raise SystemExit(f"{path.name} is not painted blue, use the browser page for this version")
    rest = (px - amount[..., None] * blue).clip(0)

    # compression left color noise around the paint; warm parts (lamps, stickers) stay
    near = Image.fromarray((amount > 0).astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(13))
    noisy = (np.asarray(near) > 0) & (px[..., 0] - px[..., 2] < 60)
    grey = rest @ np.array([0.3, 0.59, 0.11], np.float32)
    rest[noisy] = grey[noisy][:, None]

    out = rest + amount[..., None] * color
    out = np.where(amount[..., None] > 0, np.minimum(out, np.maximum(color, rest)), out)
    for x0, y0, x1, y1 in printed:
        a = amount[y0:y1, x0:x1, None]
        out[y0:y1, x0:x1] = a * color + (1 - a) * np.array(lettering, np.float32)

    out = Image.fromarray(out.clip(0, 255).astype(np.uint8))
    if alpha is not None:
        out.putalpha(alpha)
    return out


def refill(path, color):
    alpha = Image.open(path).convert("RGBA").getchannel("A")
    out = Image.new("RGBA", alpha.size, color)
    out.putalpha(alpha)
    return out


def read(path):
    return path.read_bytes().decode("utf-8")


def write(path, text):
    path.write_bytes(text.encode("utf-8"))


def swap(text, old, new):
    text, n = re.subn(re.escape(old), lambda _: new, text, flags=re.I)
    if not n:
        raise SystemExit(f"'{old}' not found, is this the original mod?")
    return text


def add_color(mod, root, previews, label, slug, color, lettering):
    """Write the color's files into root and return its shop entry."""
    tag = lambda p: str(Path(p).with_stem(f"{Path(p).stem}_{slug}").as_posix())
    base = mod["vehicle"]
    model = read(root / f"{base}.i3d")

    for f, blue in mod["paint"].items():
        img = repaint(root / f, blue, color, lettering, mod["printed"].get(f, []))
        img.save(root / tag(f), optimize=True)
    for f in mod["logos"]:
        refill(root / f, lettering).save(root / tag(f), optimize=True)
    for f in [*mod["paint"], *mod["logos"]]:
        name = Path(f).name
        # the leading quote or slash keeps "logo.png" from matching a longer name
        lead = "/" if f.startswith("textures/") else '"'
        model = swap(model, f'{lead}{name}"', f'{lead}{Path(tag(f)).name}"')
    write(root / tag(f"{base}.i3d"), model)

    xml = swap(read(root / f"{base}.xml"), f"{base}.i3d", tag(f"{base}.i3d"))
    head, tail = xml.split("</name>", 1)
    head = re.sub(r"</(en|de)>", rf" {label}</\1>", head)
    write(root / tag(f"{base}.xml"), head + "</name>" + tail)

    with tempfile.TemporaryDirectory() as tmp:
        shot = Path(tmp) / "icon.png"
        render.main(str(root / tag(f"{base}.i3d")), str(shot), W=1024, H=1024,
                    modroot=str(root), **mod["camera"])
        Image.open(shot).convert("RGB").resize((256, 256), Image.LANCZOS).save(
            root / tag(mod["icon"]), "DDS", pixel_format="DXT1")
        Image.open(shot).save(previews / f"{Path(base).name}_{slug}.png")

    entry = re.search(r"[ \t]*<storeItem>.*?</storeItem>\r?\n", read(root / "modDesc.xml"), re.S).group()
    entry = entry.replace("</name>", f" - {label}</name>")
    entry = swap(entry, mod["icon"], tag(mod["icon"]))
    return swap(entry, f"{base}.xml", tag(f"{base}.xml"))


def titled(desc, label):
    """Put the color into the mod's title, or the game's mod list shows the same name again and again."""
    return re.sub(r"<title>.*?</title>", lambda t: re.sub(
        r"\s*(?:\]\]>\s*)?</[a-z]{2}>", lambda end: f" - {label}{end[0]}", t[0]), desc, count=1, flags=re.S)


def find_mods(folder, tmp):
    """Unpack zips (or copy folders) and match them to MODS by content, not by name."""
    found = {}
    for i, item in enumerate(sorted(folder.iterdir())):
        work = Path(tmp) / str(i)
        if item.suffix.lower() == ".zip":
            with zipfile.ZipFile(item) as z:
                z.extractall(work)
        elif item.is_dir():
            shutil.copytree(item, work)
        else:
            continue
        for desc in work.rglob("modDesc.xml"):
            # related mods share the model path, so the painted files have to match too
            mod = next((m for m in MODS if all((desc.parent / f).is_file() for f in
                        [f"{m['vehicle']}.i3d", *m["paint"], *m["logos"]])), None)
            if mod is None:
                print(f"skipped {item.name}: this mod is not supported")
            elif read(desc).count("<storeItem>") > 1 or f"{mod['vehicle']}.xml".lower() not in read(desc).lower():
                raise SystemExit(f"{item.name} is already repainted, put the original mod into {folder}")
            elif mod["name"] in found:
                print(f"skipped {item.name}: same mod found twice")
            else:
                found[mod["name"]] = (mod, desc.parent)
    return list(found.values())


def build(mod, root, colors, out, previews):
    """Make one mod per color. They work next to each other and next to the original."""
    desc = read(root / "modDesc.xml")
    original = set(root.rglob("*"))
    for label, slug, *paint in colors:
        print(f"painting {mod['name']}, {label} ...")
        entry = add_color(mod, root, previews, label, slug, *paint)
        shop = re.sub(r"[ \t]*<storeItem>.*?</storeItem>\r?\n", lambda _: entry, desc, count=1, flags=re.S)
        write(root / "modDesc.xml", titled(shop, label))

        with zipfile.ZipFile(out / f"{mod['name']}_{slug}.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for p in sorted(root.rglob("*")):
                if p.is_file():
                    z.write(p, p.relative_to(root).as_posix())
        for p in set(root.rglob("*")) - original:
            p.unlink()
        write(root / "modDesc.xml", desc)


def to_slug(label):
    """File names stay plain ASCII, whatever the color is called in the shop."""
    text = label.lower().translate(str.maketrans(
        {"ß": "ss", "ł": "l", "ø": "o", "æ": "ae", "œ": "oe", "đ": "d"}))
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", text))


def parse(args):
    colors, seen = [], set()
    for arg in args:
        if arg.lower() in COLORS:
            arg = f"{arg}={COLORS[arg.lower()]}"
        m = re.fullmatch(r"([^\W\d_](?:[^\W_]| )*)=#?([0-9A-Fa-f]{6})(?:/#?([0-9A-Fa-f]{6}))?", arg)
        if not m:
            raise SystemExit(f"unknown color '{arg}'. Use one of {', '.join(COLORS)}, "
                             "or name=#RRGGBB, or name=#RRGGBB/#RRGGBB for paint/lettering")
        label = unicodedata.normalize("NFC", m[1].strip()).title()
        slug = to_slug(label)
        if not slug:
            raise SystemExit(f"color name '{label}' needs at least one Latin letter")
        if slug in seen:
            raise SystemExit(f"color '{label}' given twice")
        seen.add(slug)
        color = tuple(bytes.fromhex(m[2]))
        lettering = tuple(bytes.fromhex(m[3])) if m[3] else lettering_for(color)
        colors.append((label, slug, color, lettering))
    return colors


def main():
    ap = argparse.ArgumentParser(description=__doc__, epilog=EXAMPLES,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("colors", nargs="*", metavar="COLOR",
                    help=f"{', '.join(COLORS)}, or name=#RRGGBB, or name=#RRGGBB/#RRGGBB (paint/lettering)")
    ap.add_argument("-m", "--mods", type=Path, default=ROOT / "mods", help="folder with the original mods (default: mods)")
    ap.add_argument("-o", "--out", type=Path, default=ROOT / "copy-to-game", help="folder for the finished zips (default: copy-to-game)")
    ap.add_argument("-l", "--list", action="store_true", help="list the built-in colors")
    args = ap.parse_args()
    if args.list:
        for name, code in COLORS.items():
            print(f"{name:8} #{code}")
        return
    if not args.colors:
        ap.print_help()
        return
    colors = parse(args.colors)
    if not args.mods.is_dir():
        raise SystemExit(f"folder not found: {args.mods}")
    if args.out.resolve() == args.mods.resolve():
        raise SystemExit("--mods and --out must be different folders, or your originals get overwritten")

    with tempfile.TemporaryDirectory() as tmp:
        mods = find_mods(args.mods, tmp)
        if not mods:
            raise SystemExit(f"no supported mod found, put the original mod zips into {args.mods}")
        previews = ROOT / "previews"
        for d in (args.out, previews):
            d.mkdir(parents=True, exist_ok=True)
        for mod, root in mods:
            try:
                build(mod, root, colors, args.out, previews)
            except ValueError as e:
                raise SystemExit(f"{mod['name']}: {e}")
    print(f"\nDone. Copy the zips from this folder into the game's mods folder:\n  {args.out.resolve()}")


if __name__ == "__main__":
    main()
