// Feedback #128: the Fast Hoops hands must stay compact and must never cover the aim or the
// hoop, and the aiming arrow must match the shot. Projects the real geometry through the shooting cameras used on web and native.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as THREE from "../client/node_modules/three/build/three.module.js";
import { buildHand } from "../client/src/hoopsHands.ts";
import { aimArrowScale, aimCurve, createAimArrow, createAimCurve, shapeAimArrow } from "../client/src/aimGuide.ts";
import { AIM_REACH, BALL_RADIUS, HOOP_Y, IDEAL_POWER, shotTarget } from "../client/src/freeThrow.ts";

const source = readFileSync(new URL("../client/src/CourtWorld.tsx", import.meta.url), "utf8");
const number = name => Number(source.match(new RegExp(`const ${name} = ([\\d.]+)`))[1]);
const point = name => {
  const [, x, y, z] = source.match(new RegExp(`const ${name} = \\{ x: ([\\d.]+), y: ([\\d.]+), z: ([\\d.]+) \\}`));
  return new THREE.Vector3(+x, +y, +z);
};
const rest = point("REST_BALL");
const release = point("RELEASE_BALL");
const [, webY, nativeY, webZ, nativeZ] = source.match(
  /rig\.position\.set\(SHOOTER_X, web \? ([\d.]+) : ([\d.]+), SHOOTER_Z - \(web \? ([\d.]+) : ([\d.]+)\)\)/);
const [, webLook, nativeLook] = source.match(/const lookY = web \? ([\d.]+) : ([\d.]+)/);
const fov = file => Number(readFileSync(new URL(`../client/src/${file}`, import.meta.url), "utf8").match(/fov: (\d+)/)[1]);
const cameras = {
  web: { y: +webY, z: number("SHOOTER_Z") - webZ, look: +webLook, fov: fov("Court.web.tsx") },
  native: { y: +nativeY, z: number("SHOOTER_Z") - nativeZ, look: +nativeLook, fov: fov("Court.tsx") },
};
const hoops = [-1.35, 0, 1.35].flatMap(x => [8.8, 12.6].map(z => ({ x, z })));

const hand = buildHand();
const triangles = Object.values(hand).flatMap(geometry => {
  const position = geometry.getAttribute("position");
  const index = geometry.getIndex().array;
  const at = vertex => new THREE.Vector3().fromBufferAttribute(position, vertex);
  return Array.from({ length: index.length / 3 }, (_, i) => [0, 1, 2].map(corner => at(index[i * 3 + corner])));
});
const vertices = triangles.flat();

function eachView(check) {
  for (const [name, view] of Object.entries(cameras)) {
    for (const hoop of hoops) {
      // Square pixels: measure in camera-height units so the court's aspect ratio does not matter.
      const camera = new THREE.PerspectiveCamera(view.fov, 1, 0.05, 60);
      camera.position.set(number("SHOOTER_X"), view.y, view.z);
      camera.lookAt(hoop.x * 0.35, view.look, hoop.z - 1.2);
      camera.updateMatrixWorld();
      for (const raise of [0, 0.5, 1]) {
        const ball = rest.clone().lerp(release, raise);
        const project = p => {
          const q = p.clone().project(camera);
          return new THREE.Vector2(q.x, q.y);
        };
        const shapes = [1, -1].flatMap(side => triangles.map(corners =>
          corners.map(p => project(new THREE.Vector3(p.x * side, p.y, p.z).add(ball)))));
        check({ label: `${name} hoop ${hoop.x},${hoop.z} raise ${raise}`, camera, hoop, ball, project, shapes });
      }
    }
  }
}

const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
function covers([a, b, c], p) {
  const s = [cross(a, b, p), cross(b, c, p), cross(c, a, p)];
  return s.every(v => v >= 0) || s.every(v => v <= 0);
}

test("hands are compact and built from finite, outward-facing geometry", () => {
  for (const [name, geometry] of Object.entries(hand)) {
    assert.ok(Array.from(geometry.getAttribute("position").array).every(Number.isFinite), `${name} has finite positions`);
    assert.ok(Array.from(geometry.getAttribute("normal").array).every(Number.isFinite), `${name} has finite normals`);
    // A closed mesh wound outward has positive signed volume. Inside-out parts would render hollow.
    const position = geometry.getAttribute("position");
    const index = geometry.getIndex().array;
    const [a, b, c] = [0, 1, 2].map(() => new THREE.Vector3());
    let volume = 0;
    for (let i = 0; i < index.length; i += 3) {
      [a, b, c].forEach((v, corner) => v.fromBufferAttribute(position, index[i + corner]));
      volume += a.dot(b.cross(c)) / 6;
    }
    assert.ok(volume > 0, `${name} faces outward (volume ${volume})`);
  }
  const reach = Math.max(...vertices.map(p => p.length()));
  assert.ok(reach < BALL_RADIUS * 2.5, `hand and sleeve reach ${reach.toFixed(3)} from the ball centre`);
  assert.ok(triangles.length < 4000, `${triangles.length} triangles per hand`);
});

test("hands touch the ball", () => {
  const nearest = Math.min(...vertices.map(p => p.length()));
  assert.ok(Math.abs(nearest - BALL_RADIUS) < 0.012, `closest skin is ${nearest.toFixed(3)} from the ball centre`);
});

const AIMS = [-1, -0.5, 0, 0.5, 1];
function curveFor({ camera, ball, hoop }, direction) {
  return aimCurve(camera.position, ball, direction, hoop.z, createAimCurve());
}
const along = ({ from, bend, tip }, t) => new THREE.Vector3()
  .addScaledVector(from, (1 - t) ** 2).addScaledVector(bend, 2 * t * (1 - t)).addScaledVector(tip, t * t);

test("the aiming arrow points exactly where a perfect shot goes", () => {
  eachView(view => {
    for (const direction of AIMS) {
      const { tip } = curveFor(view, direction);
      const target = shotTarget({ power: IDEAL_POWER, accuracy: 0, direction }, view.hoop.x, view.hoop.z);
      const shown = view.project(tip);
      const actual = view.project(new THREE.Vector3(target.x, HOOP_Y - 0.7, target.z));
      assert.ok(shown.distanceTo(actual) < 1e-6, `${view.label} aim ${direction}: tip matches the shot`);
    }
  });
});

test("the arrow starts on the ball, rises with it and stays long enough to read", () => {
  eachView(view => {
    for (const direction of AIMS) {
      const curve = curveFor(view, direction);
      assert.ok(Math.abs(curve.from.distanceTo(view.ball) - BALL_RADIUS) < 0.02, `${view.label}: starts at the ball`);
      const length = view.project(curve.tip).distanceTo(view.project(curve.from));
      // Screen height is 2 in these units.
      assert.ok(length > 0.12, `${view.label} aim ${direction}: arrow is ${length.toFixed(3)} long`);
    }
  });
});

test("the arrow bends toward the aim and its shape stays finite", () => {
  const geometry = createAimArrow();
  eachView(view => {
    for (const direction of AIMS) {
      const curve = curveFor(view, direction);
      for (const edge of [0, 0.0055]) {
        shapeAimArrow(geometry, curve, edge);
        assert.ok(Array.from(geometry.getAttribute("position").array).every(Number.isFinite), view.label);
      }
      if (Math.abs(direction) === 1) {
        const [a, m, b] = [0, 0.5, 1].map(t => view.project(along(curve, t)));
        const bow = Math.abs(cross(a, b, m)) / a.distanceTo(b);
        assert.ok(bow > 0.01, `${view.label} aim ${direction}: visibly curved (${bow.toFixed(3)})`);
      }
    }
  });
});

test("the arrow gets thicker on small courts and keeps its size on large ones", () => {
  assert.equal(aimArrowScale(665), 1);
  assert.equal(aimArrowScale(208), 2);
  assert.ok(aimArrowScale(315) > 1.4);
  assert.equal(aimArrowScale(0), 2);
  const curve = aimCurve(new THREE.Vector3(0.28, 1.62, -1.05), rest, 0, 12.2, createAimCurve());
  const width = scale => {
    const geometry = createAimArrow();
    shapeAimArrow(geometry, curve, 0, scale);
    const position = geometry.getAttribute("position");
    const [a, b] = [20, 21].map(i => new THREE.Vector3().fromBufferAttribute(position, i));
    return a.distanceTo(b);
  };
  assert.ok(width(2) > width(1) * 1.8);
});

test("hands never sit on the aiming arrow above the ball", () => {
  eachView(view => {
    const centre = view.project(view.ball);
    const radius = view.project(view.ball.clone().setY(view.ball.y + BALL_RADIUS)).distanceTo(centre);
    for (const direction of AIMS) {
      const curve = curveFor(view, direction);
      for (let step = 0; step <= 40; step += 1) {
        const p = view.project(along(curve, step / 40));
        if (p.distanceTo(centre) < radius) continue;
        assert.ok(!view.shapes.some(shape => covers(shape, p)), `${view.label} aim ${direction}: hand overlaps the arrow`);
      }
    }
  });
});

test("the arrow tip stays below the rim it points at", () => {
  eachView(view => {
    for (const direction of AIMS) {
      const rim = view.project(new THREE.Vector3(direction * AIM_REACH, HOOP_Y - 0.5, view.hoop.z));
      assert.ok(view.project(curveFor(view, direction).tip).y < rim.y, view.label);
    }
  });
});

test("hands never cover the rim or the backboard", () => {
  eachView(({ label, hoop, project, shapes }) => {
    const rim = project(new THREE.Vector3(hoop.x, HOOP_Y - 0.5, hoop.z));
    const top = Math.max(...shapes.flat().map(p => p.y));
    assert.ok(top < rim.y, `${label}: fingertips stay below the net`);
  });
});
