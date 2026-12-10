/**
 * Hero: elliptical podium showcase for the four body types, plus the brand showcase under it.
 * Plain DOM, no libraries.
 *
 * The cars stand on one ellipse (the orbit). Each car's tyre line is its anchor: hero.js moves
 * that anchor along the orbit, one transform per car per animation frame, so a turn travels on
 * the arc instead of sliding straight between fixed spots. Size, opacity and dimming follow the
 * car's depth on the orbit (front, side, back).
 *
 * Intro (about one second, nothing waits for it): the studio light, floor and headline come on
 * with the first paint (hero.css); when this module runs, the cars spin in along the orbit and
 * the front car lands on the podium (one ring pulse, then a light sweep over its body every few
 * seconds). Visitors who ask for reduced motion get the final scene.
 * This module is loaded async and does not import script.js, so the cars and their photos do
 * not wait for the research app; the brand panel loads script.js when it is opened.
 *
 * Car pictures: assets/suv.webp, sedan.webp, spor.webp and kompakt.webp, cropped tight to the
 * car by tools/build_hero_cars.py, so the bottom edge of every image is its tyre line. Until a
 * file loads, an original SVG silhouette is shown.
 *
 * To add a body type (for example pickups), add an entry to SEGMENTS with its own image and
 * silhouette; the orbit spaces any number of cars evenly.
 */
import { BRANDS } from "./data/brands.js";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

/**
 * Body types on the podium. catalogType is the NHTSA vPIC vehicle type used to list a
 * brand's models: NHTSA does not split cars into sedans, sports cars and compacts.
 */
export const SEGMENTS = [
  {
    id: "suv",
    label: "SUV",
    image: "./assets/suv.webp",
    silhouette: "suv",
    catalogType: "mpv",
    brands: [
      "Jeep", "Land Rover", "Rivian", "GMC", "Subaru", "Ford", "Toyota", "Volvo", "BMW", "Mercedes-Benz", "Audi",
      "Porsche", "Cadillac", "Lincoln", "Buick", "Chevrolet", "Honda", "Hyundai", "Kia", "Mazda", "Mitsubishi",
      "Nissan", "Lexus", "Acura", "Infiniti", "Genesis", "Tesla", "Volkswagen", "Alfa Romeo", "Jaguar", "Maserati",
    ],
  },
  {
    id: "sedan",
    label: "Sedan",
    image: "./assets/sedan.webp",
    silhouette: "sedan",
    catalogType: "car",
    brands: [
      "Mercedes-Benz", "BMW", "Audi", "Toyota", "Honda", "Lexus", "Tesla", "Lucid", "Polestar", "Genesis", "Volvo",
      "Hyundai", "Kia", "Mazda", "Acura", "Infiniti", "Volkswagen", "Chrysler", "Cadillac", "Nissan", "Subaru",
      "Alfa Romeo", "Jaguar", "Maserati", "Dodge", "Chevrolet",
    ],
  },
  {
    id: "spor",
    label: "Sports",
    image: "./assets/spor.webp",
    silhouette: "sport",
    catalogType: "car",
    brands: [
      "Porsche", "Maserati", "Alfa Romeo", "Jaguar", "Dodge", "Chevrolet", "Ford", "BMW", "Audi", "Mercedes-Benz",
      "Lexus", "Nissan", "Subaru", "Toyota", "Acura", "Tesla", "Polestar",
    ],
  },
  {
    id: "kompakt",
    label: "Compact",
    image: "./assets/kompakt.webp",
    silhouette: "compact",
    catalogType: "car",
    brands: [
      "MINI", "FIAT", "smart", "Volkswagen", "Honda", "Hyundai", "Kia", "Mazda", "Toyota", "Nissan", "Subaru",
      "Mitsubishi", "Chevrolet", "Ford", "Audi", "BMW", "Mercedes-Benz", "Volvo",
    ],
  },
  // A fifth body type only needs an entry here, for example:
  // { id: "pickup", label: "Pickup", image: "./assets/pickup.webp", silhouette: "suv", catalogType: "truck",
  //   brands: ["Ram", "Ford", "Chevrolet", "GMC", "Toyota", "Nissan", "Rivian", "Honda", "Jeep"] },
];

/** Podium slot for a car `offset` places after the active one: 0 front, 2 right, 1 left, 3 far. */
export function slotFor(offset, count) {
  if (offset === 0) return 0;
  if (offset === 1) return 2;
  if (offset === count - 1) return 1;
  return 3;
}

// ---------------------------------------------------------------------------
// Orbit
// ---------------------------------------------------------------------------

/**
 * Orbit shape and the look of a car at the back, side and front of it.
 * rx: half width of the orbit, in car widths. ry: half depth, in stage heights (how far the
 * tyre line rises from the front of the orbit to its middle). The front tyre line itself is
 * --ground in hero.css.
 */
export const ORBIT = {
  wide: {
    rx: 0.66,
    ry: 0.24,
    scale: [0.46, 0.64, 1.06],
    opacity: [0.5, 0.8, 1],
    brightness: [0.42, 0.55, 1],
    saturate: [0.4, 0.7, 1],
  },
  // Below 768px: one car on the podium, the neighbours peek in from the edges, the back one is hidden.
  narrow: {
    rx: 0.74,
    ry: 0.07,
    scale: [0.4, 0.5, 1],
    opacity: [0, 0.35, 1],
    brightness: [0.42, 0.55, 1],
    saturate: [0.4, 0.7, 1],
  },
};

const TURN_MS = 760; // one place
const TURN_STEP_MS = 200; // each extra place in the same turn
const INTRO_MS = 1050;
// Places the carousel turns while the cars come in. Under half a place, so the front car is the
// largest one from the first frame and lands on the podium; more would show the previous car in front first.
const INTRO_SPIN = 0.45;
const IMAGE_WAIT_MS = 600; // longest wait for the front photo before the intro starts anyway

const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const easeOutQuart = (t) => 1 - (1 - t) ** 4;

/**
 * Where a car stands when it is `offset` places after the front car (fractions allowed while
 * turning). x is in car widths (+ right), y in stage heights (0 = front tyre line, negative =
 * further back), depth 1 at the front and 0 at the back.
 */
export function orbitPose(offset, count, layout) {
  const angle = (offset / count) * Math.PI * 2;
  const depth = (1 + Math.cos(angle)) / 2;
  const at = ([back, side, front]) =>
    depth >= 0.5 ? side + (front - side) * (depth - 0.5) * 2 : back + (side - back) * depth * 2;
  return {
    x: Math.sin(angle) * layout.rx,
    y: -(1 - Math.cos(angle)) * layout.ry,
    depth,
    scale: at(layout.scale),
    opacity: at(layout.opacity),
    brightness: at(layout.brightness),
    saturate: at(layout.saturate),
  };
}

// ---------------------------------------------------------------------------
// Original SVG silhouettes (side view, facing right), used until the WebP files exist
// ---------------------------------------------------------------------------

const SHAPES = {
  suv: {
    body: "M30 118 L30 88 Q34 74 52 70 L110 66 L150 36 Q156 32 166 32 L300 32 Q312 32 320 40 L350 66 Q372 70 378 84 L380 112 Q380 118 372 118 Z",
    windows: ["M122 66 L156 40 L222 40 L222 66 Z", "M230 40 L298 40 Q306 40 312 46 L334 66 L230 66 Z"],
    rails: "M168 28 L296 28",
    drl: "M354 74 L376 82",
    tail: "M32 80 L32 94",
    wheels: [[95, 118, 25], [308, 118, 25]],
  },
  sedan: {
    body: "M24 116 L26 94 Q30 84 48 80 L120 74 Q160 40 206 38 Q262 38 300 62 L352 74 Q378 80 380 96 L380 110 Q380 116 372 116 Z",
    windows: ["M134 74 Q166 50 204 46 L208 46 L208 74 Z", "M216 46 Q254 48 286 70 L216 74 Z"],
    drl: "M356 80 L378 88",
    tail: "M28 88 L28 98",
    wheels: [[92, 117, 23], [312, 117, 23]],
  },
  sport: {
    body: "M20 114 L22 100 Q26 92 60 86 L140 80 Q190 56 230 54 Q270 56 300 74 L360 86 Q384 92 384 104 L382 112 Q380 116 370 116 Z",
    windows: ["M170 80 Q200 63 232 62 Q258 64 282 80 Z"],
    intake: "M232 92 L264 92 L256 101 L238 101 Z",
    drl: "M360 90 L382 98",
    tail: "M24 98 L24 106",
    wheels: [[86, 116, 22], [318, 116, 22]],
  },
  compact: {
    body: "M50 116 L50 92 Q52 80 70 76 L118 72 L150 42 Q156 36 168 36 L278 36 Q290 38 300 56 L340 72 Q362 76 366 90 L366 110 Q366 116 358 116 Z",
    windows: ["M128 72 L156 46 L214 46 L214 72 Z", "M222 46 L276 46 Q284 48 290 60 L298 72 L222 72 Z"],
    spoiler: "M140 36 L176 34",
    drl: "M342 78 L362 86",
    tail: "M52 84 L52 96",
    wheels: [[106, 117, 22], [298, 117, 22]],
  },
};

function silhouetteSvg(kind, uid) {
  const s = SHAPES[kind] || SHAPES.suv;
  const wheel = ([x, y, r]) => {
    const spokes = Array.from({ length: 6 }, (_, i) => {
      const a = (i * Math.PI) / 3;
      return `<line x1="${x}" y1="${y}" x2="${(x + Math.cos(a) * r * 0.72).toFixed(1)}" y2="${(y + Math.sin(a) * r * 0.72).toFixed(1)}"/>`;
    }).join("");
    return (
      `<circle cx="${x}" cy="${y - 2}" r="${r + 5}" fill="#0b0f17"/>` +
      `<circle cx="${x}" cy="${y}" r="${r}" fill="#1b2230" stroke="#3a4658" stroke-width="3"/>` +
      `<circle cx="${x}" cy="${y}" r="${r * 0.72}" fill="url(#rim-${uid})"/>` +
      `<g stroke="#0e131c" stroke-width="3" stroke-linecap="round">${spokes}</g>` +
      `<circle cx="${x}" cy="${y}" r="${r * 0.16}" fill="#2b3442"/>`
    );
  };
  // The view box ends at the tyres, so the silhouette stands on the same ground line as the photos.
  return `<svg class="car-silhouette" viewBox="0 24 400 122" preserveAspectRatio="xMidYMax meet" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="paint-${uid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#9aa6b6"/><stop offset="0.45" stop-color="#5b6677"/><stop offset="1" stop-color="#262d39"/>
    </linearGradient>
    <linearGradient id="glass-${uid}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1e2a3a"/><stop offset="1" stop-color="#0a0f18"/>
    </linearGradient>
    <radialGradient id="rim-${uid}"><stop offset="0" stop-color="#4a5566"/><stop offset="1" stop-color="#202733"/></radialGradient>
  </defs>
  <path d="${s.body}" fill="url(#paint-${uid})" stroke="var(--accent-glow)" stroke-opacity="0.55" stroke-width="1.4"/>
  ${s.windows.map((d) => `<path d="${d}" fill="url(#glass-${uid})" stroke="var(--accent-glow)" stroke-opacity="0.25" stroke-width="1"/>`).join("")}
  ${s.rails ? `<path d="${s.rails}" stroke="#2a3240" stroke-width="3" stroke-linecap="round"/>` : ""}
  ${s.spoiler ? `<path d="${s.spoiler}" stroke="#2a3240" stroke-width="4" stroke-linecap="round"/>` : ""}
  ${s.intake ? `<path d="${s.intake}" fill="#0e131c"/>` : ""}
  <path d="${s.body}" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="6" transform="translate(0 -3)"/>
  <path class="car-drl" d="${s.drl}" stroke="#e8fbff" stroke-width="3.5" stroke-linecap="round"/>
  <path d="${s.tail}" stroke="#f43f5e" stroke-opacity="0.7" stroke-width="3" stroke-linecap="round"/>
  ${s.wheels.map(wheel).join("")}
</svg>`;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export class HeroShowcase {
  constructor(root) {
    this.root = root;
    this.stage = root.querySelector("#podium-stage");
    this.pills = root.querySelector("#segment-pills");
    this.brandList = root.querySelector("#hero-brand-list");
    this.brandSearch = root.querySelector("#hero-brand-search");
    this.brandHeading = root.querySelector("#hero-brands-heading");
    this.panel = root.querySelector("#hero-brand-panel");
    this.live = root.querySelector("#podium-live");
    this.active = 0;
    this.rot = 0; // carousel position in places, fractional while turning
    this.target = 0; // where the current turn ends (not wrapped, so turns take the short way)
    this.frame = 0;
    this.turned = false; // the visitor has turned the carousel
    this.query = "";
    this.selectedBrand = null;
    this.brandsByName = new Map(BRANDS.map((b) => [b.name.toLowerCase(), b]));
    this.cars = [];
    this.pillButtons = [];
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    this.narrow = window.matchMedia?.("(max-width: 767px)");
  }

  init() {
    const intro = !this.reducedMotion && this.inView();
    if (intro) this.root.classList.add("is-intro-wait");
    this.buildStage();
    this.buildPills();
    this.place();
    this.measure();
    this.render();
    this.renderBrands();
    this.bindStage();
    this.bindParallax();
    this.brandSearch?.addEventListener("input", () => {
      this.query = this.brandSearch.value.trim().toLowerCase();
      this.renderBrands();
    });
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        this.measure();
        this.render();
      }).observe(this.stage);
    }
    this.narrow?.addEventListener?.("change", () => {
      this.measure();
      this.render();
    });
    if (intro) void this.playIntro();
    else this.settle(false);
  }

  get segment() {
    return SEGMENTS[this.active];
  }

  inView() {
    const r = this.root.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight;
  }

  buildStage() {
    const layer = this.stage.querySelector(".podium-cars");
    SEGMENTS.forEach((seg, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "podium-car";
      btn.dataset.segment = seg.id;
      const shadow = document.createElement("span");
      shadow.className = "car-shadow";
      const inner = document.createElement("span");
      inner.className = "car-inner";
      inner.innerHTML = silhouetteSvg(seg.silhouette, seg.id);
      const img = new Image();
      img.className = "car-photo";
      img.alt = "";
      img.decoding = "async";
      // The front car is the largest thing on the page: fetch it first (index.html preloads it too).
      img.fetchPriority = i === this.active ? "high" : "low";
      img.addEventListener("load", () => inner.classList.add("has-photo"));
      img.addEventListener("error", () => img.remove());
      img.src = seg.image;
      // Studio light sweep over the body, masked by the car photo itself (see .car-sheen in hero.css).
      const sheen = document.createElement("span");
      sheen.className = "car-sheen";
      sheen.style.setProperty("--car-mask", `url("${seg.image}")`);
      inner.append(img, sheen);
      btn.append(shadow, inner);
      btn.addEventListener("click", () => this.select(i));
      layer.append(btn);
      this.cars.push(btn);
    });
  }

  /** Read the sizes the orbit is drawn in: car width (CSS) and stage height. */
  measure() {
    this.layout = this.narrow?.matches ? ORBIT.narrow : ORBIT.wide;
    this.carWidth = this.cars[0]?.offsetWidth || 0;
    this.stageHeight = this.stage.clientHeight || 0;
  }

  /** Draw every car at its place on the orbit for the current carousel position. */
  render() {
    const n = SEGMENTS.length;
    this.cars.forEach((car, i) => {
      const p = orbitPose(i - this.rot, n, this.layout);
      const x = (p.x * this.carWidth).toFixed(1);
      const y = (p.y * this.stageHeight).toFixed(1);
      car.style.transform = `translate(-50%, -100%) translate3d(${x}px, ${y}px, 0) scale(${p.scale.toFixed(4)})`;
      car.style.zIndex = String(10 + Math.round(p.depth * 100));
      car.style.visibility = p.opacity < 0.01 ? "hidden" : "";
      car.style.setProperty("--car-o", p.opacity.toFixed(3));
      car.style.setProperty("--car-b", p.brightness.toFixed(3));
      car.style.setProperty("--car-s", p.saturate.toFixed(3));
    });
  }

  /** Animate the carousel to `target`; a new turn starts from wherever the last one is. */
  turnTo(target, duration, ease = easeOutCubic) {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.reducedMotion || !duration) {
      this.rot = target;
      this.render();
      this.settle(false);
      return;
    }
    const from = this.rot;
    const start = performance.now();
    this.stage.classList.add("is-turning");
    this.cars.forEach((car) => car.classList.remove("is-idle"));
    const step = (now) => {
      const t = Math.min(1, (now - start) / duration);
      this.rot = from + (target - from) * ease(t);
      this.render();
      if (t < 1) {
        this.frame = requestAnimationFrame(step);
      } else {
        this.frame = 0;
        this.settle(true);
      }
    };
    this.frame = requestAnimationFrame(step);
  }

  /**
   * A car has arrived in front: the podium ring pulses once and the light starts to sweep over it.
   * The car itself stands still: a slow float of a few pixels makes a sharp photo flicker between
   * crisp and soft at every pixel it crosses, which reads as stutter however smoothly it is drawn.
   */
  settle(landed) {
    this.stage.classList.remove("is-turning");
    if (this.reducedMotion) return;
    this.cars.forEach((car, i) => car.classList.toggle("is-idle", i === this.active));
    if (!landed) return;
    this.stage.classList.remove("is-landed");
    void this.stage.offsetWidth; // restart the ring animation
    this.stage.classList.add("is-landed");
  }

  /** The cars spin in along the orbit once the front photo is ready (or after IMAGE_WAIT_MS). */
  async playIntro() {
    const photo = this.cars[this.active].querySelector(".car-photo");
    await Promise.race([
      photo?.decode?.().catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, IMAGE_WAIT_MS)),
    ]);
    this.root.classList.remove("is-intro-wait");
    if (this.turned) return; // the visitor already turned the carousel: no spin over it
    this.root.classList.add("is-intro");
    this.rot = this.target - INTRO_SPIN;
    this.render();
    this.turnTo(this.target, INTRO_MS, easeOutQuart);
  }

  buildPills() {
    SEGMENTS.forEach((seg, i) => {
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "segment-pill";
      pill.textContent = seg.label;
      pill.addEventListener("click", () => this.select(i));
      this.pills.append(pill);
      this.pillButtons.push(pill);
    });
  }

  /** Labels, focus order and pill state for the active body type (the orbit draws the positions). */
  place() {
    const n = SEGMENTS.length;
    this.cars.forEach((car, i) => {
      const slot = slotFor((i - this.active + n) % n, n);
      car.dataset.slot = String(slot);
      const seg = SEGMENTS[i];
      const isActive = slot === 0;
      car.classList.toggle("is-active", isActive);
      car.setAttribute("aria-label", isActive ? `${seg.label} (shown)` : `Show ${seg.label}`);
      car.setAttribute("aria-pressed", String(isActive));
      car.tabIndex = slot === 3 ? -1 : 0;
    });
    this.pillButtons.forEach((pill, i) => pill.setAttribute("aria-pressed", String(i === this.active)));
    this.root.dataset.segment = this.segment.id;
  }

  select(index) {
    const n = SEGMENTS.length;
    const next = ((index % n) + n) % n;
    if (next === this.active) return;
    // Turn the short way round: a car two places away on a four-car orbit turns forward.
    let places = (next - this.active + n) % n;
    if (places > n / 2) places -= n;
    this.active = next;
    this.target += places;
    this.turned = true;
    this.selectedBrand = null;
    this.place();
    this.renderBrands();
    this.turnTo(this.target, TURN_MS + (Math.abs(places) - 1) * TURN_STEP_MS);
    if (this.live) this.live.textContent = `${this.segment.label} selected. ${this.visibleBrands().length} brands.`;
  }

  rotate(step) {
    this.select(this.active + step);
  }

  bindStage() {
    this.stage.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight") {
        event.preventDefault();
        this.rotate(1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        this.rotate(-1);
      }
    });
    let startX = null;
    let startY = null;
    this.stage.addEventListener(
      "touchstart",
      (event) => {
        startX = event.touches[0].clientX;
        startY = event.touches[0].clientY;
      },
      { passive: true }
    );
    this.stage.addEventListener(
      "touchend",
      (event) => {
        if (startX === null) return;
        const dx = event.changedTouches[0].clientX - startX;
        const dy = event.changedTouches[0].clientY - startY;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) this.rotate(dx < 0 ? 1 : -1);
        startX = null;
      },
      { passive: true }
    );
  }

  /** Light mouse parallax for the floor grid and the light, one write per animation frame. */
  bindParallax() {
    if (this.reducedMotion || !window.matchMedia?.("(pointer: fine)").matches) return;
    let target = { x: 0, y: 0 };
    let frame = 0;
    const apply = () => {
      frame = 0;
      this.root.style.setProperty("--px", target.x.toFixed(3));
      this.root.style.setProperty("--py", target.y.toFixed(3));
    };
    this.stage.addEventListener("pointermove", (event) => {
      const r = this.stage.getBoundingClientRect();
      target = { x: (event.clientX - r.left) / r.width - 0.5, y: (event.clientY - r.top) / r.height - 0.5 };
      if (!frame) frame = requestAnimationFrame(apply);
    });
    this.stage.addEventListener("pointerleave", () => {
      target = { x: 0, y: 0 };
      if (!frame) frame = requestAnimationFrame(apply);
    });
  }

  // -------------------------------------------------------------------------
  // Brand showcase
  // -------------------------------------------------------------------------

  visibleBrands() {
    return this.segment.brands
      .map((name) => this.brandsByName.get(name.toLowerCase()))
      .filter((b) => b && (!this.query || b.name.toLowerCase().includes(this.query)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  renderBrands() {
    const seg = this.segment;
    if (this.brandHeading) this.brandHeading.textContent = `Brands with ${seg.label === "SUV" ? "SUVs" : `${seg.label.toLowerCase()} cars`}`;
    const brands = this.visibleBrands();
    if (!brands.length) {
      const empty = document.createElement("p");
      empty.className = "hero-empty";
      empty.textContent = `No ${seg.label} brand matches "${this.query}".`;
      this.brandList.replaceChildren(empty);
    } else {
      this.brandList.replaceChildren(
        ...brands.map((b, i) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "hero-brand";
          chip.style.setProperty("--i", String(Math.min(i, 30)));
          chip.setAttribute("aria-pressed", String(this.selectedBrand === b.make));
          if (b.logoUrl) {
            const img = document.createElement("img");
            img.src = b.logoUrl;
            img.alt = "";
            img.width = 22;
            img.height = 22;
            chip.append(img);
          } else {
            const badge = document.createElement("span");
            badge.className = "hero-initials";
            badge.textContent = b.initials;
            chip.append(badge);
          }
          chip.append(document.createTextNode(b.name));
          chip.addEventListener("click", () => this.openBrand(b));
          return chip;
        })
      );
    }
    if (!this.selectedBrand) this.panel.hidden = true;
  }

  async openBrand(brand) {
    this.selectedBrand = brand.make;
    this.renderBrands();
    const seg = this.segment;
    // The research app loads in parallel with the hero; the panel is the first place that needs it.
    const { App, modelPageUrl } = await import("./script.js");
    const page = App.page;
    const res = page.listAllModels({ make: brand.make, type: seg.catalogType, current: true, limit: 12 });
    const panel = this.panel;
    panel.hidden = false;

    const head = document.createElement("div");
    head.className = "hero-panel-head";
    const title = document.createElement("h3");
    title.textContent = `${brand.name} · ${seg.label}`;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "hero-panel-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", () => {
      this.selectedBrand = null;
      this.renderBrands();
    });
    head.append(title, close);

    const note = document.createElement("p");
    note.className = "hero-panel-note";
    note.textContent =
      seg.catalogType === "car"
        ? `Current ${brand.name} cars. NHTSA lists sedans, sports cars and compacts together as cars.`
        : `Current ${brand.name} SUVs and vans.`;

    const grid = document.createElement("div");
    grid.className = "hero-models";
    if (res.ok && res.models.length) {
      await page.loadPhotos();
      for (const m of res.models) {
        const card = document.createElement("a");
        card.className = "hero-model";
        card.href = modelPageUrl(m.make, m.model);
        const photo = page.photoFor(m.make, m.model);
        if (photo) {
          const img = document.createElement("img");
          img.src = photo.url;
          img.alt = "";
          img.loading = "lazy";
          img.addEventListener("error", () => img.remove());
          card.append(img);
        }
        const name = document.createElement("strong");
        name.textContent = m.model;
        const years = document.createElement("span");
        years.textContent = `Open model · ${m.lastYear}`;
        card.append(name, years);
        grid.append(card);
      }
    } else {
      const empty = document.createElement("p");
      empty.className = "hero-empty";
      empty.textContent = `NHTSA lists no current ${brand.name} ${seg.catalogType === "car" ? "cars" : "SUVs"}.`;
      grid.append(empty);
    }

    const all = document.createElement("button");
    all.type = "button";
    all.className = "hero-panel-all";
    all.textContent = `See all ${brand.name} models →`;
    all.addEventListener("click", () => {
      page.openAllModels({ make: brand.make, type: seg.catalogType });
      document.getElementById("view-models")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });

    panel.replaceChildren(head, note, grid, all);
  }
}

// Start in the browser only (tests import this module for its data and helpers).
if (typeof window !== "undefined") {
  const root = document.getElementById("hero");
  if (root?.querySelector?.("#podium-stage")) new HeroShowcase(root).init();
}
