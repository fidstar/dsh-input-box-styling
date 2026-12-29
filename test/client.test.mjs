import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLIENT_SOURCE = fs.readFileSync(path.join(ROOT, "lib", "client.js"), "utf8");

function loadClientExports() {
  let definition = null;
  vm.runInNewContext(CLIENT_SOURCE, {
    window: {
      __ModuleLoader__: {
        load(value) {
          definition = value;
        },
      },
    },
    console,
  });
  assert.ok(definition, "client bundle must register with the module loader");
  assert.equal(definition.id, "dsh-input-box-styling");
  return definition.factory(() => {
    throw new Error("this plugin should not require extra modules");
  });
}

const client = loadClientExports();
const api = client.__test;

test("bundle registers an apply function and injects nothing it does not use", () => {
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(Array.from(client.inject), []);
});

test("rolling grows only from collected snow and stops at the 60px diameter limit", () => {
  assert.equal(api.ROLL_MIN_R, 6);
  assert.equal(api.ROLL_MAX_R, 30);
  assert.equal(api.SNOW_PICKUP_RATE, 0.25);
  assert.equal(api.CAP_BINS, 128);
  assert.equal(api.snowballRadiusFromCollected(6, 0), 6);
  let previous = api.ROLL_MIN_R;
  for (const area of [1, 10, 50, 150, 500, 1500, 5000, 100000]) {
    const radius = api.snowballRadiusFromCollected(6, area);
    assert.ok(radius >= previous - 1e-9);
    assert.ok(radius <= api.ROLL_MAX_R);
    previous = radius;
  }
  const areaForMax = Math.PI * (30 * 30 - 6 * 6);
  assert.ok(Math.abs(api.snowballRadiusFromCollected(6, areaForMax) - 30) < 1e-9);
  assert.equal(api.snowballRadiusFromCollected(29, 100000), api.ROLL_MAX_R);
  assert.ok(api.snowballContactHalfWidth(30) > api.snowballContactHalfWidth(6));
  const onePassAtMaxSnow = api.SNOW_PICKUP_RATE * 8 * 733;
  assert.ok(
    api.snowballRadiusFromCollected(6, onePassAtMaxSnow) < 30,
    "a single full-width swipe even over the thickest snow must not reach collapse"
  );
});

test("rolling really takes snow from the cap and a cleared trail yields no more growth", () => {
  const profile = new Float32Array(64);
  profile.fill(4);
  const start = 0;
  const end = 256;
  const before = Array.from(profile).reduce((sum, depth) => sum + depth, 0) * (end - start) / profile.length;
  const first = api.collectSnowFromCap(profile, start, end, 128, 12, 10);
  const after = Array.from(profile).reduce((sum, depth) => sum + depth, 0) * (end - start) / profile.length;
  assert.ok(first > 0);
  assert.ok(profile[32] < 4, "snow under the ball must be consumed");
  assert.equal(profile[0], 4, "snow away from the ball must stay untouched");
  assert.ok(Math.abs(before - after - first) < 1e-6, "removed snow area must match the collected amount");

  const second = api.collectSnowFromCap(profile, start, end, 128, 12, 10);
  assert.ok(second < first, "rolling over the same cleared spot collects less snow");

  const empty = new Float32Array(64);
  assert.equal(api.collectSnowFromCap(empty, start, end, 128, 12, 100), 0);
  const frozen = new Float32Array(64);
  frozen.fill(4);
  assert.equal(api.collectSnowFromCap(frozen, start, end, 128, 12, 0), 0);

  const swept = new Float32Array(64);
  swept.fill(4);
  const sweptArea = api.collectSnowAlongPath(swept, 0, 256, 40, 216, 12, 0.5);
  assert.ok(sweptArea > 0);
  assert.ok(swept[16] < 4 && swept[32] < 4 && swept[48] < 4, "a fast flick must clear the whole trail");
  assert.equal(swept[0], 4);
});

test("snow depth increases and hard-caps at 8px", () => {
  assert.equal(api.MAX_DEPTH, 8);
  let depth = 0;
  for (let i = 0; i < 2400; i++) {
    const next = api.nextSnowDepth(depth, 1 / 60, 2);
    assert.ok(next >= depth);
    assert.ok(next <= 8);
    depth = next;
  }
  assert.equal(api.nextSnowDepth(7.99, 1, 50), 8);
  assert.equal(api.nextSnowDepth(8, 10, 100), 8);
  assert.equal(api.nextSnowDepth(0, 0, 0), 0);
  assert.ok(api.nextSnowDepth(0.5, 1, 0) > 0.5);
});

test("a snowman only forms when one ball touches from above (released on top)", () => {
  assert.equal(api.ballRestCenter(300, 12), 289);
  assert.equal(api.ballRestCenter(300, 30), 271);
  const other = { x: 100, y: 128, r: 10 };
  const onTop = { x: 100, y: 108, r: 10 };
  assert.equal(api.snowballsStackOnTop(onTop, other), true);
  assert.equal(api.snowballsStackOnTop({ x: 100, y: 148, r: 10 }, other), false);
  assert.equal(api.snowballsStackOnTop({ x: 120, y: 128, r: 10 }, other), false);
  assert.equal(api.snowballsStackOnTop({ x: 100, y: 106, r: 10 }, other), false);
  assert.equal(api.snowballsStackOnTop({ x: 100, y: 107.5, r: 10 }, other), true);
  assert.equal(api.snowballsStackOnTop({ x: 100, y: 107.5, r: 10 }, other, 0), false);
  assert.equal(api.snowballsStackOnTop(onTop, onTop), false);
  assert.equal(api.snowballsStackOnTop(onTop, null), false);
});

test("the body and head take the exact radii of the lower and upper snowballs", () => {
  const a = api.snowmanSpec(24, 16);
  assert.equal(a.bodyR, 24);
  assert.equal(a.headR, 16);
  assert.equal(a.bodyScale, 24 / 34);
  assert.equal(a.headScale, 16 / 23);
  assert.ok(a.height > a.bodyR * 2 + a.headR * 2);
  const b = api.snowmanSpec(12, 30);
  assert.equal(b.bodyR, 12);
  assert.equal(b.headR, 30);
  assert.equal(b.bodyScale, 12 / 34);
  assert.equal(b.headScale, 30 / 23);
  assert.ok(b.headScale > b.bodyScale);
  assert.notEqual(a.height, b.height);
  const svg = api.buildSnowmanSvg(42, 24, 16);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/);
  assert.match(svg, /scale\(0\.70588\)/);
  assert.match(svg, /scale\(0\.69565\)/);
  assert.match(svg, /dsh-snow-body-42/);
  assert.match(svg, /data-dsh-snow-eye="left"/);
  assert.match(svg, /data-dsh-snow-eye="right"/);
  assert.equal((svg.match(/class="dsh-snow-pupil"/g) || []).length, 2);
  assert.equal((svg.match(/class="dsh-snow-glint"/g) || []).length, 2);
  assert.match(svg, /<\/svg>$/);
  assert.doesNotMatch(svg, /\$\{/);
});

test("snowballs render as SVG circles so their silhouette stays round at every size", () => {
  const small = api.buildSnowballSvg(7);
  const large = api.buildSnowballSvg(8);
  assert.match(small, /viewBox="0 0 100 100"/);
  assert.match(small, /<circle cx="50" cy="50" r="48\.4"/);
  assert.match(small, /dsh-snow-ball-shade-7/);
  assert.match(large, /dsh-snow-ball-shade-8/);
  assert.doesNotMatch(small, /\$\{/);
});

test("hero workspace row is found among composer stack siblings without relying on hashed classes", () => {
  const fake = (menus, extra = {}) => ({
    nodeType: 1,
    children: [],
    hidden: false,
    hasAttribute(name) {
      return name === "data-composer-dock" ? !!extra.dock : false;
    },
    querySelectorAll(selector) {
      return selector === 'button[aria-haspopup="menu"]' ? { length: menus } : [];
    },
    querySelector(selector) {
      if (selector === "[data-composer-card]") return null;
      if (selector === 'button[aria-haspopup="menu"]') return menus > 0 ? {} : null;
      return null;
    },
  });
  const inputRoot = fake(0);
  const hero = fake(0);
  const row = fake(2);
  const dock = fake(2, { dock: true });
  const stack = { children: [hero, row, dock, inputRoot] };
  assert.equal(api.findWorkspaceRowNode(stack, inputRoot), row);
  assert.equal(api.findWorkspaceRowNode({ children: [hero, inputRoot] }, inputRoot), null);
  assert.equal(api.findWorkspaceRowNode({ children: [hero, fake(1), inputRoot] }, inputRoot).nodeType, 1);
});

test("clamping keeps entities inside the composer", () => {
  const geometry = { left: 100, right: 500 };
  assert.equal(api.clampCenterX(50, 10, geometry), 112);
  assert.equal(api.clampCenterX(900, 10, geometry), 488);
  assert.equal(api.clampCenterX(300, 10, geometry), 300);
  assert.equal(api.clampCenterX(300, 500, geometry), 300);
});

test("stylesheet and manifest carry the required anchors and files", () => {
  assert.match(api.CSS, /\[data-dsh-snow-input\]\{order:2!important/);
  assert.match(api.CSS, /\[data-dsh-snow-row\]\{order:3!important/);
  assert.match(api.CSS, /\.dsh-snow-layer\{position:fixed/);
  assert.match(api.CSS, /\.dsh-snow-ball\{/);
  assert.match(api.CSS, /\.dsh-snow-ball>svg\{display:block/);
  assert.match(api.CSS, /@keyframes dsh-snowman-pop/);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(manifest.name, "dsh-input-box-styling");
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(manifest.dsh.client.platform, "web");
  for (const relative of [manifest.main, manifest.exports["./client"], manifest.dsh.bundle.patch]) {
    assert.ok(fs.existsSync(path.join(ROOT, relative)), `${relative} must exist`);
  }
  assert.match(
    fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8"),
    /name: dsh-input-box-styling/
  );
});

test("host half applies silently and is importable", async () => {
  const host = await import("../lib/index.js");
  assert.equal(typeof host.apply, "function");
  assert.doesNotThrow(() => host.apply());
});
