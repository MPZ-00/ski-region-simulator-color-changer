import "./style.css";
import { type ColorInput, describe, type Hue, type PaintColor, parseColors } from "./core/colors";
import { COLORS, type RGB } from "./core/config";
import { ModError } from "./core/errors";
import { type Machine, openPack, type Pack } from "./core/pack";
import type { PaintPlan } from "./core/pick";
import { LANGUAGES, pickLanguage } from "./i18n";
import { MachineKit, MAX_PAINTS } from "./view/machine";
import { type Daytime, Slope } from "./view/slope";
import type { Job, Report } from "./worker";
import BuildWorker from "./worker?worker&inline";

const MAX_COLORS = 12;
const language = pickLanguage(location.hash, navigator.languages);
const text = LANGUAGES[language].texts;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const lanes = $(".lanes");
const scroller = $("main");
const problems = $(".problems");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const hex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

type State = "empty" | "loading" | "machines" | "panels" | "edit" | "working" | "done";
const STEPS: Record<State, string> = { empty: "open", loading: "open", machines: "open", panels: "mark", edit: "color", working: "save", done: "save" };
function setState(s: State) {
  document.body.dataset.state = s;
  setZoom(1, 0, 0);
  for (const node of document.querySelectorAll<HTMLElement>("[data-step]")) {
    if (node.dataset.step === STEPS[s]) node.setAttribute("aria-current", "step");
    else node.removeAttribute("aria-current");
  }
}

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<keyof HTMLInputElement | "href" | "download" | "htmlFor", unknown>>,
  ...children: Node[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

for (const node of document.querySelectorAll<HTMLElement>("[data-text]")) {
  node.textContent = (text as unknown as Record<string, string>)[node.dataset.text!];
}

document.documentElement.lang = language;
$(".zoom-in").ariaLabel = text.zoomIn;
$(".zoom-out").ariaLabel = text.zoomOut;
document.title = text.page;
if (language === "de") $<HTMLAnchorElement>("[data-text=legal]").href += "#de";
$(".languages").append(
  ...Object.entries(LANGUAGES).map(([code, { name }]) => {
    const a = make("a", { href: `#${code}`, textContent: name });
    a.lang = code;
    if (code === language) a.setAttribute("aria-current", "true");
    return a;
  }),
);
addEventListener("hashchange", () => {
  // the switch only shows before a mod is open, so nothing gets lost
  if (document.body.dataset.state === "empty") location.reload();
});

let slope: Slope;
try {
  slope = new Slope($<HTMLCanvasElement>("canvas"));
} catch (e) {
  problems.append(make("p", { textContent: text.noWebgl }));
  throw e;
}

/** Built-in colors keep their plain name, whatever their exact shade. */
function nameOf(paint: string): string {
  const [color] = parseColors([{ name: "x", paints: [paint] }])[0].paints;
  const known = Object.keys(COLORS).find((c) => `#${COLORS[c]}`.toUpperCase() === hex(color));
  return known ? text.colorName("", known as Hue) : text.colorName(...describe(color));
}
/** One version of the machine, with a color for each of its paints. */
interface Version extends ColorInput {
  paints: string[];
}
const listed = (name: string) => `#${COLORS[name]}`;
const LIST = Object.keys(COLORS).map(listed);
// yellow stands out from the usual red, white and grey, and black goes with everything
const FIRST = ["yellow", "black", "white", "red", "green", "orange"].map(listed);
/** A color for one more paint, one the version does not have yet. */
const another = (used: string[]) => FIRST.find((c) => !used.includes(c)) ?? "#7A8088";
const inputs: Version[] = [{ name: nameOf(FIRST[0]), paints: [FIRST[0]] }];
/** the last fleet without mistakes, which is what the machines show */
let fleet: PaintColor[] = parseColors(inputs);
interface Opened {
  name: string;
  zip: Uint8Array;
  pack: Pack;
}
/** the pack to pick a machine from */
let source: Opened | null = null;
/** what gets painted: one machine, or a snowcat with its tiller */
let team: (Opened & { machine: Machine; kit: MachineKit })[] = [];

// ---- layout

// in a low window the machines shrink, so the fields below still fit
const laneWidth = () => Math.min(Math.max(innerWidth / inputs.length, 350), 600, Math.max(innerHeight * 0.6, 350));

type View = [count: number, first: number];
let shown: View = [1, 0];
let gliding = 0;

function view(): View {
  const width = laneWidth();
  const state = document.body.dataset.state as State;
  // the whole fleet drives off together, while editing it may be wider than the window
  if (state === "working" || state === "done") return [Math.max(innerWidth / width, inputs.length), 0];
  if (state === "panels") return slope.closeUp(innerWidth, innerHeight);
  return [innerWidth / width, scroller.scrollLeft / width];
}

/** Moves the camera from an earlier view to the current one, so it stays clear which machine is which. */
function glide(from: View) {
  cancelAnimationFrame(gliding);
  gliding = 0;
  if (calm.matches) return draw();
  const start = performance.now();
  document.body.classList.add("gliding");
  const step = (now: number) => {
    const t = Math.min(Math.max((now - start) / 700, 0), 1);
    const ease = t * t * (3 - 2 * t);
    const to = view();
    shown = [from[0] + (to[0] - from[0]) * ease, from[1] + (to[1] - from[1]) * ease];
    gliding = t < 1 ? requestAnimationFrame(step) : 0;
    if (!gliding) document.body.classList.remove("gliding");
    slope.frame(innerWidth, innerHeight, ...shown);
    slope.render();
  };
  step(start);
}

function draw() {
  const state = document.body.dataset.state;
  if (gliding) return;
  shown = view();
  slope.frame(innerWidth, innerHeight, ...shown);
  if (state === "done") fleet.forEach((_, i) => slope.drive(i, slope.wayOut(i)));
  slope.render();
}

function layout() {
  const width = laneWidth();
  lanes.style.width = `${width * inputs.length}px`;
  cancelAnimationFrame(gliding);
  gliding = 0;
  document.body.classList.remove("gliding");
  draw();
  [...lanes.children].forEach((node, i) => {
    Object.assign((node as HTMLElement).style, {
      left: `${i * width + (innerWidth > 760 ? 40 : 20)}px`,
      width: `${width - 56}px`,
      top: `${slope.fieldsTop + width * 0.17}px`,
    });
  });
}

// ---- fields

function mistake(i: number): string {
  try {
    parseColors([inputs[i]]);
    parseColors(inputs.slice(0, i + 1).filter((c, j) => j === i || valid(c)));
    return "";
  } catch (e) {
    return e instanceof ModError ? text.errors[e.code] : text.errors.unknown;
  }
}
const valid = (c: ColorInput) => {
  try {
    return !!parseColors([c]);
  } catch {
    return false;
  }
};

function refresh() {
  const wrong = inputs.map((_, i) => mistake(i));
  [...lanes.children].forEach((node, i) => {
    node.querySelector(".wrong")!.textContent = wrong[i];
    const fields = node.querySelectorAll<HTMLInputElement>(".name, .code");
    const { paints, lettering } = inputs[i];
    const bad = [!!wrong[i] && valid({ name: "x", paints, lettering }), ...paints.map((p) => !isCode(p)), !!lettering && !isCode(lettering)];
    fields.forEach((f, n) => f.setAttribute("aria-invalid", String(bad[n])));
  });
  const ok = wrong.every((w) => !w);
  if (ok) {
    fleet = parseColors(inputs);
    slope.setColors(fleet);
    [...lanes.children].forEach((node, i) => {
      const shown = [...fleet[i].paints, fleet[i].lettering];
      node.querySelectorAll<HTMLInputElement>("input[type=color]").forEach((f, n) => (f.value = hex(shown[n]).toLowerCase()));
    });
  }
  $<HTMLButtonElement>(".make").disabled = !ok || !inputs.length;
  $<HTMLButtonElement>(".add").disabled = inputs.length >= MAX_COLORS;
  $(".count").textContent = text.count(inputs.length);
  $(".make").textContent = text.make(inputs.length * team.length);
  slope.render();
}
const isCode = (v: string | undefined) => /^#?[0-9a-f]{6}$/i.test(v ?? "");

/** names someone typed, which must not follow the color */
const typed = new WeakSet<ColorInput>();

/** All colors of a version, as long as they fit into the name field. */
function namesOf(paints: string[]): string {
  const names = [...new Set(paints.map(nameOf))];
  while (names.length > 1 && names.join(" ").length > 24) names.pop();
  return names.join(" ");
}

function freeName(wanted: string, self?: ColorInput): string {
  const used = new Set(inputs.filter((c) => c !== self).map((c) => c.name.trim().toLowerCase()));
  let name = wanted;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${wanted} ${n}`;
  return name;
}

function rename(input: Version) {
  if (typed.has(input) || !input.paints.every(isCode)) return;
  input.name = freeName(namesOf(input.paints), input);
  const field = lanes.children[inputs.indexOf(input)]?.querySelector<HTMLInputElement>(".name");
  if (field) field.value = input.name;
}

function row(input: Version, key: number | "lettering") {
  const label = key === "lettering" ? text.lettering : input.paints.length > 1 ? text.paintNr(key + 1) : text.paint;
  const pick = make("input", { type: "color", ariaLabel: `${label}, ${input.name}` });
  const value = key === "lettering" ? (input.lettering ?? "") : input.paints[key];
  const field = make("input", { className: "code", value, placeholder: key === "lettering" ? text.auto : "", ariaLabel: `${label} #RRGGBB, ${input.name}`, spellcheck: false, autocomplete: "off", maxLength: 7 });
  const change = (v: string) => {
    if (key === "lettering") input.lettering = v || undefined;
    else {
      input.paints[key] = v;
      rename(input);
    }
    refresh();
  };
  pick.addEventListener("input", () => change((field.value = pick.value.toUpperCase())));
  field.addEventListener("input", () => change(field.value.trim()));
  return make("div", { className: key === "lettering" ? "row lettering" : "row", title: label }, make("span", { textContent: label }), pick, field);
}

function lane(input: Version): HTMLElement {
  const name = make("input", { className: "name", id: `name-${inputs.indexOf(input)}`, value: input.name, spellcheck: false, autocomplete: "off", maxLength: 24 });
  name.addEventListener("input", () => {
    input.name = name.value;
    // an emptied field follows the color again
    if (input.name.trim()) typed.add(input);
    else typed.delete(input);
    refresh();
  });
  const remove = make("button", { type: "button", className: "line remove", textContent: text.remove });
  remove.addEventListener("click", () => {
    inputs.splice(inputs.indexOf(input), 1);
    build();
    (lanes.querySelector<HTMLElement>(".remove:not([hidden])") ?? $(".add")).focus();
  });
  remove.hidden = inputs.length === 1;
  const rows = make("div", { className: "rows" }, ...input.paints.map((_, i) => row(input, i)));
  if (team.some((t) => t.pack.config)) rows.append(row(input, "lettering"));
  // columns keep many colors above the buttons
  const count = rows.children.length;
  if (count > 2) rows.classList.add(count > 4 ? "crowd" : "many");
  return make("fieldset", { className: "lane" }, make("div", { className: "label" }, make("label", { textContent: text.name, htmlFor: name.id }), remove), name, make("p", { className: "wrong" }), rows);
}

function build() {
  // machines follow the fields even while another field still has a mistake
  slope.setColors(inputs.map((c) => (valid(c) ? parseColors([c])[0] : fleet[0])));
  slope.turn(angle);
  lanes.replaceChildren(...inputs.map(lane));
  layout();
  refresh();
}

$(".add").addEventListener("click", () => {
  const last = inputs.at(-1)!;
  const used = inputs.map((v) => v.paints[0].toUpperCase());
  const paints = [LIST.find((c) => !used.includes(c)) ?? "#7A8088", ...last.paints.slice(1)];
  inputs.push({ name: freeName(namesOf(paints)), paints });
  const from = shown;
  build();
  scroller.scrollLeft = scroller.scrollWidth;
  glide(from);
  lanes.querySelector<HTMLInputElement>(".lane:last-child .name")!.select();
});

// ---- a closer look

const MAX_ZOOM = 6;
function setZoom(zoom: number, x: number, y: number) {
  const within = (v: number, size: number) => Math.min(Math.max(v, 0), size - size / zoom);
  slope.lens = { zoom, x: within(x, innerWidth), y: within(y, innerHeight) };
  document.body.classList.toggle("zoomed", zoom > 1);
  $<HTMLButtonElement>(".zoom-out").disabled = zoom <= 1;
  $<HTMLButtonElement>(".zoom-in").disabled = zoom >= MAX_ZOOM;
}
/** Zooms so that what was under one point of the window ends up under another. */
function zoomBy(factor: number, from: { x: number; y: number }, to = from) {
  const { zoom, x, y } = slope.lens;
  const next = Math.min(Math.max(zoom * factor, 1), MAX_ZOOM);
  setZoom(next, x + from.x / zoom - to.x / next, y + from.y / zoom - to.y / next);
  draw();
}
// the machine stands in the upper part of the window
const machineAt = () => ({ x: innerWidth / 2, y: innerHeight * 0.36 });
$(".zoom-in").addEventListener("click", () => zoomBy(1.5, machineAt()));
$(".zoom-out").addEventListener("click", () => zoomBy(1 / 1.5, machineAt()));
addEventListener(
  "wheel",
  (e) => {
    if (!usesMachine()) return;
    e.preventDefault();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
    // a pinch on a trackpad arrives as a wheel with small steps
    zoomBy(Math.exp(-pixels * (e.ctrlKey ? 0.01 : 0.0018)), { x: e.clientX, y: e.clientY });
  },
  { passive: false },
);

// ---- turning the machines

let angle = 0;
const usesMachine = () => document.body.dataset.state === "panels";
/** fingers on the machine, two of them zoom instead of turning it */
const fingers = new Map<number, { x: number; y: number }>();
let pinched = false;
scroller.addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".lane") || e.button !== 0) return;
  fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  pinched = fingers.size > 1;
  const start = { x: e.clientX, angle };
  const move = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return;
    if (pinched && usesMachine()) {
      const other = [...fingers].find(([id]) => id !== m.pointerId)?.[1];
      const old = fingers.get(m.pointerId)!;
      const now = { x: m.clientX, y: m.clientY };
      fingers.set(m.pointerId, now);
      if (!other) return;
      const middle = (p: typeof now) => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
      const apart = (p: typeof now) => Math.max(Math.hypot(p.x - other.x, p.y - other.y), 20);
      return zoomBy(apart(now) / apart(old), middle(old), middle(now));
    }
    if (usesMachine() && Math.abs(m.clientX - start.x) < 5) return;
    angle = start.angle + (m.clientX - start.x) * 0.008;
    slope.turn(angle);
    slope.render();
  };
  const end = (u: PointerEvent) => {
    if (u.pointerId !== e.pointerId) return;
    fingers.delete(e.pointerId);
    if (usesMachine() && !pinched && u.type === "pointerup" && Math.hypot(u.clientX - start.x, u.clientY - e.clientY) < 5) mark(u.clientX, u.clientY);
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", end);
    removeEventListener("pointercancel", end);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
});

// ---- marking the paint

// no real machine has the pink, so marked parts are easy to spot
const MARKERS: RGB[] = [[255, 45, 155], [0, 214, 230], [140, 235, 0], [150, 70, 255], [255, 225, 0], [0, 110, 255], [255, 130, 0], [0, 150, 110]];
const MARKED: PaintColor = { label: "", slug: "", paints: MARKERS, lettering: [14, 14, 15] };

/** how many paints there are to mark, and the one that clicks give out */
let paints = 1;
let brush = 0;
/** whether the marks are still the ready-made ones */
let ready = false;
let undo: { plans: PaintPlan[]; paints: number; brush: number; ready: boolean }[] = [];

const remember = () => {
  undo.push({ plans: team.map((t) => t.kit.plan), paints, brush, ready });
  // each step can hold a few megabytes
  if (undo.length > 20) undo.shift();
};
const marks = (n: number) => team.some(({ kit: { plan } }) => plan.materials.some((m) => m.paint === n) || plan.cuts.some((c) => c.paint === n) || plan.textures.some((t) => t.regions.some((r) => r.paint === n)));

function showMarks() {
  slope.clear();
  slope.setColors([MARKED]);
  slope.turn(angle);
  const filled = Array.from({ length: paints }, (_, n) => marks(n));
  $<HTMLButtonElement>(".next").disabled = !filled.includes(true);
  $<HTMLButtonElement>(".undo").disabled = !undo.length;
  $<HTMLButtonElement>(".clear").disabled = !filled.includes(true);
  $(".tip").textContent = brush > 0 ? text.markedMore(brush + 1) : !filled[0] ? text.clickHint : ready ? text.markedReady : text.marked;
  const more = make("button", { type: "button", className: "line more", textContent: text.addPaint, disabled: filled.includes(false) });
  more.hidden = paints >= MAX_PAINTS;
  more.addEventListener("click", () => {
    remember();
    brush = paints++;
    showMarks();
    $(".paints [aria-pressed=true]").focus();
  });
  const choices = filled.map((_, n) => {
    const b = make("button", { type: "button", className: "brush", textContent: text.paintNr(n + 1) });
    b.style.setProperty("--marker", hex(MARKERS[n]));
    b.setAttribute("aria-pressed", String(n === brush));
    b.addEventListener("click", () => {
      brush = n;
      showMarks();
      $(".paints [aria-pressed=true]").focus();
    });
    return b;
  });
  $(".paints").replaceChildren(...(paints > 1 ? choices : []), more);
  draw();
}

function mark(x: number, y: number) {
  const found = slope.hit(x, y);
  if (!found) {
    $(".tip").textContent = text.notPaint;
    return;
  }
  remember();
  ready = false;
  found.kit.mark(found.hit, brush);
  showMarks();
}

$(".undo").addEventListener("click", () => {
  const last = undo.pop();
  if (!last) return;
  team.forEach((t, i) => (t.kit.plan = last.plans[i]));
  ({ paints, brush, ready } = last);
  showMarks();
});

$(".clear").addEventListener("click", () => {
  remember();
  for (const { kit } of team) kit.plan = { textures: [], materials: [], cuts: [] };
  paints = 1;
  brush = 0;
  ready = false;
  showMarks();
  $(".undo").focus();
});

/** Leaves out paints nothing was marked with, so no color field stays without effect. */
function dropEmptyPaints() {
  const kept = Array.from({ length: paints }, (_, n) => n).filter(marks);
  if (kept.length < paints) {
    for (const { kit } of team) {
      const { textures, materials, cuts } = kit.plan;
      kit.plan = {
        textures: textures.map((t) => ({ ...t, regions: t.regions.map((r) => ({ ...r, paint: kept.indexOf(r.paint) })) })),
        materials: materials.map((m) => ({ ...m, paint: kept.indexOf(m.paint) })),
        cuts: cuts.map((c) => ({ ...c, paint: kept.indexOf(c.paint) })),
      };
    }
    for (const v of inputs) v.paints = kept.map((n) => v.paints[n] ?? another(v.paints));
    paints = kept.length;
    brush = 0;
    undo = [];
  }
  for (const v of inputs) {
    v.paints.length = Math.min(v.paints.length, paints);
    while (v.paints.length < paints) v.paints.push(another(v.paints));
    rename(v);
  }
}

const problem = (name: string, e: unknown) => {
  const code = e instanceof ModError ? e.code : "unknown";
  problems.append(make("p", {}, make("b", { textContent: name }), document.createTextNode(` ${text.errors[code]}`)));
};

/** Puts machines on the snow and marks the paint of those this tool knows. */
function park(machines: (Opened & { machine: Machine })[]) {
  const next = machines.map((m) => {
    const kit = new MachineKit({ files: m.pack.files, model: m.machine.model, config: m.pack.config });
    return { ...m, kit, ready: kit.markReady() };
  });
  slope.setKits(next.map((t) => ({ kit: t.kit, hitch: t.pack.config?.hitch })));
  team = next;
  ready = next.every((t) => t.ready);
  paints = 1;
  brush = 0;
  undo = [];
  angle = 0;
  setState("panels");
  showMarks();
}

async function choose(machine: Machine) {
  problems.replaceChildren();
  setState("loading");
  await new Promise((r) => setTimeout(r, 50));
  try {
    park([{ ...source!, machine }]);
  } catch (e) {
    problem(machine.name, e);
    setState(source!.pack.machines.length > 1 ? "machines" : "empty");
  }
}

function showMachines() {
  const { machines } = source!.pack;
  $(".choices").replaceChildren(
    ...machines.map((m) => {
      const b = make("button", { type: "button", className: "line", textContent: m.name });
      b.addEventListener("click", () => choose(m));
      return b;
    }),
  );
  $(".which-hint").textContent = text.whichHint(machines.length);
  $(".other").hidden = machines.length < 2;
  if (machines.length === 1) return choose(machines[0]);
  slope.clear();
  slope.setColors([]);
  setState("machines");
  draw();
}

$(".other").addEventListener("click", showMachines);
$(".change").addEventListener("click", () => {
  const from = shown;
  setState("panels");
  showMarks();
  glide(from);
});
$(".next").addEventListener("click", () => {
  problems.replaceChildren();
  const from = shown;
  dropEmptyPaints();
  slope.clear();
  setState("edit");
  build();
  glide(from);
});

// ---- opening mods

async function open(files: File[]) {
  const state = document.body.dataset.state as State;
  if (!files.length || state === "loading" || state === "working") return;
  problems.replaceChildren();
  setState("loading");
  // lets the browser show the message before the heavy part
  await new Promise((r) => setTimeout(r, 50));
  const found: Opened[] = [];
  for (const file of files) {
    try {
      const zip = new Uint8Array(await file.arrayBuffer());
      found.push({ name: file.name, zip, pack: openPack(zip) });
    } catch (e) {
      problem(file.name, e);
    }
  }
  // a snowcat and its tiller go together, any other mod is painted on its own
  const pair = new Map(team.filter((t) => t.pack.config).map((t) => [t.pack.config!.name, t as Opened]));
  for (const f of found) if (f.pack.config) pair.set(f.pack.config.name, f);
  const together = found.some((f) => f.pack.config);
  for (const f of together ? found.filter((f) => !f.pack.config) : found.slice(1)) {
    problems.append(make("p", {}, make("b", { textContent: f.name }), document.createTextNode(` ${text.errors["one-pack"]}`)));
  }
  if (!found.length) return setState(state);
  if (!together) {
    source = found[0];
    return showMachines();
  }
  try {
    $(".other").hidden = true;
    park([...pair.values()].map((o) => ({ name: o.name, zip: o.zip, pack: o.pack, machine: o.pack.machines[0] })));
  } catch (e) {
    problem(found[0].name, e);
    setState(state);
  }
}

if (location.protocol === "file:") document.body.dataset.local = "";

const picker = $<HTMLInputElement>(".drop input");
picker.addEventListener("change", () => {
  open([...picker.files!]).finally(() => (picker.value = ""));
});
addEventListener("dragover", (e) => {
  e.preventDefault();
  document.body.classList.add("dragging");
});
addEventListener("dragleave", (e) => e.relatedTarget || document.body.classList.remove("dragging"));
addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  open([...(e.dataTransfer?.files ?? [])]);
});

// ---- making the zips

let links: string[] = [];

function saveAll() {
  const all = make("button", { type: "button", className: "solid", textContent: text.saveAll(links.length) });
  all.addEventListener("click", async () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>(".files a")) {
      a.click();
      // browsers skip downloads that start at the same moment
      await new Promise((r) => setTimeout(r, 400));
    }
  });
  return all;
}

$(".make").addEventListener("click", () => {
  problems.replaceChildren();
  links.forEach((l) => URL.revokeObjectURL(l));
  links = [];
  $(".files").replaceChildren();
  setState("working");
  angle = 0;
  slope.turn(0);
  draw();

  const colors = fleet;
  const jobs = team.length;
  const steps = jobs * colors.length;
  const finished = colors.map(() => 0);
  const metres = colors.map(() => 0);
  let ready = false;
  let failed = false;

  const finish = () => {
    $(".ready").textContent = text.done(links.length);
    $(".install").textContent = text.install(links.length);
    if (links.length > 1) $(".files").prepend(saveAll());
    setState("done");
    draw();
    $(".done").focus();
  };
  let last = performance.now();
  const tick = (now: number) => {
    if (failed) return;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    let arrived = true;
    colors.forEach((_, i) => {
      // creeps towards the next stage while that one is still being painted
      const stage = Math.min((finished[i] + (ready ? 1 : 0.85)) / jobs, 1) * slope.wayOut(i);
      const speed = ready ? 16 : Math.min(7, (stage - metres[i]) * 0.9);
      metres[i] = Math.min(stage, metres[i] + Math.max(speed, 0) * dt);
      if (metres[i] < slope.wayOut(i)) arrived = false;
      slope.drive(i, metres[i]);
    });
    slope.render();
    if (ready && arrived) finish();
    else requestAnimationFrame(tick);
  };
  if (!calm.matches) requestAnimationFrame(tick);

  const worker = new BuildWorker();
  const fail = (code: string) => {
    failed = true;
    worker.terminate();
    problems.append(make("p", { textContent: (text.errors as Record<string, string>)[code] ?? text.errors.unknown }));
    slope.setColors(fleet);
    setState("edit");
    layout();
  };
  worker.addEventListener("error", () => fail("unknown"));
  worker.addEventListener("message", ({ data: r }: MessageEvent<Report>) => {
    if (r.type === "progress") {
      if (r.color > 0) finished[r.color - 1] = r.mod + 1;
      if (r.color < colors.length) $(".working").textContent = text.working(colors[r.color].label, r.mod * colors.length + r.color, steps);
    } else if (r.type === "zip") {
      const url = URL.createObjectURL(new Blob([r.data], { type: "application/zip" }));
      links.push(url);
      $(".files").append(make("a", { className: "line", href: url, download: r.name, textContent: text.save(r.name, (r.data.length / 1e6).toFixed(0)) }));
    } else if (r.type === "error") fail(r.code);
    else {
      worker.terminate();
      ready = true;
      if (calm.matches) finish();
    }
  });
  const job: Job = { machines: team.map(({ zip, name, machine, kit }) => ({ zip, name, xml: machine.xml, plan: kit.plan })), colors };
  worker.postMessage(job);
});

$(".back").addEventListener("click", () => {
  setState("edit");
  slope.setColors(fleet);
  layout();
  $(".make").focus();
});

// ---- day and dusk

for (const b of document.querySelectorAll<HTMLButtonElement>(".daytime button")) {
  b.addEventListener("click", () => {
    const time = b.dataset.time as Daytime;
    document.documentElement.dataset.time = time;
    document.querySelectorAll(".daytime button").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
    slope.setDaytime(time);
    slope.render();
  });
}

scroller.addEventListener("scroll", draw);
addEventListener("resize", layout);
draw();
