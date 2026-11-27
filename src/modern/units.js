// Modern-era units: AI submarines (SSBN / SSN / AIP), ASW frigate + helicopter, patrol aircraft + sonobuoys,
// civilian & grey-zone ships, coast guard, UUVs (enemy & own), seabed charges, wire-guided torpedoes,
// ballistic missiles (visual), seabed infrastructure and an offshore wind farm.
import * as THREE from 'three';
import { G } from '../state.js';
import { MS, KN } from './mstate.js';
import { heightAt, getProfile, iceDraft, ICE } from '../world.js';
import * as M3 from './models3.js';
import { makeMerchant, makeTorpedo } from '../models.js';
import { rand, clamp, angleWrap, volAt, Decoy, Wreck } from '../entities.js';

const TAU = Math.PI * 2;
export const yawTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
export const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const turnToward = (cur, t, step) => cur + clamp(angleWrap(t - cur), -step, step);
const _v = new THREE.Vector3(), _w = new THREE.Vector3();

/** Range multiplier when listener and source are on opposite sides of the thermocline/halocline. */
export function layerFactor(y1, y2) {
  if (!MS.layer) return 1;
  return (-y1 > MS.layer) !== (-y2 > MS.layer) ? MS.layerF : 1;
}
/** A listener's own flow noise deafens it at speed. */
export const selfF = (kn) => clamp(1.15 - kn / 26, 0.15, 1.1);

// ======================================================================
// Base unit
// ======================================================================
export class Unit {
  constructor(mesh, o) {
    this.mesh = mesh;
    if (mesh) G.scene.add(mesh);
    this.pos = mesh ? mesh.position : new THREE.Vector3();
    this.yaw = o.yaw || 0; this.speed = o.speed || 0;
    this.tYaw = this.yaw; this.tSpeed = this.speed; this.tDepth = o.depth ?? 0;
    this.forward = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.vel = new THREE.Vector3();
    Object.assign(this, {
      alive: true, isEnemy: true, hp: o.hp ?? 100, maxHp: o.hp ?? 100, type: o.type, cat: o.cat,
      label: o.label, catLabel: o.catLabel, civilian: !!o.civilian, friendly: !!o.friendly, weaponsFree: !!o.weaponsFree,
      noiseBase: o.noiseBase ?? 1000, noiseK: o.noiseK ?? 10, sens: o.sens ?? 0, baffles: o.baffles ?? true,
      L: o.L ?? 20, B: o.B ?? 5, H: o.H ?? 5, turnRate: o.turnRate ?? 0.1, accel: o.accel ?? 0.4, flankKn: o.flankKn ?? 20,
      transient: 0, phase: rand(0, TAU), flash: 0,
      det: 0, held: false, sierra: 0, est: new THREE.Vector3(), errK: rand(-1, 1), estT: 0, visual: false,
      aware: 0, track: null, hearT: -99, counterDetected: false,
    });
    this.score = o.score || 0;
  }
  get kn() { return Math.abs(this.speed) * KN; }
  get depth() { return -this.pos.y; }
  get noise() { return this.noiseBase + this.noiseK * this.kn * this.kn + this.transient; }

  steer(dt) {
    this.yaw = turnToward(this.yaw, this.tYaw, this.turnRate * dt * (0.3 + 0.7 * Math.min(1, this.kn / 8)));
    const ts = clamp(this.tSpeed, -2, this.flankKn / KN);
    this.speed += clamp(ts - this.speed, -this.accel * 1.5 * dt, this.accel * dt);
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.pos.x += this.forward.x * this.speed * dt;
    this.pos.z += this.forward.z * this.speed * dt;
    this.vel.copy(this.forward).multiplyScalar(this.speed);
    this.transient = Math.max(0, this.transient - dt * 700);
  }

  /** Ellipsoidal hit volume around the hull. */
  hitTest(p, r) {
    const dx = p.x - this.pos.x, dz = p.z - this.pos.z, dy = p.y - (this.pos.y + (this.cat === 'surface' ? -this.H / 2 : 0));
    const along = dx * this.forward.x + dz * this.forward.z, lat = dx * this.forward.z - dz * this.forward.x;
    const a = this.L / 2 + r, b = this.B / 2 + r, h = this.H / 2 + r;
    return (along / a) ** 2 + (lat / b) ** 2 + (dy / h) ** 2 < 1;
  }

  hit(dmg, src) {
    if (!this.alive) return;
    this.hp -= dmg;
    this.flash = 0.4;
    if (src === 'player') { this.aware = Math.max(this.aware, 1.1); this.setTrack(G.player.pos, 300); }
    if (this.hp <= 0) this.die(src);
  }

  die(src) {
    this.alive = false;
    G.fx.explosion(this.pos, this.cat === 'uuv' ? 0.6 : 1.6);
    if (this.depth < 8) G.fx.surfaceExplosion(_v.set(this.pos.x, 0, this.pos.z), 1.3);
    G.audio.explosion(volAt(this.pos, 6000), true);
    if (this.cat === 'sub') { G.wrecks.push(new Wreck(this.mesh, true)); this.mesh = null; setTimeout(() => G.audio.groan(volAt(G.player.pos, 1)), 1500); }
    MS.onKilled(this, src);
  }

  flashFx(dt) {
    if (this.flash > 0 && this.mesh) {
      this.flash -= dt;
      for (const m of this.mesh.userData.flashMats || []) m.emissive && m.emissive.setRGB(Math.max(0, this.flash) * 4, Math.max(0, this.flash), 0);
    }
  }

  setTrack(p, err) {
    if (!this.track) this.track = { pos: new THREE.Vector3(), depth: 0, t: 0 };
    this.track.pos.set(p.x + rand(-err, err), p.y, p.z + rand(-err, err));
    this.track.depth = Math.max(5, -p.y + rand(-err, err) * 0.2);
    this.track.t = MS.clock;
  }

  /** Passive listening for the player. Builds this unit's awareness meter. */
  listen(dt, from = this.pos, sens = this.sens, baffles = this.baffles, selfKn = this.kn) {
    const S = G.player;
    if (!S.alive || sens <= 0) return;
    const d = from.distanceTo(S.pos);
    let R = S.noise * sens * MS.ambient * selfF(selfKn) * layerFactor(from.y, S.pos.y);
    if (baffles && Math.abs(angleWrap(yawTo(from, S.pos) - this.yaw)) > 2.62) R *= 0.15;
    if (d < R) {
      const q = 1 - d / R;
      this.aware = Math.min(1.25, this.aware + dt * 0.42 * Math.pow(q, 0.6));
      this.hearT = MS.clock;
      if (this.aware >= 0.35 && (!this.track || MS.clock - this.track.t > 2)) this.setTrack(S.pos, d * (this.aware >= 1 ? 0.06 : 0.25));
    } else if (MS.clock - this.hearT > 4) {
      this.aware = Math.max(0, this.aware - dt * 0.022);
    }
    if (this.aware >= 1 && !this.counterDetected) {
      this.counterDetected = true;
      MS.alert('counter', this);
    } else if (this.aware < 0.6) this.counterDetected = false;
  }

  /** Active ping: instantly localises a target within range. Also gives away the pinger. */
  activePing(range, from = this.pos, err = 40) {
    const S = G.player;
    if (!S.alive) return false;
    const d = from.distanceTo(S.pos);
    G.audio.enemyPing(clamp(1 - d / 12000, 0.05, 1) ** 1.5);
    MS.alert('ping', this);
    if (this.det < 0.75) this.det = Math.max(this.det, 0.75);
    if (d < range * layerFactor(from.y, S.pos.y) && heightAt(S.pos.x, S.pos.z) < S.pos.y - 3) {
      this.aware = Math.max(this.aware, 1.05);
      this.setTrack(S.pos, err);
      return true;
    }
    return false;
  }
}

// ======================================================================
// AI submarine
// ======================================================================
const SUBSPEC = {
  ssbn: { label: 'SSBN · BOREAL CLASS', noiseBase: 1250, noiseK: 24, sens: 0.95, flankKn: 24, hp: 110, turnRate: 0.06, score: 3000 },
  ssn: { label: 'SSN · SHCHUKA CLASS', noiseBase: 900, noiseK: 21, sens: 1.2, flankKn: 32, hp: 100, turnRate: 0.11, score: 1500 },
  aip: { label: 'SSK · KESTREL CLASS (AIP)', noiseBase: 520, noiseK: 25, sens: 1.05, flankKn: 20, hp: 90, turnRate: 0.14, score: 1500 },
};
export class AISub extends Unit {
  constructor(kind, pos, yaw, role, opts = {}) {
    const mesh = M3.makeModernSub(kind);
    const ud = mesh.userData;
    super(mesh, { ...SUBSPEC[kind], yaw, type: kind, cat: 'sub', catLabel: 'SUBMERGED CONTACT', L: ud.L, B: ud.R * 2, H: ud.R * 2.2, depth: -pos.y, accel: 0.35, weaponsFree: !!opts.weaponsFree });
    this.kind = kind;
    this.role = role;
    this.pos.copy(pos);
    this.route = opts.route || [pos.clone()];
    this.routeI = 0;
    this.patrolKn = opts.patrolKn ?? 6;
    this.patrolDepth = opts.depth ?? -pos.y;
    this.tDepth = this.patrolDepth;
    this.state = 'patrol';
    this.ivanT = rand(70, 150);
    this.stateT = 0;
    this.fireCd = rand(8, 15);
    this.torps = kind === 'ssbn' ? 4 : 8;
    this.nm = kind === 'ssbn' ? 3 : 4;
    this.sprintT = rand(30, 90);
    this.vz = 0;
    this.guard = opts.guard || null;
    this.orbit = opts.orbit || 700;
    this.speed = this.patrolKn / KN;
    this.snortT = kind === 'aip' ? rand(150, 220) : Infinity;
    this.snorting = 0;
  }

  update(dt) {
    const S = G.player;
    // During a Crazy Ivan the boat slows and points its bow sonar back down its own track: much sharper ears
    this.listen(dt, this.pos, this.sens * (this.state === 'ivan' ? 1.7 : 1));
    this.stateT += dt;
    const threat = this.torpThreat();
    // ---- state transitions ----
    if (this.state === 'launch') {
      // handled below
    } else if (threat && this.state !== 'evadeTorp') {
      this.state = 'evadeTorp'; this.stateT = 0;
      this.evadeYaw = yawTo(threat.pos, this.pos) + (Math.random() < 0.5 ? 0.9 : -0.9);
      if (this.nm > 0) { this.nm--; G.decoys.push(new Decoy('enemy', this.pos.clone().addScaledVector(this.forward, -this.L * 0.6), this.forward.clone().multiplyScalar(-1))); G.decoys[G.decoys.length - 1].life = 40; }
      this.tDepth = clamp(this.depth + (this.depth > 150 ? -120 : 140), 30, this.maxDepth());
    } else if (this.aware >= 1 && (this.state === 'patrol' || this.state === 'ivan' || this.state === 'investigate')) {
      if (this.role === 'ssbn') { this.state = 'evade'; this.stateT = 0; MS.alert('bolt', this); }
      else { this.state = 'attack'; this.stateT = 0; }
    } else if (this.aware >= 0.35 && (this.state === 'patrol' || this.state === 'ivan') && this.role !== 'ssbn' && this.track) {
      this.state = 'investigate'; this.stateT = 0;
    }

    // ---- behaviours ----
    let kn = this.patrolKn;
    switch (this.state) {
      case 'patrol': case 'ivan': {
        const wp = this.waypoint();
        this.tYaw = yawTo(this.pos, wp);
        this.tDepth = this.patrolDepth;
        if (this.role !== 'ssbn' && this.role !== 'guard') {
          // sprint & drift: fast transits, slow listening periods
          this.sprintT -= dt;
          if (this.sprintT < 0) { this.sprinting = !this.sprinting; this.sprintT = this.sprinting ? rand(40, 70) : rand(60, 110); }
          if (this.sprinting) kn = 16;
        }
        if (hdist(this.pos, wp) < 250) this.routeI = (this.routeI + 1) % this.route.length;
        this.ivanT -= dt;
        if (this.state === 'patrol' && this.ivanT <= 0) {
          this.state = 'ivan'; this.stateT = 0; this.ivanYaw = this.yaw + Math.PI * (Math.random() < 0.5 ? 1 : -1);
          if (this.det > 0.35) MS.alert('ivan', this);
        }
        if (this.state === 'ivan') {
          this.tYaw = this.ivanYaw;
          kn = 5;
          if (this.stateT > 45) { this.state = 'patrol'; this.ivanT = rand(110, 200); }
        }
        break;
      }
      case 'investigate': {
        const t = this.track;
        this.tYaw = yawTo(this.pos, t.pos);
        this.tDepth = clamp(t.depth, 30, this.maxDepth());
        kn = hdist(this.pos, t.pos) > 2500 ? 14 : 6;
        if (this.aware < 0.2 || this.stateT > 200) { this.state = 'patrol'; }
        break;
      }
      case 'attack': {
        const t = this.track;
        const d = hdist(this.pos, t.pos);
        this.tYaw = yawTo(this.pos, t.pos) + (d < 2500 ? 0.8 : 0);
        this.tDepth = clamp(t.depth + 10, 30, this.maxDepth());
        kn = d > 5000 ? 14 : 7;
        this.fireCd -= dt;
        if (this.fireCd <= 0 && this.torps > 0 && this.aware >= 0.9 && d < 7500 && MS.clock - t.t < 12 && (this.weaponsFreeAI !== false)) {
          this.fire(t);
          this.fireCd = rand(35, 55);
        }
        if (this.aware < 0.3 && this.stateT > 30) { this.state = 'investigate'; this.stateT = 0; }
        break;
      }
      case 'evade': {
        const away = this.track ? yawTo(this.track.pos, this.pos) : this.yaw;
        this.tYaw = away + Math.sin(this.stateT * 0.05) * 0.6;
        this.tDepth = this.maxDepth() * 0.8;
        kn = this.stateT < 90 ? 18 : 6;
        if (this.stateT > 240 && this.aware < 0.5) { this.state = 'patrol'; this.ivanT = rand(40, 80); }
        break;
      }
      case 'evadeTorp': {
        this.tYaw = this.evadeYaw;
        kn = this.flankKn;
        if (this.stateT > 50 && !this.torpThreat()) { this.state = this.role === 'ssbn' ? 'evade' : 'attack'; this.stateT = 0; if (!this.track) this.setTrack(S.pos, 400); }
        break;
      }
      case 'launch': {
        const p = MS.launchPos;
        const d = hdist(this.pos, p);
        this.tYaw = yawTo(this.pos, p);
        kn = d > 1500 ? 14 : d > 120 ? 5 : 1;
        this.tDepth = d < 600 ? 32 : 120;
        break;
      }
      default: break;
    }
    // Conventional boats must snorkel now and then to recharge: a loud, shallow window of vulnerability
    if (this.kind === 'aip') {
      this.snortT -= dt;
      if (this.snortT <= 0 && this.state === 'patrol' && !this.snorting) { this.snorting = 75; if (this.det > 0.1 || this.sierra) MS.alert('snort', this); }
      if (this.snorting > 0) {
        this.snorting -= dt;
        this.tDepth = 16;
        this.transient = Math.max(this.transient, 3800);
        if (this.depth < 20 && Math.random() < dt * 6) G.fx.foam.emit(this.pos.x, 0.3, this.pos.z, 0, 0, 0, 3, 2);
        if (this.snorting <= 0 || this.state !== 'patrol') { this.snorting = 0; this.snortT = rand(230, 300); }
      }
    }
    if (this.guard && this.state === 'patrol') {
      const g = this.guard;
      const a = MS.clock * 0.01 + this.phase;
      _v.set(g.pos.x + Math.cos(a) * this.orbit, 0, g.pos.z + Math.sin(a) * this.orbit);
      this.tYaw = yawTo(this.pos, _v);
      kn = this.patrolKn;
      if (this.snorting > 0) this.tDepth = 16;
      else this.tDepth = this.patrolDepth;
    }
    this.tSpeed = kn / KN;
    this.avoid();
    this.steer(dt);
    // depth
    const td = clamp(this.tDepth, this.minDepth(), this.maxDepth());
    this.vz += clamp(clamp((td - this.depth) * 0.2, -3, 3) - this.vz, -1.5 * dt, 1.5 * dt);
    this.pos.y = -clamp(this.depth + this.vz * dt, this.minDepth(), this.maxDepth());
    const ud = this.mesh.userData;
    this.mesh.rotation.set(clamp(this.vz * 0.06, -0.25, 0.25), this.yaw, -clamp(angleWrap(this.tYaw - this.yaw), -0.4, 0.4) * 0.15);
    ud.prop.rotation.z += this.speed * dt * 1.5;
    if (this.kn > 14 && Math.random() < dt * this.kn * 0.3) G.fx.bubbles.emit(this.pos.x - this.forward.x * this.L / 2, this.pos.y, this.pos.z - this.forward.z * this.L / 2, 0, 0.5, 0, 2, 0.6);
    this.flashFx(dt);
    this.keepIn();
  }

  minDepth() {
    let m = 25;
    if (getProfile() === 'arctic') m = Math.max(m, iceDraft(this.pos.x, this.pos.z) + 12);
    if (this.state === 'launch') m = 28;
    return m;
  }
  maxDepth() { return Math.min(this.kind === 'aip' ? 240 : 420, -heightAt(this.pos.x, this.pos.z) - 10); }

  avoid() {
    // terrain & ice ahead
    const ax = this.pos.x + this.forward.x * 300, az = this.pos.z + this.forward.z * 300;
    if (-heightAt(ax, az) < this.depth + 15) this.tDepth = Math.min(this.tDepth, -heightAt(ax, az) - 15);
    if (-heightAt(ax, az) < 35) this.tYaw = this.yaw + 0.7;
    if (MS.obstacles) for (const o of MS.obstacles) if (Math.hypot(ax - o.x, az - o.z) < 120) { this.tYaw = this.yaw + 0.6; break; }
  }

  keepIn() {
    const dx = this.pos.x - MS.center.x, dz = this.pos.z - MS.center.z;
    const r = Math.hypot(dx, dz);
    if (r > MS.radius - 200 && this.state !== 'launch') this.tYaw = Math.atan2(-dx, -dz);
  }

  waypoint() { return this.route[this.routeI % this.route.length]; }

  torpThreat() {
    for (const t of G.torpedoes) if (t.alive && t.owner === 'player' && t.pos.distanceTo(this.pos) < 2200 && (t.target === this || t.pos.distanceTo(this.pos) < 900)) return t;
    return null;
  }

  fire(t) {
    this.torps--;
    const p = this.pos.clone().addScaledVector(this.forward, this.L * 0.5);
    const lead = _v.copy(t.pos).addScaledVector(G.player.vel, 60);
    const tp = new MTorpedo('enemy', p, yawTo(p, lead), { heavy: true, aim: lead.clone(), aimDepth: t.depth, shooter: this, enable: Math.max(600, hdist(p, lead) - 1400) });
    G.torpedoes.push(tp);
    this.transient = 7000;
    G.audio.launch(volAt(this.pos, 8000));
    MS.onHostileAct(this);
  }
}

// ======================================================================
// Surface vessels
// ======================================================================
export class SurfaceShip extends Unit {
  constructor(mesh, o) {
    const ud = mesh.userData;
    super(mesh, { cat: 'surface', catLabel: 'SURFACE CONTACT', L: ud.L, B: ud.B, H: ud.draft * 2, turnRate: 0.05, accel: 0.3, ...o });
    this.route = o.route || null; this.routeI = 0; this.loop = o.loop ?? true;
    this.detained = false;
    this.wakeAcc = 0; this.smokeAcc = 0;
    this.visRange = o.visRange ?? 1;
  }
  baseUpdate(dt) {
    if (this.detained) this.tSpeed = 0;
    else if (this.route) {
      const wp = this.route[this.routeI];
      this.tYaw = yawTo(this.pos, wp);
      if (hdist(this.pos, wp) < 150) {
        this.routeI++;
        if (this.routeI >= this.route.length) { if (this.loop) this.routeI = 0; else { this.routeI = this.route.length - 1; this.done = true; } }
      }
    }
    // avoid shoals
    const ax = this.pos.x + this.forward.x * 250, az = this.pos.z + this.forward.z * 250;
    if (heightAt(ax, az) > -12) this.tYaw = this.yaw + 0.6;
    this.steer(dt);
    this.pos.y = Math.sin(G.time * 0.7 + this.phase) * 0.2;
    this.mesh.rotation.set(Math.sin(G.time * 0.5 + this.phase) * 0.01, this.yaw, Math.sin(G.time * 0.6 + this.phase) * 0.02);
    this.flashFx(dt);
    this.wakeAcc += (this.kn * 0.35 + 0.1) * dt;
    while (this.wakeAcc >= 1) {
      this.wakeAcc -= 1;
      const sx = this.pos.x - this.forward.x * this.L / 2, sz = this.pos.z - this.forward.z * this.L / 2;
      G.fx.foam.emit(sx + rand(-2, 2), 0.3, sz + rand(-2, 2), rand(-1, 1), 0, rand(-1, 1), rand(5, 9), rand(3, 6));
      if (this.kn > 4) G.fx.bubbles.emit(sx, -this.H / 2, sz, 0, 1, 0, 1.5, 0.7);
    }
    const ft = this.mesh.userData.funnelTop;
    if (ft) {
      this.smokeAcc += dt * 0.8;
      while (this.smokeAcc >= 1) {
        this.smokeAcc -= 1;
        _v.copy(ft).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.yaw).add(this.pos);
        G.fx.smoke.emit(_v.x, _v.y, _v.z, rand(-0.5, 0.5), rand(1, 2), rand(-0.5, 0.5), rand(4, 7), rand(2, 4));
      }
    }
  }
  update(dt) { this.baseUpdate(dt); }
}

export class Civilian extends SurfaceShip {
  constructor(kind, pos, yaw, route) {
    const mesh = kind === 'trawler' ? M3.makeTrawler() : makeMerchant(kind);
    const labels = { trawler: 'FISHING TRAWLER', liner: 'RO-RO FERRY', cargo: 'CONTAINER SHIP', freighter: 'COASTER' };
    const noise = { trawler: 2600, liner: 6000, cargo: 5200, freighter: 4200 }[kind];
    super(mesh, { yaw, type: kind, label: labels[kind], civilian: true, noiseBase: noise, noiseK: 6, flankKn: kind === 'liner' ? 20 : kind === 'trawler' ? 9 : 14, route });
    this.pos.copy(pos);
    this.cruise = { trawler: 4, liner: 18, cargo: 13, freighter: 10 }[kind];
    this.speed = this.tSpeed = this.cruise / KN;
    this.wander = kind === 'trawler';
  }
  update(dt) {
    if (this.wander && !this.route) {
      if (Math.random() < dt * 0.02) this.tYaw = this.yaw + rand(-1, 1);
      const dx = this.pos.x - MS.center.x, dz = this.pos.z - MS.center.z;
      if (Math.hypot(dx, dz) > MS.radius - 400) this.tYaw = Math.atan2(-dx, -dz);
    }
    this.tSpeed = this.cruise / KN;
    this.baseUpdate(dt);
    if (this.done) { this.alive = false; }
  }
}

/** Shadow-fleet tanker: drags its anchor across seabed cables. */
export class ShadowTanker extends SurfaceShip {
  constructor(pos, yaw, route, dragZone) {
    super(M3.makeShadowTanker(), { yaw, type: 'tanker', label: 'TANKER "ELBA STAR" (SHADOW FLEET)', civilian: true, noiseBase: 4800, noiseK: 8, flankKn: 13, route, loop: false });
    this.pos.copy(pos);
    this.speed = this.tSpeed = 11 / KN;
    this.dragZone = dragZone; // {x,z,r}
    this.anchorDown = false;
    const ud = this.mesh.userData;
    G.scene.add(ud.chain);
    G.scene.add(ud.anchor);
    this.anchorPos = new THREE.Vector3();
    this.dasT = 0;
  }
  update(dt) {
    const inZone = this.dragZone && hdist(this.pos, this.dragZone) < this.dragZone.r && !this.detained && !this.hailed;
    if (inZone && !this.anchorDown) {
      this.anchorDown = true;
      this.anchorPos.copy(this.pos);
      this.anchorPos.y = heightAt(this.pos.x, this.pos.z) + 1;
      MS.flags.anchorDropped = true;
    }
    if ((!inZone || this.detained) && this.anchorDown) { this.anchorDown = false; MS.flags.anchorUp = true; }
    this.tSpeed = this.detained ? 0 : this.hailed ? 4 / KN : (this.anchorDown ? 7 : 12) / KN;
    this.baseUpdate(dt);
    const ud = this.mesh.userData;
    ud.chain.visible = ud.anchor.visible = this.anchorDown;
    if (this.anchorDown) {
      const hawse = _v.set(0, 3, this.L * 0.45).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.yaw).add(this.pos);
      // the anchor drags ~3 chain-depths astern of the hawse
      const ax = hawse.x - this.forward.x * 180, az = hawse.z - this.forward.z * 180;
      this.anchorPos.x += (ax - this.anchorPos.x) * Math.min(1, dt * 0.5);
      this.anchorPos.z += (az - this.anchorPos.z) * Math.min(1, dt * 0.5);
      this.anchorPos.y = heightAt(this.anchorPos.x, this.anchorPos.z) + 0.8;
      const pts = ud.chain.geometry.attributes.position;
      pts.setXYZ(0, hawse.x, hawse.y, hawse.z);
      pts.setXYZ(1, this.anchorPos.x, this.anchorPos.y, this.anchorPos.z);
      pts.needsUpdate = true;
      ud.anchor.position.copy(this.anchorPos);
      ud.anchor.rotation.y = this.yaw;
      this.transient = Math.max(this.transient, 2500); // scraping is loud
      if (Math.random() < dt * 12) {
        G.fx.smoke.emit(this.anchorPos.x + rand(-3, 3), this.anchorPos.y + 1, this.anchorPos.z + rand(-3, 3), rand(-1, 1), rand(0.3, 1), rand(-1, 1), rand(4, 8), rand(3, 6));
        if (Math.random() < 0.3) G.fx.sparks.emit(this.anchorPos.x, this.anchorPos.y, this.anchorPos.z, rand(-2, 2), rand(0, 3), rand(-2, 2), 0.3, 2);
      }
      damageInfraAt(this.anchorPos, 22, 9 * dt, 'anchor', this);
    }
  }
}

/** Grey-zone "research vessel": launches seabed UUVs from its stern A-frame. */
export class Mothership extends SurfaceShip {
  constructor(pos, yaw, loiter, opts = {}) {
    super(M3.makeResearchVessel(), { yaw, type: 'research', label: opts.label || 'R/V "OKEANOGRAF-7"', civilian: true, noiseBase: 3600, noiseK: 7, flankKn: 14 });
    this.pos.copy(pos);
    this.loiter = loiter;
    this.speed = 3 / KN;
    this.launchT = 0;
    this.launching = false;
    this.uuvsLeft = opts.uuvs ?? 6;
    this.deployed = [];
  }
  requestLaunch(target) {
    if (this.detained || this.hailed || this.launching || this.uuvsLeft <= 0) return false;
    this.launching = true;
    this.launchT = 0;
    this.pendingTarget = target;
    return true;
  }
  update(dt) {
    if (!this.detained) {
      const a = MS.clock * 0.004 + this.phase;
      _v.set(this.loiter.x + Math.cos(a) * 400, 0, this.loiter.z + Math.sin(a) * 400);
      this.tYaw = yawTo(this.pos, _v);
      this.tSpeed = (this.launching ? 1.5 : 4) / KN;
    }
    this.baseUpdate(dt);
    const ud = this.mesh.userData;
    if (this.launching) {
      this.launchT += dt;
      const k = clamp(this.launchT / 20, 0, 1);
      ud.aframe.rotation.x = -Math.sin(k * Math.PI) * 0.7;
      ud.deckUUV.position.z = -this.L * 0.3 - k * 12;
      ud.deckUUV.position.y = 4.8 - Math.max(0, k - 0.6) * 20;
      if (this.launchT >= 20) {
        this.launching = false;
        this.uuvsLeft--;
        ud.aframe.rotation.x = 0;
        ud.deckUUV.position.set(0, 4.8, -this.L * 0.3);
        ud.deckUUV.visible = this.uuvsLeft > 0;
        const p = _v.set(0, 0, -this.L * 0.55).applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.yaw).add(this.pos);
        const u = new EnemyUUV(new THREE.Vector3(p.x, -3, p.z), this, this.pendingTarget);
        G.enemies.push(u);
        this.deployed.push(u);
        G.fx.splash(p, 0.6);
        this.transient = 2500;
      }
    }
  }
}

export class Cutter extends SurfaceShip {
  constructor(pos, target) {
    super(M3.makeCutter(), { yaw: yawTo(pos, target.pos), type: 'cutter', label: 'COAST GUARD CUTTER', friendly: true, noiseBase: 5000, noiseK: 6, flankKn: 34 });
    this.pos.copy(pos);
    this.target = target;
    this.speed = 20 / KN;
    this.known = true;
  }
  update(dt) {
    const t = this.target;
    if (t && t.alive && !t.detained) {
      const d = hdist(this.pos, t.pos);
      this.tYaw = yawTo(this.pos, t.pos);
      this.tSpeed = (d > 600 ? 34 : 8) / KN;
      if (d < 140) {
        t.detained = true;
        MS.alert('detained', t);
      }
    } else {
      this.tSpeed = t && t.detained ? 0.5 : 6 / KN;
      if (t && t.detained) this.tYaw = t.yaw;
    }
    this.baseUpdate(dt);
    const l = this.mesh.userData.light;
    l.material.opacity = Math.sin(G.time * 12) > 0 ? 1 : 0.1;
  }
}

export class Frigate extends SurfaceShip {
  constructor(pos, yaw, route) {
    super(M3.makeFrigate(), { yaw, type: 'frigate', label: 'ASW FRIGATE · GORSHKOV CLASS', noiseBase: 4200, noiseK: 9, flankKn: 29, sens: 1.5, baffles: false, route, hp: 160, score: 2000 });
    this.pos.copy(pos);
    this.speed = 12 / KN;
    this.pingT = rand(5, 10);
    this.helo = null; this.heloCd = 0;
    this.asrocCd = 20; this.asrocs = 4;
  }
  update(dt) {
    const sprint = this.aware >= 0.35 && this.track && hdist(this.pos, this.track.pos) > 4000;
    // towed array works only below ~14 kn
    if (this.kn < 15) this.listen(dt, _w.set(this.pos.x, -MS.layer - 40 || -60, this.pos.z), this.sens, false, this.kn * 0.6);
    if (this.aware >= 0.35 && this.track) {
      this.tYaw = yawTo(this.pos, this.track.pos);
      this.tSpeed = (sprint ? 24 : 10) / KN;
      this.pingT -= dt;
      if (this.pingT <= 0) {
        this.pingT = 11;
        this.activePing(6500, this.pos, 60);
        G.fx.enemyPingWave(this.pos);
      }
      this.heloCd -= dt;
      if (!this.helo && this.heloCd <= 0) {
        this.helo = new Helicopter(this);
        G.enemies.push(this.helo);
        this.heloCd = 120;
        MS.alert('helo', this);
      }
      this.asrocCd -= dt;
      if (this.aware >= 1 && this.asrocCd <= 0 && this.asrocs > 0 && MS.clock - this.track.t < 10 && hdist(this.pos, this.track.pos) < 9000) {
        this.asrocCd = 70;
        this.asrocs--;
        dropLightweight(this.track.pos, this.track.depth, this, 'ASROC');
        this.transient = 4000;
        G.fx.muzzle(_v.set(this.pos.x, 8, this.pos.z), this.forward);
        G.audio.gun(volAt(this.pos, 9000));
      }
    } else {
      this.tSpeed = 12 / KN;
    }
    this.baseUpdate(dt);
    this.mesh.userData.radar.rotation.y += dt * 2;
    if (this.helo && !this.helo.alive) this.helo = null;
  }
}

// ======================================================================
// Aircraft
// ======================================================================
export class Helicopter extends Unit {
  constructor(ship) {
    const mesh = M3.makeHelicopter();
    super(mesh, { type: 'helo', cat: 'air', label: 'ASW HELICOPTER', yaw: ship.yaw, noiseBase: 0, noiseK: 0, sens: 0, hp: 40 });
    this.ship = ship;
    this.pos.set(ship.pos.x, 12, ship.pos.z);
    this.state = 'transit';
    this.fuel = 420;
    this.dipT = 0; this.pingT = 0;
    this.torps = 1;
    this.dipPos = new THREE.Vector3();
    this.pickDip();
    this.known = true;
  }
  pickDip() {
    const t = this.ship.track || this.ship;
    const p = t.pos || t;
    const a = rand(0, TAU), r = rand(300, 1400);
    this.dipPos.set(p.x + Math.cos(a) * r, 0, p.z + Math.sin(a) * r);
  }
  update(dt) {
    this.fuel -= dt;
    const ud = this.mesh.userData;
    ud.rotor.rotation.y += dt * 30;
    ud.tail.rotation.x += dt * 40;
    let tAlt = 60, spd = 55;
    if (this.fuel <= 0) {
      this.state = 'return';
    }
    if (this.state === 'transit' || this.state === 'return') {
      const goal = this.state === 'return' ? this.ship.pos : this.dipPos;
      this.tYaw = yawTo(this.pos, goal);
      if (hdist(this.pos, goal) < 60) {
        if (this.state === 'return') { this.alive = false; return; }
        this.state = 'dip'; this.dipT = 0; this.pingT = 6;
      }
    } else if (this.state === 'dip') {
      spd = 0; tAlt = 15;
      this.dipT += dt;
      const domeDepth = Math.min(MS.layer ? MS.layer + 30 : 90, -heightAt(this.pos.x, this.pos.z) - 5);
      const cur = Math.min(domeDepth, this.dipT * 6);
      ud.cable.visible = ud.dome.visible = true;
      const pts = ud.cable.geometry.attributes.position;
      pts.setXYZ(0, 0, -1.5, 0); pts.setXYZ(1, 0, -(this.pos.y + cur), 0);
      pts.needsUpdate = true;
      ud.dome.position.y = -(this.pos.y + cur);
      this.pingT -= dt;
      if (this.pingT <= 0 && cur >= domeDepth - 1) {
        this.pingT = 9;
        const from = _w.set(this.pos.x, -cur, this.pos.z);
        const got = this.activePing(3800, from, 50);
        G.fx.enemyPingWave(from);
        if (got) {
          this.ship.aware = 1.1; this.ship.setTrack(G.player.pos, 80);
          if (this.torps > 0) {
            this.torps--;
            this.state = 'attack';
            MS.reportDatum(G.player.pos, this);
          }
        }
      }
      if (this.dipT > 40) { this.state = 'transit'; this.pickDip(); ud.cable.visible = ud.dome.visible = false; }
    } else if (this.state === 'attack') {
      ud.cable.visible = ud.dome.visible = false;
      const t = this.ship.track;
      this.tYaw = yawTo(this.pos, t.pos);
      if (hdist(this.pos, t.pos) < 60) {
        dropLightweight(this.pos, t.depth, this, 'HELICOPTER');
        this.state = 'transit';
        this.pickDip();
      }
    }
    this.yaw = turnToward(this.yaw, this.tYaw, 0.8 * dt);
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.speed += clamp(spd - this.speed, -12 * dt, 8 * dt);
    this.pos.addScaledVector(this.forward, this.speed * dt);
    this.pos.y += clamp(tAlt - this.pos.y, -6 * dt, 6 * dt);
    this.mesh.rotation.set(this.speed * 0.004, this.yaw, 0);
    ud.nav.material.opacity = Math.sin(G.time * 6) > 0 ? 1 : 0.2;
    if (this.state === 'dip' && Math.random() < dt * 30) G.fx.spray.emit(this.pos.x + rand(-10, 10), 0.4, this.pos.z + rand(-10, 10), rand(-4, 4), rand(1, 3), rand(-4, 4), 0.8, 2);
  }
  hitTest() { return false; }
}

export class MPA extends Unit {
  constructor(entry, focus) {
    super(M3.makeJetMPA(), { type: 'mpa', cat: 'air', label: 'MARITIME PATROL AIRCRAFT', yaw: yawTo(entry, focus), noiseBase: 0, noiseK: 0, hp: 60 });
    this.pos.set(entry.x, 220, entry.z);
    this.focus = focus.clone();
    this.speed = 110;
    this.state = 'inbound';
    this.buoysLeft = 8; this.torps = 1;
    this.fuel = 520;
    this.layI = 0;
    this.known = true;
  }
  update(dt) {
    this.fuel -= dt;
    let goal;
    if (this.fuel < 0) this.state = 'leave';
    if (this.state === 'inbound') {
      goal = this.focus;
      if (hdist(this.pos, goal) < 2500) {
        this.state = 'lay';
        // buoy line perpendicular to approach
        const perp = this.yaw + Math.PI / 2;
        this.layPts = [];
        for (let i = 0; i < 6; i++) {
          const o = (i - 2.5) * 750;
          this.layPts.push(new THREE.Vector3(this.focus.x + Math.sin(perp) * o, 0, this.focus.z + Math.cos(perp) * o));
        }
        this.layI = 0;
      }
    }
    if (this.state === 'lay') {
      goal = this.layPts[this.layI];
      if (hdist(this.pos, goal) < 120) {
        if (this.buoysLeft > 0) { MS.buoys.push(new Sonobuoy(goal.clone(), this)); this.buoysLeft--; }
        this.layI++;
        if (this.layI >= this.layPts.length) this.state = 'orbit';
      }
    } else if (this.state === 'orbit') {
      const a = MS.clock * 0.02;
      goal = _v.set(this.focus.x + Math.cos(a) * 2500, 0, this.focus.z + Math.sin(a) * 2500);
      if (MS.buoyTrack && MS.clock - MS.buoyTrack.t < 30 && this.torps > 0) { this.state = 'attack'; this.attackPos = MS.buoyTrack.pos.clone(); this.attackDepth = MS.buoyTrack.depth; }
    } else if (this.state === 'attack') {
      goal = this.attackPos;
      if (hdist(this.pos, goal) < 150) {
        this.torps--;
        dropLightweight(this.pos, this.attackDepth, this, 'PATROL AIRCRAFT');
        this.state = 'orbit';
        this.focus.copy(this.attackPos);
      }
    } else if (this.state === 'leave') {
      goal = _v.set(this.pos.x + Math.sin(this.yaw) * 10000, 0, this.pos.z + Math.cos(this.yaw) * 10000);
      if (hdist(this.pos, MS.center) > MS.radius + 4000) this.alive = false;
    }
    const prev = this.yaw;
    this.yaw = turnToward(this.yaw, yawTo(this.pos, goal), 0.35 * dt);
    const turn = angleWrap(this.yaw - prev) / Math.max(1e-3, dt);
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.pos.addScaledVector(this.forward, this.speed * dt);
    this.pos.y += clamp((this.state === 'attack' ? 90 : 220) - this.pos.y, -15 * dt, 15 * dt);
    this.mesh.rotation.set(0, this.yaw, clamp(-turn * 2, -0.7, 0.7));
  }
  hitTest() { return false; }
}

export class Sonobuoy {
  constructor(pos, owner) {
    this.mesh = M3.makeSonobuoy();
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.pos.set(pos.x, 0.2, pos.z);
    this.owner = owner;
    this.alive = true;
    this.life = 480;
    this.hyd = new THREE.Vector3(pos.x, -(MS.layer ? (Math.random() < 0.5 ? MS.layer - 20 : MS.layer + 40) : 60), pos.z);
    this.aware = 0;
    this.hearT = -99;
    this.known = false;
    G.fx.splash(this.pos, 0.4);
    const S = G.player;
    if (S.alive && hdist(this.pos, S.pos) < 7000) {
      this.known = true;
      MS.alert('buoy', this);
    }
  }
  update(dt) {
    this.life -= dt;
    if (this.life <= 0) this.alive = false;
    this.mesh.userData.light.material.opacity = Math.sin(G.time * 4 + this.pos.x) > 0.7 ? 1 : 0.15;
    this.pos.y = Math.sin(G.time + this.pos.x) * 0.2;
    const S = G.player;
    if (!S.alive) return;
    const d = this.hyd.distanceTo(S.pos);
    const R = S.noise * 0.8 * MS.ambient * layerFactor(this.hyd.y, S.pos.y);
    if (d < R) {
      this.aware = Math.min(1.2, this.aware + dt * 0.35 * (1 - d / R));
      this.hearT = MS.clock;
      if (this.aware >= 1) {
        if (!MS.buoyTrack) MS.buoyTrack = { pos: new THREE.Vector3(), depth: 0, t: 0 };
        MS.buoyTrack.pos.set(S.pos.x + rand(-150, 150), 0, S.pos.z + rand(-150, 150));
        MS.buoyTrack.depth = S.depth + rand(-30, 30);
        if (MS.clock - MS.buoyTrack.t > 20) MS.reportDatum(S.pos, this);
        MS.buoyTrack.t = MS.clock;
      }
    } else if (MS.clock - this.hearT > 4) this.aware = Math.max(0, this.aware - dt * 0.03);
  }
}

/** Air-dropped / rocket-delivered lightweight torpedo entering the water near a datum. */
export function dropLightweight(over, depth, shooter, who) {
  const p = new THREE.Vector3(over.x + rand(-120, 120), -2, over.z + rand(-120, 120));
  G.fx.splash(p, 0.9);
  const t = new MTorpedo('enemy', p, rand(0, TAU), { heavy: false, aim: null, aimDepth: depth, shooter, enable: 0 });
  G.torpedoes.push(t);
  MS.alert('lwt', { pos: p, label: who });
  MS.onHostileAct(shooter);
}

// ======================================================================
// Torpedo (heavyweight wire-guided / lightweight)
// ======================================================================
export class MTorpedo {
  constructor(owner, pos, yaw, o = {}) {
    this.owner = owner;
    this.isPlayer = owner === 'player';
    this.heavy = o.heavy !== false;
    this.mesh = makeTorpedo(this.isPlayer);
    this.mesh.scale.setScalar(this.heavy ? 2 : 1.4);
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.pos.copy(pos);
    this.dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    this.speed = 8;
    this.maxSpeed = this.heavy ? 26 : 22;
    this.range = this.heavy ? 14000 : 4500;
    this.run = 0;
    this.aim = o.aim || null; // wire-guided aim point (updated by the shooter)
    this.aimDepth = o.aimDepth ?? -pos.y;
    this.enable = o.enable ?? 1500; // seeker enable run distance
    this.seeker = false;
    this.target = o.target || null; // the contact we were fired at (for the wire)
    this.homing = null;
    this.shooter = o.shooter || null;
    this.wire = this.isPlayer && this.heavy;
    this.alive = true;
    this.searchPhase = rand(0, TAU);
    this.confused = 0;
    this.noise = 9000;
    this.warned = false;
  }
  candidates() {
    const out = [];
    if (this.isPlayer) {
      // ROE-safe seeker: never homes on civilian or friendly hulls; anti-sub shots also ignore the surface layer
      const subShot = this.target && this.target.cat !== 'surface';
      for (const e of G.enemies) {
        if (!e.alive || e.friendly || e.civilian) continue;
        if (e.cat === 'sub' || e.cat === 'uuv' || (e.cat === 'surface' && !subShot)) out.push(e);
      }
    } else {
      if (G.player.alive) out.push(G.player);
      if (MS.ownUUV && MS.ownUUV.alive && MS.ownUUV.out) out.push(MS.ownUUV);
    }
    for (const d of G.decoys) if (d.alive && d.owner !== this.owner) out.push(d);
    return out;
  }
  acquire() {
    let best = null, bs = Infinity;
    const R = this.heavy ? 1300 : 900;
    for (const c of this.candidates()) {
      _v.subVectors(c.pos, this.pos);
      const d = _v.length();
      if (d > R || d < 1) continue;
      const cos = _v.dot(this.dir) / d;
      if (cos < 0.6) continue;
      let s = d * (2 - cos);
      if (c.isDecoy) s *= this.wire ? 1.1 : 0.5; // a wire-guided fish has an operator to reject decoys
      if (this.target && this.target !== c && !c.isDecoy) s *= c.cat === 'uuv' ? 4 : 2;
      if (s < bs) { bs = s; best = c; }
    }
    return best;
  }
  update(dt) {
    this.speed = Math.min(this.maxSpeed, this.speed + 6 * dt);
    this.run += this.speed * dt;
    const S = G.player;
    if (this.wire && (S.kn > 22 || this.pos.distanceTo(S.pos) > 11000 || !S.alive)) { this.wire = false; if (S.alive) G.hud.feed('TORPEDO WIRE PARTED', 'bad'); }
    if (this.wire && this.target && this.target.alive && this.target.det > 0.1) {
      this.aim = (this.aim || new THREE.Vector3()).copy(this.target.est);
      this.aimDepth = this.target.estDepth ?? this.aimDepth;
    }
    if (!this.seeker && (this.run > this.enable || (this.aim && hdist(this.pos, this.aim) < 900))) {
      this.seeker = true;
      if (this.isPlayer) G.hud.feed('TORPEDO SEEKER ENABLED', 'kill');
    }
    if (this.homing && (!this.homing.alive)) this.homing = null;
    if (this.seeker && !this.homing && this.confused <= 0) {
      const a = this.acquire();
      if (a) {
        this.homing = a;
        if (this.isPlayer && !a.isDecoy) G.hud.feed(`TORPEDO ACQUIRED ${a.sierra ? 'S' + a.sierra : 'TARGET'}!`, 'gold');
        if (!this.isPlayer && a === S) MS.alert('acquired', this);
      }
    }
    this.confused = Math.max(0, this.confused - dt);
    // steering
    let tdir = null;
    if (this.homing) {
      tdir = _v.subVectors(this.homing.pos, this.pos).normalize();
    } else if (this.aim && hdist(this.pos, this.aim) > 120) {
      tdir = _v.set(this.aim.x - this.pos.x, 0, this.aim.z - this.pos.z).normalize();
      tdir.y = clamp((-this.aimDepth - this.pos.y) * 0.01, -0.3, 0.3);
      tdir.normalize();
    } else if (this.seeker) {
      // snake / circle search
      this.searchPhase += dt * 0.5;
      const yaw = Math.atan2(this.dir.x, this.dir.z) + 0.35 * Math.sin(this.searchPhase) * dt * 6;
      tdir = _v.set(Math.sin(yaw), clamp((-this.aimDepth - this.pos.y) * 0.01, -0.3, 0.3), Math.cos(yaw)).normalize();
    }
    if (tdir) {
      const ang = this.dir.angleTo(tdir);
      const turn = (this.homing ? 0.55 : 0.3) * dt;
      if (ang > 1e-4) this.dir.lerp(tdir, Math.min(1, turn / ang)).normalize();
    }
    this.pos.addScaledVector(this.dir, this.speed * dt);
    if (this.pos.y > -2) { this.pos.y = -2; this.dir.y = Math.min(0, this.dir.y); }
    if (getProfile() === 'arctic') {
      const ice = iceDraft(this.pos.x, this.pos.z);
      if (this.pos.y > -ice - 1) { this.pos.y = -ice - 1; this.dir.y = Math.min(0, this.dir.y); }
    }
    this.mesh.lookAt(_w.copy(this.pos).add(this.dir));
    if (Math.random() < 0.6) G.fx.bubbles.emit(this.pos.x - this.dir.x * 3, this.pos.y, this.pos.z - this.dir.z * 3, rand(-0.3, 0.3), rand(0.5, 1.5), rand(-0.3, 0.3), rand(1.2, 2.4), rand(0.3, 0.6));
    if (this.pos.y < heightAt(this.pos.x, this.pos.z) + 1.5) {
      if (this.homing) { this.pos.y = heightAt(this.pos.x, this.pos.z) + 1.6; this.dir.y = Math.abs(this.dir.y); }
      else return this.detonate(null);
    }
    // hits
    if (this.homing && this.homing.isDecoy && this.pos.distanceTo(this.homing.pos) < 8) {
      this.homing.alive = false; this.homing = null; this.confused = 6;
      if (!this.isPlayer) MS.alert('decoyed', this);
      return;
    }
    for (const c of this.candidates()) {
      if (c.isDecoy || c === this.shooter) continue;
      if (this.run < 250) continue;
      if (c.hitTest ? c.hitTest(this.pos, 1.5) : c.pos.distanceTo(this.pos) < (c.radius || 3) + 2) return this.detonate(c);
    }
    if (this.run > this.range) {
      this.alive = false;
      G.fx.fizzle(this.pos);
      if (this.isPlayer) G.hud.feed('TORPEDO OUT OF FUEL', 'bad');
      else MS.stats.evaded++;
    }
  }
  detonate(hit) {
    this.alive = false;
    G.fx.explosion(this.pos, this.heavy ? 1.8 : 1.2);
    if (this.pos.y > -25) G.fx.surfaceExplosion(_v.set(this.pos.x, 0, this.pos.z), this.heavy ? 1.6 : 1);
    G.audio.explosion(volAt(this.pos, 9000), true);
    G.shake += 2 * volAt(this.pos, 600);
    const dmg = this.heavy ? 115 : 55;
    if (hit === G.player) G.player.damage(this.heavy ? 70 : 40, 'torpedo');
    else if (hit) {
      if (this.isPlayer) MS.stats.hits++;
      if (hit.hit) hit.hit(dmg, this.owner);
    }
    damageInfraAt(this.pos, 35, 80, 'blast', null);
  }
}

// ======================================================================
// UUVs and seabed charges
// ======================================================================
export class EnemyUUV extends Unit {
  constructor(pos, mother, target) {
    super(M3.makeUUV(false), { type: 'uuv', cat: 'uuv', label: 'UUV · SEABED DRONE', catLabel: 'SMALL SUBMERGED CONTACT', noiseBase: 380, noiseK: 6, flankKn: 12, hp: 20, weaponsFree: true, L: 4.5, B: 1.2, H: 1.2, turnRate: 0.35, score: 400 });
    this.pos.copy(pos);
    this.mother = mother;
    this.targetSeg = target; // infra segment
    this.state = 'transit';
    this.plantT = 0;
    this.speed = 3;
    this.dasDone = false;
    this.vz = 0;
  }
  update(dt) {
    const ud = this.mesh.userData;
    let goal, alt = 6;
    if (this.state === 'transit') {
      goal = this.targetSeg.mid;
      this.tSpeed = 5;
      if (hdist(this.pos, goal) < 8) { this.state = 'plant'; this.plantT = 0; }
    } else if (this.state === 'plant') {
      goal = this.targetSeg.mid;
      this.tSpeed = 0;
      alt = 2;
      this.plantT += dt;
      ud.eye.material.opacity = Math.sin(G.time * 10) > 0 ? 1 : 0.2;
      if (this.plantT > 35) {
        this.state = 'return';
        const c = new SeabedCharge(this.targetSeg, this);
        MS.charges.push(c);
        MS.alert('planted', this);
      }
    } else {
      const m = this.mother;
      goal = m && m.alive ? m.pos : _v.set(this.pos.x, 0, this.pos.z + 4000);
      this.tSpeed = 5;
      alt = 20;
      if (m && hdist(this.pos, m.pos) < 40) { this.alive = false; if (m.uuvsLeft >= 0) m.uuvsLeft++; return; }
      if (hdist(this.pos, MS.center) > MS.radius + 200) { this.alive = false; return; }
    }
    this.tYaw = yawTo(this.pos, goal);
    this.steer(dt);
    const floor = heightAt(this.pos.x, this.pos.z);
    const ty = Math.min(-3, floor + alt);
    this.pos.y += clamp(ty - this.pos.y, -2 * dt, 2 * dt);
    this.mesh.rotation.set(0, this.yaw, 0);
    ud.prop.rotation.z += dt * 20 * Math.min(1, this.speed);
    // Distributed acoustic sensing on the fibre detects activity right next to cables
    if (!this.dasDone) {
      for (const line of MS.infra) {
        if (line.kind === 'gas') continue;
        if (distToLine(line, this.pos) < 140) { this.dasDone = true; MS.alert('das', { pos: this.pos.clone(), line, uuv: this }); break; }
      }
    }
  }
  hit(dmg, src) {
    super.hit(dmg, src);
  }
}

export class SeabedCharge {
  constructor(seg, uuv) {
    this.mesh = M3.makeCharge();
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.pos.copy(seg.mid);
    this.pos.y = heightAt(this.pos.x, this.pos.z) + 1.2;
    this.seg = seg;
    this.timer = 240;
    this.alive = true;
    this.disarm = 0;
    this.known = uuv.det > 0.3 || uuv.dasDone || uuv.tagged;
    this.exact = uuv.det > 0.6;
    this.sierra = 0;
  }
  update(dt) {
    this.timer -= dt;
    this.mesh.userData.lamp.material.opacity = Math.sin(G.time * (this.timer < 30 ? 20 : 4)) > 0 ? 1 : 0.15;
    if (this.timer <= 0) {
      this.alive = false;
      G.fx.explosion(this.pos, 1.6);
      G.audio.explosion(volAt(this.pos, 7000), true);
      G.shake += 1.5 * volAt(this.pos, 800);
      damageInfraAt(this.pos, 30, 100, 'charge', null);
      G.blast(this.pos, 40, 60, null, 'enemy');
      MS.alert('detonated', this);
    }
  }
}

/** The player's own inspection / interceptor UUV. */
export class OwnUUV {
  constructor() {
    this.mesh = M3.makeUUV(true);
    this.mesh.visible = false;
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.yaw = 0; this.speed = 0; this.vy = 0;
    this.forward = new THREE.Vector3(0, 0, 1);
    this.battery = 100;
    this.out = false;
    this.alive = true;
    this.mode = 'manual'; // manual | hold | recall
    this.cat = 'uuv';
    this.radius = 1.2;
    this.noise = 260;
    this.vel = new THREE.Vector3();
  }
  launch(S) {
    this.out = true;
    this.mesh.visible = true;
    this.pos.copy(S.pos).addScaledVector(S.forward, S.L * 0.5 + 4);
    this.yaw = S.yaw;
    this.speed = Math.max(2, S.speed);
    this.mode = 'manual';
    this.age = 0;
  }
  hitTest(p, r) { return p.distanceTo(this.pos) < 1.5 + r; }
  damage() { this.lost('destroyed'); }
  hit() { this.lost('destroyed'); }
  lost(why) {
    if (!this.out) return;
    G.fx.explosion(this.pos, 0.5);
    this.out = false;
    this.alive = false;
    this.mesh.visible = false;
    MS.alert('uuvlost', { why });
  }
  update(dt, k) {
    if (!this.out) { this.battery = Math.min(100, this.battery + dt * 0.8); return; }
    const S = G.player;
    let turn = 0, vin = 0, tsp = this.speed;
    if (this.mode === 'manual' && k) {
      turn = (k.left ? 1 : 0) - (k.right ? 1 : 0);
      vin = (k.down ? 1 : 0) - (k.up ? 1 : 0);
      if (k.fwd) tsp = Math.min(9, this.speed + 6 * dt);
      if (k.back) tsp = Math.max(-2, this.speed - 6 * dt);
    } else if (this.mode === 'recall') {
      const dy = yawTo(this.pos, S.pos);
      turn = clamp(angleWrap(dy - this.yaw) * 2, -1, 1);
      tsp = 8;
      vin = clamp((this.pos.y - S.pos.y) * 0.2, -1, 1);
    } else tsp = 0;
    this.speed += clamp(tsp - this.speed, -5 * dt, 5 * dt);
    this.yaw += turn * 0.9 * dt;
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.pos.addScaledVector(this.forward, this.speed * dt);
    this.vy += clamp(-vin * 3 - this.vy, -4 * dt, 4 * dt);
    this.pos.y += this.vy * dt;
    const floor = heightAt(this.pos.x, this.pos.z) + 1;
    if (this.pos.y < floor) this.pos.y = floor;
    if (this.pos.y > -2) this.pos.y = -2;
    if (getProfile() === 'arctic') this.pos.y = Math.min(this.pos.y, -iceDraft(this.pos.x, this.pos.z) - 1);
    if (MS.obstacles) for (const o of MS.obstacles) { const d = Math.hypot(this.pos.x - o.x, this.pos.z - o.z); if (d < o.r + 1.5) { this.pos.x = o.x + (this.pos.x - o.x) * (o.r + 1.5) / d; this.pos.z = o.z + (this.pos.z - o.z) * (o.r + 1.5) / d; } }
    this.vel.copy(this.forward).multiplyScalar(this.speed);
    this.battery = Math.max(0, this.battery - dt * (0.12 + Math.abs(this.speed) * 0.035));
    this.mesh.rotation.set(-this.vy * 0.08, this.yaw, -turn * 0.2);
    this.mesh.userData.prop.rotation.z += this.speed * dt * 8;
    if (this.battery <= 0) { this.lost('battery'); return; }
    // docking
    if (S.pos.distanceTo(this.pos) < S.L * 0.6 + 10 && S.kn < 5 && (this.mode === 'recall' || this.mode === 'manual') && this.age > 8) {
      this.out = false;
      this.mesh.visible = false;
      MS.alert('uuvdock', this);
    }
    this.age = (this.age || 0) + dt;
    // interactions: disarm charges, net enemy UUVs
    for (const c of MS.charges) {
      if (!c.alive) continue;
      const d = c.pos.distanceTo(this.pos);
      if (d < 150) { c.known = true; c.exact = true; }
      if (d < 7) {
        c.disarm += dt;
        if (c.disarm > 4) { c.alive = false; MS.alert('disarmed', c); }
      } else c.disarm = Math.max(0, c.disarm - dt * 0.5);
    }
    for (const e of G.enemies) {
      if (!e.alive || e.cat !== 'uuv') continue;
      if (e.pos.distanceTo(this.pos) < 5) { e.alive = false; G.fx.sparks.emit(e.pos.x, e.pos.y, e.pos.z, 0, 1, 0, 0.5, 5); MS.onKilled(e, 'net'); }
    }
  }
}

// ======================================================================
// Ballistic missile (visual + transient)
// ======================================================================
export class Missile {
  constructor(pos) {
    this.mesh = M3.makeMissile();
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.pos.copy(pos);
    this.vy = 8;
    this.t = 0;
    this.alive = true;
    this.lit = false;
    this.mesh.userData.fire.visible = false;
  }
  update(dt) {
    this.t += dt;
    if (!this.lit) {
      this.vy = Math.max(6, this.vy - 1 * dt);
      G.fx.bubbles.emit(this.pos.x + rand(-1, 1), this.pos.y - 6, this.pos.z + rand(-1, 1), rand(-1, 1), rand(1, 3), rand(-1, 1), 1.5, rand(0.5, 1.2));
      if (this.pos.y > 4) {
        this.lit = true;
        this.mesh.userData.fire.visible = true;
        G.fx.surfaceExplosion(_v.set(this.pos.x, 0, this.pos.z), 1.2);
        G.audio.explosion(volAt(this.pos, 15000), true);
        G.audio.missile(volAt(this.pos, 20000));
      }
    } else {
      this.vy += 30 * dt;
      for (let i = 0; i < 4; i++) G.fx.smoke.emit(this.pos.x + rand(-1, 1), this.pos.y - 9, this.pos.z + rand(-1, 1), rand(-2, 2), -this.vy * 0.2, rand(-2, 2), rand(5, 10), rand(6, 12));
      G.fx.sparks.emit(this.pos.x, this.pos.y - 9, this.pos.z, rand(-3, 3), -rand(20, 40), rand(-3, 3), rand(0.2, 0.5), rand(8, 14));
      this.mesh.userData.fire.scale.setScalar(14 + Math.sin(this.t * 40) * 3);
    }
    this.pos.y += this.vy * dt;
    if (this.pos.y > 2500) this.alive = false;
  }
}

// ======================================================================
// Infrastructure: cables / pipelines on the seabed + offshore wind farm
// ======================================================================
const INFRA_STYLE = {
  data: { r: 0.5, color: 0x1c1c1c, name: 'DATA CABLE' },
  power: { r: 0.8, color: 0x3a2a12, name: 'POWER CABLE' },
  gas: { r: 1.5, color: 0x5e6650, name: 'GAS PIPELINE' },
};
export function buildInfra(defs) {
  const lines = [];
  for (const d of defs) {
    const st = INFRA_STYLE[d.kind];
    const line = { kind: d.kind, name: d.name || st.name, segs: [] };
    const N = d.segs || 10;
    for (let i = 0; i < N; i++) {
      const a = new THREE.Vector3().lerpVectors(d.from, d.to, i / N);
      const b = new THREE.Vector3().lerpVectors(d.from, d.to, (i + 1) / N);
      const pts = [];
      for (let j = 0; j <= 12; j++) {
        const p = new THREE.Vector3().lerpVectors(a, b, j / 12);
        p.y = heightAt(p.x, p.z) + st.r * 0.8;
        pts.push(p);
      }
      const mat = new THREE.MeshStandardMaterial({ color: st.color, roughness: 0.9, metalness: 0.2, emissive: 0x000000 });
      const mesh = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, st.r, 6, false), mat);
      G.scene.add(mesh);
      const mid = pts[6].clone();
      // marker post so segments are findable through the murk
      const seg = { line, i, a: pts[0], b: pts[12], mid, hp: 100, mesh, mat, broken: false, leakT: 0 };
      line.segs.push(seg);
    }
    lines.push(line);
  }
  return lines;
}

function distToSeg(p, a, b) {
  const abx = b.x - a.x, abz = b.z - a.z;
  const t = clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / (abx * abx + abz * abz || 1), 0, 1);
  return Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
}
export function distToLine(line, p) {
  let m = Infinity;
  for (const s of line.segs) m = Math.min(m, distToSeg(p, s.a, s.b));
  return m;
}

export function damageInfraAt(p, radius, dmg, cause, by) {
  for (const line of MS.infra) {
    for (const s of line.segs) {
      if (s.broken) continue;
      const d = distToSeg(p, s.a, s.b);
      if (d > radius || Math.abs(p.y - s.mid.y) > radius + 10) continue;
      const before = s.hp;
      s.hp = Math.max(0, s.hp - dmg * (1 - d / (radius + 1)));
      s.mat.emissive.setRGB((1 - s.hp / 100) * 0.8, 0.05, 0);
      if (s.hp <= 0 && before > 0) {
        s.broken = true;
        s.mesh.visible = false;
        MS.alert('infra', { seg: s, cause, by });
      } else if (before - s.hp > 0.01 && !s.hitMsg) { s.hitMsg = true; MS.alert('infraHit', { seg: s, cause, by }); }
    }
  }
}

export function updateInfra(dt) {
  for (const line of MS.infra) {
    for (const s of line.segs) {
      if (!s.broken) continue;
      if (line.kind === 'gas' && Math.random() < dt * 25) {
        G.fx.bubbles.emit(s.mid.x + rand(-2, 2), s.mid.y + 1, s.mid.z + rand(-2, 2), rand(-1, 1), rand(4, 9), rand(-1, 1), rand(3, 6), rand(0.6, 1.6));
      } else if (line.kind !== 'gas' && Math.random() < dt * 2) {
        G.fx.sparks.emit(s.mid.x, s.mid.y + 0.5, s.mid.z, rand(-1, 1), rand(1, 2), rand(-1, 1), 0.2, 2);
      }
    }
  }
}

export function infraIntegrity() {
  let sum = 0, n = 0;
  for (const l of MS.infra) for (const s of l.segs) { sum += s.hp; n++; }
  return n ? sum / (n * 100) : 1;
}

export function buildWindFarm(cx, cz, cols, rows, spacing) {
  const tur = [];
  for (let i = 0; i < cols; i++) {
    for (let j = 0; j < rows; j++) {
      const x = cx + (i - (cols - 1) / 2) * spacing + rand(-30, 30), z = cz + (j - (rows - 1) / 2) * spacing + rand(-30, 30);
      const g = M3.makeTurbine();
      const fl = heightAt(x, z);
      g.position.set(x, 0, z);
      g.userData.pile.position.y = fl;
      g.userData.pile.scale.y = -fl;
      g.rotation.y = 0.4;
      G.scene.add(g);
      tur.push({ mesh: g, x, z, r: 4, rot: rand(0, TAU) });
    }
  }
  return tur;
}
