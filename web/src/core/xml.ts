import { ModError } from "./errors";

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Small reader for model files. Workers have no DOMParser, and text content is not needed. */
export function parseXml(text: string): XmlNode {
  const top: XmlNode = { tag: "", attrs: {}, children: [] };
  const open = [top];
  const skip = (from: number, end: string) => {
    const at = text.indexOf(end, from);
    if (at < 0) throw new ModError("bad-model", "cut off");
    return at + end.length;
  };
  let at = 0;
  while ((at = text.indexOf("<", at)) >= 0) {
    if (text.startsWith("<!--", at)) at = skip(at, "-->");
    else if (text.startsWith("<![CDATA[", at)) at = skip(at, "]]>");
    else if (text[at + 1] === "?" || text[at + 1] === "!") at = skip(at, ">");
    else if (text[at + 1] === "/") {
      const end = skip(at, ">");
      if (open.length < 2 || open.pop()!.tag !== text.slice(at + 2, end - 1).trim()) {
        throw new ModError("bad-model", "tags do not match");
      }
      at = end;
    } else {
      const name = /[^\s/>]+/y;
      name.lastIndex = at + 1;
      const node: XmlNode = { tag: name.exec(text)?.[0] ?? "", attrs: {}, children: [] };
      if (!node.tag) throw new ModError("bad-model", "empty tag");
      at = name.lastIndex;
      const attr = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
      for (;;) {
        attr.lastIndex = at;
        const m = attr.exec(text);
        if (!m) break;
        node.attrs[m[1]] = (m[2] ?? m[3]).replace(/&(\w+);/g, (all, e) => ENTITIES[e] ?? all);
        at = attr.lastIndex;
      }
      const close = /\s*(\/?)>/y;
      close.lastIndex = at;
      const m = close.exec(text);
      if (!m) throw new ModError("bad-model", `broken tag ${node.tag}`);
      at = close.lastIndex;
      open[open.length - 1].children.push(node);
      if (!m[1]) open.push(node);
    }
  }
  if (open.length !== 1 || !top.children.length) throw new ModError("bad-model", "cut off");
  return top.children[0];
}

export function* descend(node: XmlNode, tag: string): Generator<XmlNode> {
  if (node.tag === tag) yield node;
  for (const c of node.children) yield* descend(c, tag);
}

export const child = (node: XmlNode, tag: string) => node.children.find((c) => c.tag === tag);
