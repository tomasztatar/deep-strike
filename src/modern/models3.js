// Procedural models for the modern era. All face +Z (forward).
import * as THREE from 'three';
import { glowSprite, shipHull, makeMerchant } from '../models.js';

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.3, ...o });
const cache = {};
const geo = (k, fn) => cache[k] || (cache[k] = fn());

function add(parent, geom, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geom, mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
const box = (p, mat, w, h, d, x, y, z) => add(p, new THREE.BoxGeometry(w, h, d), mat, x, y, z);
const cyl = (p, mat, r0, r1, h, x, y, z, seg = 12) => add(p, new THREE.CylinderGeometry(r0, r1, h, seg), mat, x, y, z);

/** Smooth teardrop submarine hull of length L and radius R, built with a lathe and laid along +Z. */
function hullLathe(L, R, bowLen = 0.14, sternLen = 0.3) {
  const pts = [];
  const n = 26;
  for (let i = 0; i <= n; i++) {
    const t = i / n; // 0 = stern tip, 1 = bow tip
    let r;
    if (t < sternLen) r = R * Math.pow(Math.sin((t / sternLen) * Math.PI / 2), 1.6) * 0.96 + R * 0.04;
    else if (t > 1 - bowLen) r = R * Math.sqrt(Math.max(0, 1 - ((t - (1 - bowLen)) / bowLen) ** 2));
    else r = R;
    pts.push(new THREE.Vector2(Math.max(0.02, r), (t - 0.5) * L));
  }
  const g = new THREE.LatheGeometry(pts, 22);
  g.rotateX(Math.PI / 2); // lathe axis y → z
  return g;
}

/**
 * kind: 'ssn' | 'ssbn' | 'aip'. Player boats get a light grey tint so they read against the dark water.
 */
export function makeModernSub(kind, { player = false } = {}) {
  const S = { ssn: { L: 34, R: 2.6 }, ssbn: { L: 52, R: 3.4 }, aip: { L: 24, R: 2.0 } }[kind];
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const hullCol = player ? 0x3a434b : kind === 'ssbn' ? 0x1c1f22 : 0x24282c;
  const hullMat = std(hullCol, { roughness: 0.85, metalness: 0.1 });
  const dark = std(0x15181a, { roughness: 0.9 });
  const hull = add(g, geo(`mhull_${kind}`, () => hullLathe(S.L, S.R)), hullMat);
  hull.castShadow = false;
  // sail
  const sailZ = kind === 'aip' ? S.L * 0.2 : kind === 'ssbn' ? S.L * 0.24 : S.L * 0.18;
  const sailH = S.R * 1.35, sailL = S.L * (kind === 'aip' ? 0.2 : 0.16);
  const sail = box(g, hullMat, S.R * 0.55, sailH, sailL, 0, S.R + sailH / 2 - 0.3, sailZ);
  sail.geometry = geo(`msail_${kind}`, () => {
    const b = new THREE.BoxGeometry(S.R * 0.55, sailH, sailL, 1, 1, 4);
    const pos = b.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i), y = pos.getY(i);
      if (z > 0) pos.setZ(i, z * (y > 0 ? 0.55 : 1)); // raked leading edge
    }
    b.computeVertexNormals();
    return b;
  });
  if (kind !== 'aip') box(g, hullMat, S.R * 2.6, 0.16, sailL * 0.35, 0, S.R + sailH * 0.55, sailZ + sailL * 0.1); // sail planes
  else box(g, hullMat, S.R * 2.4, 0.14, 1.2, 0, 0.3, S.L * 0.36); // bow planes
  // missile deck (SSBN)
  if (kind === 'ssbn') {
    box(g, hullMat, S.R * 1.3, 1.6, S.L * 0.32, 0, S.R + 0.2, -S.L * 0.05);
    for (let i = 0; i < 8; i++) for (const sx of [-0.35, 0.35]) box(g, dark, 0.9, 0.08, 0.9, sx * S.R, S.R + 1.05, -S.L * 0.18 + i * 2.1);
  }
  // control surfaces: cruciform (ssn/ssbn) or X (aip)
  const finGeo = geo(`mfin_${kind}`, () => new THREE.BoxGeometry(0.14, S.R * 1.2, S.L * 0.08));
  for (let i = 0; i < 4; i++) {
    const f = add(g, finGeo, hullMat, 0, 0, -S.L * 0.4);
    const a = (kind === 'aip' ? Math.PI / 4 : 0) + (i * Math.PI) / 2;
    f.position.x = Math.sin(a) * S.R * 0.9;
    f.position.y = Math.cos(a) * S.R * 0.9;
    f.rotation.z = -a;
  }
  // propulsor: pump-jet shroud (ssn/ssbn) or 7-blade screw (aip)
  const prop = new THREE.Group();
  prop.position.z = -S.L * 0.5 + 0.2;
  if (kind === 'aip') {
    for (let i = 0; i < 7; i++) {
      const b = add(prop, geo('maipblade', () => new THREE.BoxGeometry(0.1, 1.3, 0.4).translate(0, 0.65, 0)), dark);
      b.rotation.set(0, 0.5, (i * Math.PI * 2) / 7, 'ZYX');
    }
  } else {
    const shroud = add(g, geo(`mshroud_${kind}`, () => new THREE.CylinderGeometry(S.R * 0.55, S.R * 0.45, 2.2, 16, 1, true)), dark, 0, 0, -S.L * 0.5 + 0.6);
    shroud.rotation.x = Math.PI / 2;
    shroud.material = std(0x15181a, { side: THREE.DoubleSide, roughness: 0.9 });
    for (let i = 0; i < 5; i++) {
      const b = add(prop, geo('mjetblade', () => new THREE.BoxGeometry(0.08, S.R * 0.45, 0.3).translate(0, S.R * 0.22, 0)), dark);
      b.rotation.z = (i * Math.PI * 2) / 5;
    }
  }
  g.add(prop);
  // masts (periscope / comms), scaled at runtime
  const mast = cyl(g, dark, 0.14, 0.14, 1, 0, 0, sailZ + sailL * 0.2, 6);
  mast.geometry = geo('mmast', () => new THREE.CylinderGeometry(0.14, 0.14, 1, 6).translate(0, 0.5, 0));
  mast.position.y = S.R + sailH - 0.3;
  mast.visible = false;
  // towed array (thin line streaming astern)
  const arrayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
  const array = new THREE.Line(arrayGeo, new THREE.LineBasicMaterial({ color: 0x8aa0aa, transparent: true, opacity: 0.7 }));
  array.position.set(S.R * 0.6, -0.4, -S.L * 0.45);
  array.visible = false;
  g.add(array);
  let lamp = null;
  if (player) {
    const spot = new THREE.SpotLight(0xd8f4ff, 900, 220, 0.42, 0.55, 1.4);
    spot.position.set(0, -0.5, S.L * 0.48);
    const tgt = new THREE.Object3D();
    tgt.position.set(0, -10, S.L * 0.48 + 50);
    g.add(tgt);
    spot.target = tgt;
    g.add(spot);
    lamp = glowSprite(0xdff8ff, 3, 0.8);
    lamp.position.set(0, -0.5, S.L * 0.5 + 0.3);
    g.add(lamp);
  }
  g.userData = { prop, hullMat, mast, mastBase: S.R + sailH - 0.3, array, L: S.L, R: S.R, sailZ, flashMats: [hullMat] };
  return g;
}

export function makeUUV(player) {
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const col = player ? 0xf2c230 : 0x2e3436;
  const mat = std(col, { roughness: 0.5, emissive: player ? 0x221800 : 0x000000 });
  add(g, geo('uuvbody', () => new THREE.CapsuleGeometry(0.42, 3.4, 4, 12).rotateX(Math.PI / 2)), mat);
  const fin = geo('uuvfin', () => new THREE.BoxGeometry(1.4, 0.06, 0.4));
  add(g, fin, mat, 0, 0, -1.8);
  add(g, fin, mat, 0, 0, -1.8).rotation.z = Math.PI / 2;
  const prop = new THREE.Group();
  prop.position.z = -2.3;
  for (let i = 0; i < 3; i++) add(prop, geo('uuvblade', () => new THREE.BoxGeometry(0.06, 0.5, 0.15).translate(0, 0.25, 0)), std(0x222222)).rotation.z = (i * Math.PI * 2) / 3;
  g.add(prop);
  const eye = glowSprite(player ? 0xfff2b0 : 0xff3a2a, player ? 1.6 : 1.2, 0.9);
  eye.position.z = 2.1;
  g.add(eye);
  if (player) {
    const spot = new THREE.SpotLight(0xfff4d8, 400, 120, 0.5, 0.5, 1.4);
    spot.position.set(0, 0, 2.2);
    const t = new THREE.Object3D();
    t.position.set(0, -3, 30);
    g.add(t);
    spot.target = t;
    g.add(spot);
  }
  g.userData = { prop, eye, flashMats: [mat] };
  return g;
}

export function makeFrigate() {
  const L = 120 * 0.5, B = 15 * 0.5;
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const grey = std(0x8b939a, { roughness: 0.75 });
  const dark = std(0x3a4046, { roughness: 0.8 });
  const lower = std(0x5c3330, { roughness: 0.9 });
  g.add(new THREE.Mesh(shipHull(L, B, -4, 0, 0.3), lower));
  g.add(new THREE.Mesh(shipHull(L, B, 0, 5, 0.3), grey));
  box(g, grey, B * 0.82, 6, L * 0.32, 0, 8, L * 0.05); // main superstructure
  const mast = box(g, grey, 3.2, 8, 3.2, 0, 15, L * 0.1);
  mast.geometry = new THREE.CylinderGeometry(0.9, 2.2, 8, 4);
  mast.rotation.y = Math.PI / 4;
  const radar = box(g, dark, 3, 0.4, 0.4, 0, 19.5, L * 0.1);
  box(g, grey, B * 0.7, 4, L * 0.12, 0, 7, -L * 0.14); // hangar
  box(g, dark, B * 0.9, 0.2, L * 0.16, 0, 5.1, -L * 0.36); // flight deck
  cyl(g, grey, 1.3, 1.8, 2, 0, 6, L * 0.3, 8); // gun
  const barrel = cyl(g, dark, 0.15, 0.15, 5, 0, 6.4, L * 0.3 + 2.8, 6);
  barrel.rotation.x = Math.PI / 2;
  const flash = glowSprite(0xff3a2a, 2);
  flash.position.set(0, 21, L * 0.1);
  g.add(flash);
  g.userData = { radar, flashMats: [grey, lower], L, B, draft: 4, top: 21, funnelTop: new THREE.Vector3(0, 13, -L * 0.02), helideck: new THREE.Vector3(0, 6, -L * 0.36) };
  return g;
}

export function makeResearchVessel() {
  const L = 56, B = 12;
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const white = std(0xe2e2dc, { roughness: 0.8 });
  const red = std(0xa8302a, { roughness: 0.85 });
  const dark = std(0x2b2f33);
  g.add(new THREE.Mesh(shipHull(L, B, -4.5, 0, 0.25), dark));
  g.add(new THREE.Mesh(shipHull(L, B, 0, 4, 0.25), red));
  box(g, white, B * 0.85, 7, L * 0.34, 0, 7.5, L * 0.18);
  box(g, white, B * 0.6, 3, L * 0.18, 0, 12.5, L * 0.22);
  cyl(g, dark, 0.2, 0.25, 10, 0, 18, L * 0.22, 6);
  const dome = add(g, new THREE.SphereGeometry(1.6, 12, 8), white, 0, 24, L * 0.22);
  dome.scale.y = 0.8;
  // stern A-frame (launches/recovers UUVs)
  const aframe = new THREE.Group();
  aframe.position.set(0, 4, -L * 0.46);
  for (const sx of [-1, 1]) box(aframe, std(0xe0a020), 0.6, 11, 0.6, sx * B * 0.38, 5.5, 0);
  box(aframe, std(0xe0a020), B * 0.8, 0.8, 0.8, 0, 11, 0);
  g.add(aframe);
  const deckUUV = makeUUV(false);
  deckUUV.position.set(0, 4.8, -L * 0.3);
  g.add(deckUUV);
  g.userData = { aframe, deckUUV, flashMats: [red, white], L, B, draft: 4.5, top: 25, funnelTop: new THREE.Vector3(0, 12, L * 0.05) };
  return g;
}

export function makeTrawler() {
  const L = 24, B = 7;
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const blue = std([0x2b4a7a, 0x7a2b2b, 0x2f6a4a][Math.floor(Math.random() * 3)], { roughness: 0.9 });
  const white = std(0xd8d4c8, { roughness: 0.9 });
  g.add(new THREE.Mesh(shipHull(L, B, -2.6, 0, 0.3), std(0x3a2a22)));
  g.add(new THREE.Mesh(shipHull(L, B, 0, 2.6, 0.3), blue));
  box(g, white, B * 0.7, 3.6, 6, 0, 4.4, L * 0.15);
  box(g, std(0x444444), B * 0.9, 0.4, 0.4, 0, 8, -L * 0.35);
  for (const sx of [-1, 1]) box(g, std(0x444444), 0.3, 6, 0.3, sx * B * 0.42, 5, -L * 0.35);
  cyl(g, std(0x333333), 0.12, 0.15, 9, 0, 7, L * 0.3, 5);
  g.userData = { flashMats: [blue], L, B, draft: 2.6, top: 10, funnelTop: new THREE.Vector3(0, 6.5, L * 0.05) };
  return g;
}

export function makeCutter() {
  const L = 44, B = 8;
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const white = std(0xeceae4, { roughness: 0.8 });
  const red = std(0xc8322a, { roughness: 0.8 });
  g.add(new THREE.Mesh(shipHull(L, B, -3, 0, 0.3), std(0x2a2e32)));
  g.add(new THREE.Mesh(shipHull(L, B, 0, 3.5, 0.3), white));
  const stripe = box(g, red, B * 1.01, 1.2, 2.5, 0, 2.4, L * 0.22);
  stripe.rotation.y = 0;
  box(g, white, B * 0.75, 4.5, L * 0.3, 0, 5.7, L * 0.08);
  cyl(g, std(0x333333), 0.15, 0.2, 9, 0, 11.5, L * 0.12, 6);
  const blue = glowSprite(0x3a7aff, 3);
  blue.position.set(0, 16, L * 0.12);
  g.add(blue);
  g.userData = { flashMats: [white], L, B, draft: 3, top: 16, light: blue, funnelTop: new THREE.Vector3(0, 8, -L * 0.05) };
  return g;
}

/** Shadow-fleet tanker with a deployable anchor & chain. */
export function makeShadowTanker() {
  const g = makeMerchant('tanker');
  const chainMat = new THREE.LineBasicMaterial({ color: 0x3a3a3a });
  const chain = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), chainMat);
  chain.frustumCulled = false;
  chain.visible = false;
  const anchor = new THREE.Group();
  const am = std(0x2a2a2a, { metalness: 0.7 });
  add(anchor, new THREE.BoxGeometry(0.6, 4, 0.6), am, 0, 2, 0);
  const fluke = add(anchor, new THREE.TorusGeometry(1.6, 0.3, 6, 10, Math.PI), am, 0, 0.4, 0);
  fluke.rotation.z = Math.PI;
  anchor.visible = false;
  g.userData.chain = chain;
  g.userData.anchor = anchor;
  return g;
}

export function makeHelicopter() {
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const body = std(0x5f6a70, { roughness: 0.7 });
  const dark = std(0x222628);
  add(g, new THREE.CapsuleGeometry(1.6, 5, 6, 12).rotateX(Math.PI / 2), body);
  const boom = cyl(g, body, 0.3, 0.6, 8, 0, 0.5, -6.5, 8);
  boom.rotation.x = Math.PI / 2;
  box(g, body, 0.2, 2.4, 1.2, 0, 1.6, -10.3);
  const rotor = new THREE.Group();
  rotor.position.set(0, 2.2, 0);
  for (let i = 0; i < 2; i++) box(rotor, dark, 0.5, 0.08, 15, 0, 0, 0).rotation.y = (i * Math.PI) / 2;
  g.add(rotor);
  const tail = new THREE.Group();
  tail.position.set(0.3, 1.6, -10.3);
  box(tail, dark, 0.06, 3, 0.3, 0, 0, 0);
  g.add(tail);
  // dipping sonar cable + transducer
  const cable = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, -1, 0)]), new THREE.LineBasicMaterial({ color: 0xffd040 }));
  cable.frustumCulled = false;
  cable.visible = false;
  const dome = add(g, new THREE.CylinderGeometry(0.5, 0.5, 1.6, 8), std(0xd0d0d0), 0, -2, 0);
  dome.visible = false;
  const nav = glowSprite(0xff3020, 2);
  nav.position.set(0, -1.6, 0);
  g.add(nav);
  g.add(cable);
  g.userData = { rotor, tail, cable, dome, nav, flashMats: [body] };
  return g;
}

export function makeJetMPA() {
  const g = new THREE.Group();
  g.rotation.order = 'YXZ';
  const body = std(0x8a949c, { roughness: 0.6 });
  const fus = cyl(g, body, 1.8, 1.8, 34, 0, 0, 0, 12);
  fus.rotation.x = Math.PI / 2;
  add(g, new THREE.SphereGeometry(1.8, 10, 8), body, 0, 0, 17).scale.z = 1.6;
  const wing = geo('mpawing', () => {
    const s = new THREE.Shape();
    s.moveTo(0, 4); s.lineTo(17, -4); s.lineTo(17, -6.5); s.lineTo(0, -2); s.lineTo(-17, -6.5); s.lineTo(-17, -4); s.lineTo(0, 4);
    const w = new THREE.ExtrudeGeometry(s, { depth: 0.4, bevelEnabled: false });
    w.rotateX(Math.PI / 2);
    return w;
  });
  add(g, wing, body, 0, -0.6, 2);
  for (const sx of [-6.5, 6.5]) {
    const e = cyl(g, std(0x555a5e), 0.9, 0.9, 4.5, sx, -1.6, 2, 10);
    e.rotation.x = Math.PI / 2;
  }
  box(g, body, 11, 0.3, 3, 0, 0.6, -15);
  box(g, body, 0.3, 5, 4, 0, 3, -15);
  const nav = glowSprite(0xff3020, 2.5);
  nav.position.set(0, 5.6, -16);
  g.add(nav);
  g.userData = { flashMats: [body], props: [] };
  return g;
}

export function makeSonobuoy() {
  const g = new THREE.Group();
  add(g, geo('buoy', () => new THREE.CylinderGeometry(0.4, 0.4, 1.2, 8)), std(0xf0c020, { emissive: 0x302000 }), 0, 0, 0);
  add(g, geo('buoyant', () => new THREE.CylinderGeometry(0.03, 0.03, 1.6, 4)), std(0x222222), 0, 1.4, 0);
  const light = glowSprite(0xff3020, 3);
  light.position.y = 2.3;
  g.add(light);
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -40, 0)]), new THREE.LineBasicMaterial({ color: 0x777777, transparent: true, opacity: 0.6 }));
  line.frustumCulled = false;
  g.add(line);
  add(g, geo('buoyhyd', () => new THREE.SphereGeometry(0.35, 8, 6)), std(0x333333), 0, -40, 0);
  g.userData = { light };
  return g;
}

export function makeMissile() {
  const g = new THREE.Group();
  const white = std(0xeeeeee, { roughness: 0.5 });
  cyl(g, white, 1.1, 1.1, 13, 0, 0, 0, 12);
  add(g, new THREE.ConeGeometry(1.1, 3, 12), white, 0, 8, 0);
  const fire = glowSprite(0xffc070, 14);
  fire.position.y = -8;
  g.add(fire);
  g.userData = { fire };
  return g;
}

export function makeTurbine() {
  const g = new THREE.Group();
  const white = std(0xe8eaec, { roughness: 0.6 });
  const yellow = std(0xe2b52a, { roughness: 0.7 });
  const pile = cyl(g, std(0x4a4a42, { roughness: 1 }), 3, 3, 1, 0, 0, 0, 14);
  pile.geometry = geo('pile', () => new THREE.CylinderGeometry(3, 3, 1, 14).translate(0, 0.5, 0));
  cyl(g, yellow, 3.2, 3.2, 14, 0, 7, 0, 14);
  cyl(g, white, 1.6, 2.6, 80, 0, 54, 0, 12);
  box(g, white, 3.4, 3.6, 10, 0, 95, -1);
  const rotor = new THREE.Group();
  rotor.position.set(0, 95, 4.5);
  add(rotor, new THREE.SphereGeometry(1.6, 10, 8), white);
  for (let i = 0; i < 3; i++) {
    const b = add(rotor, geo('blade', () => new THREE.BoxGeometry(2, 50, 0.4).translate(0, 26, 0)), white);
    b.rotation.z = (i * Math.PI * 2) / 3;
  }
  g.add(rotor);
  const warn = glowSprite(0xff2a1a, 4);
  warn.position.set(0, 98, -1);
  g.add(warn);
  g.userData = { rotor, pile, warn };
  return g;
}

export function makeCharge() {
  const g = new THREE.Group();
  add(g, new THREE.CylinderGeometry(0.8, 0.9, 1.1, 10), std(0x3a3d30, { metalness: 0.5 }));
  const lamp = glowSprite(0xff2a1a, 3);
  lamp.position.y = 0.9;
  g.add(lamp);
  g.userData = { lamp };
  return g;
}
