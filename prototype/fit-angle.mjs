// Fit the prototype camera (yaw, pitch, roll) and wing dihedral to the reference
// screenshot's landmarks, using the same projection as prototype/angle.ts.
// Landmarks are directions from the eye (so the tail's length, a proportion of our
// dragon rather than of the angle, doesn't count), plus where the eye sits
// relative to the line between the wingtips.
//
// Usage: node prototype/fit-angle.mjs

const DEG = Math.PI / 180;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(...a) || 1;
  return a.map((v) => v / l);
};

// Our dragon's landmarks in its own frame (x forward, y right, z up), in body lengths.
// Eye: EYE_S = 0.072 behind the snout, which is SHOULDER = 0.27 ahead of the shoulder;
// 0.68 of the skull's half-width (0.065) out from the centre line, on the near (left) side.
// Tail tip: the spade, 0.99 of a length from the snout. Wingtip: the first finger, 0.193
// behind the shoulder once swept and fanned in this pose, 0.705 out (0.47 × span 1.5).
const L = {
  eye: [0.27 - 0.072, -0.065 * 0.68, 0],
  tail: [0.27 - 0.99, 0, 0],
  tipBack: 0.193,
  tipOut: 0.705,
};

// Reference landmarks (prototype/reference-view.png, 900×500), y down.
const REF = { eye: [590, 290], tail: [180, 138], far: [810, 82], near: [390, 445] };

function project(yaw, pitch, roll, phi) {
  const D0 = norm([Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch)]);
  const R0 = norm(cross(D0, [0, 0, 1]));
  const U0 = cross(R0, D0);
  const r = (v) => [v[0], v[1] * Math.cos(-roll) - v[2] * Math.sin(-roll), v[1] * Math.sin(-roll) + v[2] * Math.cos(-roll)];
  const R = r(R0);
  const U = r(U0);
  const s = (p) => [dot(p, R), -dot(p, U)];
  const near = [-L.tipBack, -L.tipOut * Math.cos(phi), L.tipOut * Math.sin(phi)];
  const far = [-L.tipBack, L.tipOut * Math.cos(phi), L.tipOut * Math.sin(phi)];
  return { eye: s(L.eye), tail: s(L.tail), near: s(near), far: s(far) };
}

const angleFromEye = (P, k) => Math.atan2(-(P[k][1] - P.eye[1]), P[k][0] - P.eye[0]);
function eyeOffset(P) {
  const span = Math.hypot(P.far[0] - P.near[0], P.far[1] - P.near[1]);
  const mx = (P.far[0] + P.near[0]) / 2;
  const my = (P.far[1] + P.near[1]) / 2;
  return [(P.eye[0] - mx) / span, (P.eye[1] - my) / span];
}
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const refA = { tail: angleFromEye(REF, "tail"), far: angleFromEye(REF, "far"), near: angleFromEye(REF, "near") };
const refO = eyeOffset(REF);

const span = (P) => Math.hypot(P.far[0] - P.near[0], P.far[1] - P.near[1]);
const reach = (P, k) => Math.hypot(P[k][0] - P.eye[0], P[k][1] - P.eye[1]) / span(P);
const refR = { tail: reach(REF, "tail"), far: reach(REF, "far"), near: reach(REF, "near") };

function error(P) {
  let e = 0;
  for (const k of ["tail", "far", "near"]) e += wrap(angleFromEye(P, k) - refA[k]) ** 2;
  const o = eyeOffset(P);
  // An eye offset of 0.1 span counts like ~6° of angle error.
  e += ((o[0] - refO[0]) ** 2 + (o[1] - refO[1]) ** 2) * 1.0;
  // Distances from the eye, relative to the span, so the fit can't cheat by turning a part
  // edge-on. The tail counts less: ours is shorter than the reference's by design.
  e += 2 * ((reach(P, "far") - refR.far) ** 2 + (reach(P, "near") - refR.near) ** 2);
  e += 0.5 * (reach(P, "tail") - refR.tail) ** 2;
  return e;
}

let best = { e: Infinity };
for (let yaw = 60; yaw <= 240; yaw += 1)
  for (let pitch = -30; pitch <= 70; pitch += 1)
    for (let roll = -30; roll <= 70; roll += 2)
      for (let phiD = -20; phiD <= 30; phiD += 5) {
        const P = project(yaw * DEG, pitch * DEG, roll * DEG, phiD * DEG);
        const e = error(P);
        if (e < best.e) best = { e, yaw, pitch, roll, phiD };
      }
// Refine around the best on a finer grid.
const coarse = best;
for (let yaw = coarse.yaw - 2; yaw <= coarse.yaw + 2; yaw += 0.25)
  for (let pitch = coarse.pitch - 2; pitch <= coarse.pitch + 2; pitch += 0.25)
    for (let roll = coarse.roll - 3; roll <= coarse.roll + 3; roll += 0.5)
      for (let phiD = coarse.phiD - 5; phiD <= coarse.phiD + 5; phiD += 1) {
        const e = error(project(yaw * DEG, pitch * DEG, roll * DEG, phiD * DEG));
        if (e < best.e) best = { e, yaw, pitch, roll, phiD };
      }

const report = (name, yaw, pitch, roll, phiD) => {
  const P = project(yaw * DEG, pitch * DEG, roll * DEG, phiD * DEG);
  const parts = ["tail", "far", "near"].map((k) => `${k} ${(wrap(angleFromEye(P, k) - refA[k]) / DEG).toFixed(1)}°`);
  const o = eyeOffset(P);
  const lens = ["tail", "far", "near"].map((k) => `${k} ${reach(P, k).toFixed(2)} (ref ${refR[k].toFixed(2)})`);
  console.log(`  distances from the eye, in spans: ${lens.join(", ")}`);
  console.log(
    `${name}: yaw ${yaw} pitch ${pitch} roll ${roll} dihedral ${phiD}° → errors ${parts.join(", ")}, eye offset Δ ${(o[0] - refO[0]).toFixed(3)}, ${(o[1] - refO[1]).toFixed(3)} span`,
  );
};
report("current", 140, 28, 22, 0);
report("fitted ", best.yaw, best.pitch, best.roll, best.phiD);
console.log(JSON.stringify(best));
