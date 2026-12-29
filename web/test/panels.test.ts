import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { Archive } from "../src/core/archive";
import { readModel } from "../src/core/model";
import { type Cut, cutModel, cutText, partAt } from "../src/core/panels";

// a roof in the middle with two walls hanging from it, one on each side, all welded together
const vertices = [[-1, 1, 0], [1, 1, 0], [1, 1, 2], [-1, 1, 2], [-1, 0, 0], [-1, 0, 2], [1, 0, 0], [1, 0, 2]];
const faces = ["0 2 1", "0 3 2", "0 4 5", "0 5 3", "1 2 7", "1 7 6"];
const file = (subsets: string) => `<i3D><Files><File fileId="1" filename="grey.png"/></Files>
<Materials><Material name="body" materialId="7" ambientColor="1 1 1"><Texture fileId="1"/></Material><Material name="other" materialId="9" diffuseColor="1 0 0 1"/></Materials>
<Shapes><IndexedTriangleSet name="s" shapeId="1"><Vertices count="8">${vertices.map((v) => `<v p="${v.join(" ")}" n="0 1 0"/>`).join("")}</Vertices>
<Triangles count="6">${faces.map((f) => `<t vi="${f}"/>`).join("\n")}</Triangles>${subsets}</IndexedTriangleSet></Shapes>
<Scene><Shape name="s" shapeId="1" nodeId="1" materialIds="7"/><Shape name="twin" shapeId="1" nodeId="2" materialIds="9"/></Scene></i3D>`;
const SUBSETS = '<Subsets count="1"><Subset firstVertex="0" numVertices="8" firstIndex="0" numIndices="18"/></Subsets>';
const read = (text: string) => readModel(new Archive(zipSync({ "a.i3d": new TextEncoder().encode(text) })), "a.i3d");
const body = (id: string) => id === "7";

describe("panels", () => {
  const model = read(file(SUBSETS));
  it("stops at sharp edges and takes both sides", () => {
    expect(partAt(model, body, "1", 0).faces).toEqual([0, 1]);
    expect(partAt(model, body, "1", 2).faces).toEqual([2, 3, 4, 5]);
  });
  it("takes a whole piece if the surface has several", () => {
    expect(partAt(model, () => true, "1", 0).faces).toEqual([0, 1, 2, 3, 4, 5]);
  });
  it.each([["with", SUBSETS], ["without", ""]])("writes the same cuts it shows, %s a subset table", (_, subsets) => {
    const walls: Cut = { shape: "1", subset: 0, faces: [2, 3, 4, 5], paint: 1 };
    const shown = cutModel(read(file(subsets)), [walls]);
    const { text, added } = cutText(file(subsets), [walls]);
    const { materials, shapes, items } = read(text);
    expect([materials, shapes, items]).toEqual([shown.materials, shown.shapes, shown.items]);
    expect([...added]).toEqual([["10", 1], ["11", 1]]);
    expect(items.map((i) => i.materialIds)).toEqual([["7", "10"], ["9", "11"]]);
    expect(shapes.get("1")!.subsets).toEqual([[0, 6], [6, 12]]);
    expect(text).toContain('<Material name="body" materialId="10" ambientColor="1 1 1"></Material>');
  });
  it("leaves no empty subset behind", () => {
    const all: Cut = { shape: "1", subset: 0, faces: [0, 1, 2, 3, 4, 5], paint: 2 };
    const { text } = cutText(file(SUBSETS), [all]);
    expect(read(text).shapes.get("1")!.subsets).toEqual([[0, 18]]);
    expect(cutText("as it was", []).text).toBe("as it was");
  });
});
