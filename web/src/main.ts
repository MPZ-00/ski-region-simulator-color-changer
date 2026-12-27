import "./style.css";
import { type ColorInput, describe, type Hue, type PaintColor, parseColors } from "./core/colors";
import { COLORS, type RGB } from "./core/config";
import { ModError } from "./core/errors";
import { findConfig, type LoadedMod, openMod } from "./core/mod";
import { type Machine, openPack, type Pack } from "./core/pack";
import { findRegion, removePatch } from "./core/pick";
import { LANGUAGES, pickLanguage } from "./i18n";
import { MachineKit } from "./view/machine";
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
  const [{ color }] = parseColors([{ name: "x", paint }]);
  const known = Object.keys(COLORS).find((c) => `#${COLORS[c]}`.toUpperCase() === hex(color));
  return known ? text.colorName("", known as Hue) : text.colorName(...describe(color));
}
const fromList = (name: string): ColorInput => ({ name: nameOf(`#${COLORS[name]}`), paint: `#${COLORS[name]}` });
// one machine to start with, in a color that stands out from the usual red, white and grey
const inputs: ColorInput[] = [fromList("yellow")];
/** the last fleet without mistakes, which is what the machines show */
let fleet: PaintColor[] = parseColors(inputs);
const mods = new Map<string, { zip: Uint8Array; mod: LoadedMod }>();
/** a mod without ready-made settings, and the machine picked from it */
let other: { name: string; zip: Uint8Array; pack: Pack; machine?: Machine; kit?: MachineKit; ready?: boolean } | null = null;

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
    const bad = [!!wrong[i] && valid({ name: "x", paint: inputs[i].paint, lettering: inputs[i].lettering }), !isCode(inputs[i].paint), !!inputs[i].lettering && !isCode(inputs[i].lettering)];
    fields.forEach((f, n) => f.setAttribute("aria-invalid", String(bad[n])));
  });
  const ok = wrong.every((w) => !w);
  if (ok) {
    fleet = parseColors(inputs);
    slope.setColors(fleet);
    [...lanes.children].forEach((node, i) => {
      const [paint, lettering] = node.querySelectorAll<HTMLInputElement>("input[type=color]");
      paint.value = hex(fleet[i].color).toLowerCase();
      if (lettering) lettering.value = hex(fleet[i].lettering).toLowerCase();
    });
  }
  $<HTMLButtonElement>(".make").disabled = !ok || !inputs.length;
  $<HTMLButtonElement>(".add").disabled = inputs.length >= MAX_COLORS;
  $(".count").textContent = text.count(inputs.length);
  $(".make").textContent = text.make(inputs.length * (other ? 1 : mods.size));
  slope.render();
}
const isCode = (v: string | undefined) => /^#?[0-9a-f]{6}$/i.test(v ?? "");

/** names someone typed, which must not follow the color */
const typed = new WeakSet<ColorInput>();

function freeName(wanted: string, self?: ColorInput): string {
  const used = new Set(inputs.filter((c) => c !== self).map((c) => c.name.trim().toLowerCase()));
  let name = wanted;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${wanted} ${n}`;
  return name;
}

function rename(input: ColorInput) {
  if (typed.has(input) || !isCode(input.paint)) return;
  input.name = freeName(nameOf(input.paint!), input);
  lanes.children[inputs.indexOf(input)].querySelector<HTMLInputElement>(".name")!.value = input.name;
}

function row(input: ColorInput, key: "paint" | "lettering", placeholder: string) {
  const label = text[key];
  const pick = make("input", { type: "color", ariaLabel: `${label}, ${input.name}` });
  const field = make("input", { className: "code", value: input[key] ?? "", placeholder, ariaLabel: `${label} #RRGGBB, ${input.name}`, spellcheck: false, autocomplete: "off", maxLength: 7 });
  pick.addEventListener("input", () => {
    input[key] = field.value = pick.value.toUpperCase();
    if (key === "paint") rename(input);
    refresh();
  });
  field.addEventListener("input", () => {
    const v = field.value.trim();
    input[key] = v || (key === "lettering" ? undefined : "");
    if (key === "paint") rename(input);
    refresh();
  });
  return make("div", { className: "row" }, make("span", { textContent: label }), pick, field);
}

function lane(input: ColorInput): HTMLElement {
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
  return make("fieldset", { className: "lane" }, make("div", { className: "label" }, make("label", { textContent: text.name, htmlFor: name.id }), remove), name, make("p", { className: "wrong" }), row(input, "paint", ""), ...(other ? [] : [row(input, "lettering", text.auto)]));
}

function build() {
  // machines follow the fields even while another field still has a mistake
  slope.setColors(inputs.map((c) => (valid(c) ? parseColors([c])[0] : fleet[0])));
  slope.turn(angle);
  $(".guide-color").textContent = other ? text.colorHint : text.colorHintReady;
  lanes.replaceChildren(...inputs.map(lane));
  layout();
  refresh();
}

$(".add").addEventListener("click", () => {
  const used = new Set(inputs.map((c) => c.name.trim().toLowerCase()));
  const free = Object.keys(COLORS).find((c) => !used.has(fromList(c).name.toLowerCase()));
  inputs.push(free ? fromList(free) : { name: freeName(text.colorName("", "grey")), paint: "#7A8088" });
  const from = shown;
  build();
  scroller.scrollLeft = scroller.scrollWidth;
  glide(from);
  lanes.querySelector<HTMLInputElement>(".lane:last-child .name")!.select();
});

// ---- turning the machines

let angle = 0;
const usesMachine = () => document.body.dataset.state === "panels";
scroller.addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".lane") || e.button !== 0) return;
  const start = { x: e.clientX, angle };
  const move = (m: PointerEvent) => {
    if (usesMachine() && Math.abs(m.clientX - start.x) < 5) return;
    angle = start.angle + (m.clientX - start.x) * 0.008;
    slope.turn(angle);
    slope.render();
  };
  const end = (u: PointerEvent) => {
    if (usesMachine() && u.type === "pointerup" && Math.hypot(u.clientX - start.x, u.clientY - e.clientY) < 5) mark(u.clientX, u.clientY);
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", end);
    removeEventListener("pointercancel", end);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
});

// ---- marking the paint of other mods

// no real machine has this color, so marked parts are easy to spot
const MARKED: PaintColor = { label: "", slug: "", color: [255, 45, 155], lettering: [255, 45, 155] };

function showMarks() {
  slope.clear();
  slope.setColors([MARKED]);
  slope.turn(angle);
  const plan = other!.kit!.plan;
  const any = plan.textures.length + plan.materials.length > 0;
  $<HTMLButtonElement>(".next").disabled = !any;
  $(".tip").textContent = !any ? text.clickHint : other!.ready ? text.markedReady : text.marked;
  draw();
}

function mark(x: number, y: number) {
  const kit = other!.kit!;
  const hit = slope.hit(x, y);
  other!.ready = false;
  if (!hit) {
    $(".tip").textContent = text.notPaint;
    return;
  }
  if (!hit.texture) kit.toggleFlat(hit.material);
  else {
    const img = kit.picture(hit.texture)!;
    const old = kit.regions(hit.texture);
    const left = removePatch(img, old, hit.x, hit.y);
    const same = left.length === old.length && left.every((r, i) => r === old[i]);
    kit.setRegions(hit.texture, same ? [...old, findRegion(img, hit.x, hit.y)] : left);
  }
  showMarks();
}

async function choose(machine: Machine) {
  problems.replaceChildren();
  setState("loading");
  await new Promise((r) => setTimeout(r, 50));
  try {
    const kit = new MachineKit({ files: other!.pack.files, model: machine.model });
    slope.setKit(kit);
    Object.assign(other!, { machine, kit, ready: kit.markReady(machine.model) });
    angle = 0;
  } catch (e) {
    problems.append(make("p", {}, make("b", { textContent: machine.name }), document.createTextNode(` ${text.errors[e instanceof ModError ? e.code : "unknown"]}`)));
    return setState(other!.pack.machines.length > 1 ? "machines" : "empty");
  }
  startMarking();
}

function startMarking() {
  setState("panels");
  showMarks();
}

function showMachines() {
  const { machines } = other!.pack;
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
  startMarking();
  glide(from);
});
$(".next").addEventListener("click", () => {
  problems.replaceChildren();
  const from = shown;
  slope.clear();
  setState("edit");
  build();
  glide(from);
});

// ---- opening mods

function openFile(name: string, zip: Uint8Array) {
  let pack: Pack | null = null;
  let why: unknown;
  try {
    pack = openPack(zip);
  } catch (e) {
    why = e;
  }
  if (pack && !findConfig(pack.files)) return { name, zip, pack };
  try {
    const mod = openMod(zip);
    mods.set(mod.config.name, { zip, mod });
  } catch (e) {
    throw e instanceof ModError && e.code === "unsupported-mod" && why ? why : e;
  }
  return null;
}

async function open(files: File[]) {
  const state = document.body.dataset.state as State;
  if (!files.length || state === "loading" || state === "working") return;
  problems.replaceChildren();
  setState("loading");
  // lets the browser show the message before the heavy part
  await new Promise((r) => setTimeout(r, 50));
  const found: NonNullable<typeof other>[] = [];
  for (const file of files) {
    try {
      const pack = openFile(file.name, new Uint8Array(await file.arrayBuffer()));
      if (pack) found.push(pack);
    } catch (e) {
      const code = e instanceof ModError ? e.code : "unknown";
      problems.append(make("p", {}, make("b", { textContent: file.name }), document.createTextNode(` ${text.errors[code]}`)));
    }
  }
  // the ready-made pair goes together, any other mod is painted on its own
  for (const p of mods.size ? found : found.slice(1)) {
    problems.append(make("p", {}, make("b", { textContent: p.name }), document.createTextNode(` ${text.errors["one-pack"]}`)));
  }
  other = mods.size ? null : (found[0] ?? null);
  document.body.toggleAttribute("data-pack", !!other);
  if (other) return showMachines();
  if (!mods.size) return setState("empty");
  try {
    slope.setMods([...mods.values()].map((m) => m.mod));
  } catch (e) {
    mods.clear();
    slope.setMods([]);
    problems.append(make("p", { textContent: text.errors[e instanceof ModError ? e.code : "unknown"] }));
    return setState("empty");
  }
  angle = 0;
  setState("edit");
  build();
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

  const zips = other ? [] : [...mods.values()].map((m) => m.zip);
  const colors = fleet;
  const jobs = other ? 1 : zips.length;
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
  const job: Job = { zips, colors };
  if (other) job.pack = { zip: other.zip, name: other.name, xml: other.machine!.xml, plan: other.kit!.plan };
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
