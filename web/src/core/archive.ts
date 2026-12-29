import { deflateSync, inflateSync } from "fflate";
import { ModError } from "./errors";
import { checkPath, type Files, MAX_BYTES, MAX_FILES } from "./files";

interface Entry {
  path: string;
  name: Uint8Array;
  /** only the flag that says the name is UTF-8 */
  flags: number;
  /** DOS time and date */
  time: number;
  method: number;
  packed: Uint8Array;
  size: number;
  crc: number;
}

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Reads single files from a zip and appends new ones. Packs are too big to unpack and compress again. */
export class Archive implements Files {
  private readonly entries = new Map<string, Entry>();
  private readonly view: DataView;

  constructor(zip: Uint8Array) {
    this.view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const bad = (why: string) => new ModError("not-a-zip", why);
    let end = zip.length - 22;
    while (end >= 0 && end > zip.length - 65558 && this.view.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0 || this.view.getUint32(end, true) !== 0x06054b50) throw bad("no directory");
    const count = this.view.getUint16(end + 10, true);
    let at = this.view.getUint32(end + 16, true);
    const directory = at;
    if (count > MAX_FILES || at === 0xffffffff) throw new ModError("too-large");
    let total = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > end || this.view.getUint32(at, true) !== 0x02014b50) throw bad("broken directory");
      const u16 = (o: number) => this.view.getUint16(at + o, true);
      const u32 = (o: number) => this.view.getUint32(at + o, true);
      const next = at + 46 + u16(28) + u16(30) + u16(32);
      if (next > end) throw bad("broken directory");
      const nameBytes = zip.subarray(at + 46, at + 46 + u16(28));
      const name = new TextDecoder(u16(8) & 0x800 ? "utf-8" : "latin1").decode(nameBytes);
      const [method, length, size, start] = [u16(10), u32(20), u32(24), u32(42)];
      if (!/[\\/]$/.test(name)) {
        const path = checkPath(name);
        total += Math.max(size, length);
        if (total > MAX_BYTES) throw new ModError("too-large");
        if (u16(8) & 1 || (method !== 0 && method !== 8)) throw bad(`can't open ${name}`);
        if (start + 30 > directory || this.view.getUint32(start, true) !== 0x04034b50) throw bad("broken entry");
        const local = start + 30;
        const nameLength = this.view.getUint16(start + 26, true);
        // other programs trust this second copy of the name
        if (nameLength !== nameBytes.length || nameBytes.some((b, n) => zip[local + n] !== b)) throw bad("names differ");
        const body = local + nameLength + this.view.getUint16(start + 28, true);
        if (body + length > directory) throw bad("broken entry");
        const key = path.toLowerCase();
        if (this.entries.has(key)) throw bad(`${name} twice`);
        this.entries.set(key, {
          path,
          name: nameBytes,
          flags: u16(8) & 0x800,
          time: u32(12),
          method,
          packed: zip.subarray(body, body + length),
          size,
          crc: u32(16),
        });
      }
      at = next;
    }
    this.enter();
  }

  /** Some downloads wrap the mod in a folder. The game needs it at the top. */
  private enter() {
    if (this.entries.has("moddesc.xml")) return;
    const inner = [...this.entries.keys()].filter((k) => k.endsWith("/moddesc.xml"));
    if (inner.length !== 1) return;
    const root = inner[0].slice(0, -"moddesc.xml".length);
    const depth = root.split("/").length - 1;
    for (const [key, e] of [...this.entries]) {
      this.entries.delete(key);
      if (!key.startsWith(root)) continue;
      let from = 0;
      for (let n = 0; n < depth; from++) if (e.name[from] === 47 || e.name[from] === 92) n++;
      this.entries.set(key.slice(root.length), { ...e, path: e.path.split("/").slice(depth).join("/"), name: e.name.subarray(from) });
    }
  }

  has(path: string): boolean {
    return this.entries.has(path.toLowerCase());
  }

  get(path: string): Uint8Array {
    const e = this.entries.get(path.toLowerCase());
    if (!e) throw new ModError("bad-model", `missing ${path}`);
    let data = e.packed;
    try {
      if (e.method === 8) data = inflateSync(e.packed, { out: new Uint8Array(e.size) });
    } catch (error) {
      throw new ModError("not-a-zip", String(error));
    }
    // the size in the zip can be wrong, and the data is cut off without an error then
    if (crc32(data) !== e.crc) throw new ModError("not-a-zip", `${path} is damaged`);
    return data;
  }

  names(): string[] {
    return [...this.entries.values()].map((e) => e.path);
  }

  /**
   * The same zip with more files and without the dropped ones. A file that already exists is replaced.
   * Headers are written new, since old ones can hold a second name or a link that was never checked.
   */
  append(files: Map<string, Uint8Array>, drop: Iterable<string> = []): Uint8Array<ArrayBuffer> {
    const all = new Map(this.entries);
    for (const path of drop) all.delete(path.toLowerCase());
    for (const [name, data] of files) {
      const stored = name.endsWith(".png");
      all.set(name.toLowerCase(), {
        path: name,
        name: new TextEncoder().encode(checkPath(name)),
        flags: 0x800,
        time: 0x210000, // 1980-01-01, the first valid date
        method: stored ? 0 : 8,
        packed: stored ? data : deflateSync(data, { level: 6 }),
        size: data.length,
        crc: crc32(data),
      });
    }
    const parts: Uint8Array[] = [];
    const records: Uint8Array[] = [];
    let start = 0;
    for (const f of all.values()) {
      const local = new Uint8Array(30 + f.name.length);
      const l = new DataView(local.buffer);
      l.setUint32(0, 0x04034b50, true);
      l.setUint16(4, 20, true);
      l.setUint16(6, f.flags, true);
      l.setUint16(8, f.method, true);
      l.setUint32(10, f.time, true);
      l.setUint32(14, f.crc, true);
      l.setUint32(18, f.packed.length, true);
      l.setUint32(22, f.size, true);
      l.setUint16(26, f.name.length, true);
      local.set(f.name, 30);
      const record = new Uint8Array(46 + f.name.length);
      const r = new DataView(record.buffer);
      r.setUint32(0, 0x02014b50, true);
      r.setUint16(4, 20, true);
      record.set(local.subarray(4, 30), 6);
      r.setUint32(42, start, true);
      record.set(f.name, 46);
      parts.push(local, f.packed);
      records.push(record);
      start += local.length + f.packed.length;
    }
    const count = records.length;
    const size = records.reduce((n, r) => n + r.length, 0);
    if (count > 0xfffe || start + size > 0xfffffffe) throw new ModError("too-large");
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, count, true);
    e.setUint16(10, count, true);
    e.setUint32(12, size, true);
    e.setUint32(16, start, true);
    const out = new Uint8Array(start + size + end.length);
    let to = 0;
    for (const p of [...parts, ...records, end]) {
      out.set(p, to);
      to += p.length;
    }
    return out;
  }
}
