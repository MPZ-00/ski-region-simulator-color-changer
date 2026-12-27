# Ski Region Simulator color changer
Repaints the PistenBully 600 Polar and its tiller in Ski Region Simulator. Pick any colors you like and each one shows up in the shop as its own item, next to the original blue.

![White, red and yellow versions of the snowcat and tiller](docs/preview.png)

There are two ways to use it: a page in your browser, or a Python script. You need the original mods for both, by the Austrian Modding Team, robyb19 and Snowman73. They are not included here. One mod alone is fine too.

## In the browser
Open `color-changer.html`, drop your mod zips on the snow, pick your colors and save the finished zips. The page works offline and never sends your files anywhere.

To build it yourself, install [Node.js](https://nodejs.org) 22 or newer, then:

```
cd web
npm ci
npm run build
```

The finished page is `web/dist/color-changer.html`.

### Other mods
The page also takes mods it doesn't know, such as packs with several machines. Drop the zip, pick a machine and click its paint. Marked parts turn pink, a second click takes them out again. Then choose colors as usual.

- Only the machine you picked gets new shop items. The rest of the pack stays as it is.
- To paint another machine from the same pack, drop the finished zip again.
- Lettering and stickers keep their color.
- Parts that share the same spot in a texture change together.

## With the script
You need [uv](https://docs.astral.sh/uv/getting-started/installation/), which fetches Python and the packages for you.

1. Put the original mod zips into `mods/`. No need to unpack them.
2. Run `uv run recolor.py white red`
3. Back up your savegame. Then copy the zips from `copy-to-game/` into the game's mods folder and replace the old ones.

Without uv, install Python 3.10 or newer, run `pip install "pillow>=11.3" numpy numba` once, and type `python` instead of `uv run`.

## Colors
Built in: white, black, red, orange, yellow, green. For anything else, give it a name and a color code:

```
uv run recolor.py white "dark green=#0B3D2E"
```

Lettering turns black or white, whichever is easier to read on the paint. To choose it yourself, add a second code after a slash:

```
uv run recolor.py yellow=#F0B400/#D8DCE0
```

Pictures of each color land in `previews/`. `uv run recolor.py --help` shows the remaining options.

## Questions
**Can I have several colors at once?**  
Yes. All colors sit in the same zip and show up as separate shop items. You can buy one of each.

**Do I have to rename the original?**  
No. The new zip has the same name on purpose and still contains the blue one. Replace the old zip and don't keep both in the mods folder.

**Can I add a color later?**  
Yes, but list all colors again. The zips are rebuilt from scratch, so a color you leave out is gone from the shop. Sell those machines first.

## How it works
The original paint is blue. For every texture pixel it works out how much of it is blue paint and swaps that part for your color. Snow, dirt and shading stay. The logos are separate images and get refilled.

Each color gets its own textures, model file and shop entry inside the same mod, so the mod's scripts load only once.

## Other mods with the script
The script only knows these two mods. Another one needs an entry in `mods.json`: its textures, the blue they are painted with, and its logo files. This only works for mods with blue paint.

## License
The code is AGPL-3.0, see [LICENSE](LICENSE). The mods belong to their authors. Ask them before you share recolored versions.
