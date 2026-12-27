import "./style.css";
import { type ColorInput, type PaintColor, parseColors } from "./core/colors";
import { COLORS, type RGB } from "./core/config";
import { ModError } from "./core/errors";
import { type LoadedMod, openMod } from "./core/mod";
import { en } from "./i18n/en";
import { type Daytime, Slope } from "./view/slope";
import type { Job, Report } from "./worker";
import BuildWorker from "./worker?worker&inline";

const MAX_COLORS = 12;
const text = en;

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const lanes = $(".lanes");
const scroller = $("main");
const problems = $(".problems");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const hex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

type State = "empty" | "loading" | "edit" | "working" | "done";
const setState = (s: State) => (document.body.dataset.state = s);

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<keyof HTMLInputElement | "href" | "download", unknown>>,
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

let slope: Slope;
try {
  slope = new Slope($<HTMLCanvasElement>("canvas"));
} catch (e) {
  problems.append(make("p", { textContent: text.noWebgl }));
  throw e;
}

const fromList = (name: string): ColorInput => ({ name: name[0].toUpperCase() + name.slice(1), paint: `#${COLORS[name]}` });
const inputs: ColorInput[] = ["white", "red", "yellow"].map(fromList);
/** the last fleet without mistakes, which is what the machines show */
let fleet: PaintColor[] = parseColors(inputs);
const mods = new Map<string, { zip: Uint8Array; mod: LoadedMod }>();

// ---- layout

const laneWidth = () => Math.min(Math.max(innerWidth / inputs.length, 350), 600);

function draw() {
  const width = laneWidth();
  const state = document.body.dataset.state as State;
  // the whole fleet drives off together, while editing it may be wider than the window
  if (state === "working" || state === "done") slope.frame(innerWidth, innerHeight, Math.max(innerWidth / width, inputs.length), 0);
  else slope.frame(innerWidth, innerHeight, innerWidth / width, scroller.scrollLeft / width);
  if (state === "done") fleet.forEach((_, i) => slope.drive(i, slope.wayOut(i)));
  slope.render();
}

function layout() {
  const width = laneWidth();
  lanes.style.width = `${width * inputs.length}px`;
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
      lettering.value = hex(fleet[i].lettering).toLowerCase();
    });
  }
  $<HTMLButtonElement>(".make").disabled = !ok || !inputs.length;
  $<HTMLButtonElement>(".add").disabled = inputs.length >= MAX_COLORS;
  $(".count").textContent = text.count(inputs.length);
  slope.render();
}
const isCode = (v: string | undefined) => /^#?[0-9a-f]{6}$/i.test(v ?? "");

function row(input: ColorInput, key: "paint" | "lettering", placeholder: string) {
  const label = text[key];
  const pick = make("input", { type: "color", ariaLabel: `${label}, ${input.name}` });
  const field = make("input", { className: "code", value: input[key] ?? "", placeholder, ariaLabel: `${label} #RRGGBB, ${input.name}`, spellcheck: false, autocomplete: "off", maxLength: 7 });
  pick.addEventListener("input", () => {
    input[key] = field.value = pick.value.toUpperCase();
    refresh();
  });
  field.addEventListener("input", () => {
    const v = field.value.trim();
    input[key] = v || (key === "lettering" ? undefined : "");
    refresh();
  });
  return make("div", { className: "row" }, make("span", { textContent: label }), pick, field);
}

function lane(input: ColorInput): HTMLElement {
  const name = make("input", { className: "name", value: input.name, ariaLabel: text.name, spellcheck: false, autocomplete: "off", maxLength: 24 });
  name.addEventListener("input", () => {
    input.name = name.value;
    refresh();
  });
  const remove = make("button", { type: "button", className: "line remove", textContent: text.remove });
  remove.addEventListener("click", () => {
    inputs.splice(inputs.indexOf(input), 1);
    build();
    (lanes.querySelector<HTMLElement>(".remove:not(:disabled)") ?? $(".add")).focus();
  });
  remove.disabled = inputs.length === 1;
  return make("fieldset", { className: "lane" }, name, make("p", { className: "wrong" }), row(input, "paint", ""), row(input, "lettering", text.auto), remove);
}

function build() {
  // machines follow the fields even while another field still has a mistake
  slope.setColors(inputs.map((c) => (valid(c) ? parseColors([c])[0] : fleet[0])));
  lanes.replaceChildren(...inputs.map(lane));
  layout();
  refresh();
}

$(".add").addEventListener("click", () => {
  const used = new Set(inputs.map((c) => c.name.trim().toLowerCase()));
  const free = Object.keys(COLORS).find((c) => !used.has(c));
  let n = inputs.length + 1;
  while (used.has(`color ${n}`)) n++;
  inputs.push(free ? fromList(free) : { name: `Color ${n}`, paint: "#7A8088" });
  build();
  scroller.scrollLeft = scroller.scrollWidth;
  lanes.querySelector<HTMLInputElement>(".lane:last-child .name")!.select();
});

// ---- turning the machines

let angle = 0;
scroller.addEventListener("pointerdown", (e) => {
  if ((e.target as Element).closest(".lane") || e.button !== 0) return;
  const start = { x: e.clientX, angle };
  const move = (m: PointerEvent) => {
    angle = start.angle + (m.clientX - start.x) * 0.008;
    slope.turn(angle);
    slope.render();
  };
  const end = () => {
    removeEventListener("pointermove", move);
    removeEventListener("pointerup", end);
    removeEventListener("pointercancel", end);
  };
  addEventListener("pointermove", move);
  addEventListener("pointerup", end);
  addEventListener("pointercancel", end);
});

// ---- opening mods

async function open(files: File[]) {
  const state = document.body.dataset.state as State;
  if (!files.length || state === "loading" || state === "working") return;
  problems.replaceChildren();
  setState("loading");
  // lets the browser show the message before the heavy part
  await new Promise((r) => setTimeout(r, 50));
  for (const file of files) {
    try {
      const zip = new Uint8Array(await file.arrayBuffer());
      const mod = openMod(zip);
      mods.set(mod.config.name, { zip, mod });
    } catch (e) {
      const code = e instanceof ModError ? e.code : "unknown";
      problems.append(make("p", {}, make("b", { textContent: file.name }), document.createTextNode(` ${text.errors[code]}`)));
    }
  }
  if (!mods.size) return setState("empty");
  try {
    slope.setMods([...mods.values()].map((m) => m.mod));
  } catch (e) {
    mods.clear();
    slope.setMods([]);
    problems.append(make("p", { textContent: text.errors[e instanceof ModError ? e.code : "unknown"] }));
    return setState("empty");
  }
  setState("edit");
  angle = 0;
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

$(".make").addEventListener("click", () => {
  problems.replaceChildren();
  links.forEach((l) => URL.revokeObjectURL(l));
  links = [];
  $(".files").replaceChildren();
  setState("working");
  angle = 0;
  slope.turn(0);
  draw();

  const zips = [...mods.values()].map((m) => m.zip);
  const colors = fleet;
  const steps = zips.length * colors.length;
  const finished = colors.map(() => 0);
  const metres = colors.map(() => 0);
  let ready = false;
  let failed = false;

  const finish = () => {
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
      const stage = Math.min((finished[i] + (ready ? 1 : 0.85)) / zips.length, 1) * slope.wayOut(i);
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
      $(".files").append(make("a", { className: "solid", href: url, download: r.name, textContent: text.save(r.name, r.data.length) }));
    } else if (r.type === "error") fail(r.code);
    else {
      worker.terminate();
      ready = true;
      if (calm.matches) finish();
    }
  });
  const job: Job = { zips, colors };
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
