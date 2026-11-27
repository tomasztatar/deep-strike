// Player's modern submarine: SSN / SSBN (nuclear) or AIP (air-independent, battery, snorkel).
import * as THREE from 'three';
import { G } from '../state.js';
import { MS, KN } from './mstate.js';
import { heightAt, getProfile, iceDraft } from '../world.js';
import { makeModernSub } from './models3.js';
import { clamp, rand } from '../entities.js';

export const CLASSES = {
  ssn: { label: 'SSN · ATTACK SUBMARINE', flankKn: 32, base: 800, k: 20, sens: 1.1, towed: true, tubes: 4, reserve: 18, reload: 18, nm: 8, test: 450, crush: 600, turn: 0.12, missiles: 0, uuv: 0 },
  ssbn: { label: 'SSBN · BALLISTIC MISSILE SUBMARINE', flankKn: 24, base: 620, k: 19, sens: 1.0, towed: true, tubes: 4, reserve: 6, reload: 24, nm: 6, test: 400, crush: 550, turn: 0.075, missiles: 4, uuv: 0 },
  aip: { label: 'AIP · CONVENTIONAL SUBMARINE', flankKn: 20, base: 330, k: 24, sens: 1.0, towed: false, tubes: 6, reserve: 6, reload: 20, nm: 6, test: 250, crush: 330, turn: 0.15, missiles: 0, uuv: 1, aip: true },
};

export const ORDERS = [
  { name: 'BACK 1/3', kn: -5 },
  { name: 'ALL STOP', kn: 0 },
  { name: 'CREEP', kn: 3 },
  { name: 'AHEAD 1/3', kn: 6 },
  { name: 'AHEAD 2/3', kn: 10 },
  { name: 'STANDARD', kn: 15 },
  { name: 'FULL', kn: 22 },
  { name: 'FLANK', kn: 99 },
];
export const PERI = 18;

export class ModernBoat {
  constructor(kind, pos, yaw) {
    this.kind = kind;
    this.c = CLASSES[kind];
    this.mesh = makeModernSub(kind, { player: true });
    G.scene.add(this.mesh);
    this.pos = this.mesh.position;
    this.pos.copy(pos);
    this.trueDepth = -pos.y;
    this.yaw = yaw;
    this.forward = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    this.vel = new THREE.Vector3();
    this.speed = 0;
    this.order = 3;
    this.orderedDepth = this.trueDepth;
    this.vz = 0;
    this.emergency = false;
    this.blowing = false;
    this.hp = 100; this.maxHp = 100; this.alive = true;
    this.radius = this.mesh.userData.R;
    this.L = this.mesh.userData.L;
    this.tubes = Array.from({ length: this.c.tubes }, () => ({ loaded: true, t: 0 }));
    this.reserve = this.c.reserve;
    this.nm = this.c.nm; this.nmCd = 0;
    this.missiles = this.c.missiles;
    this.towed = 'stowed'; this.towedT = 0; // stowed | deploying | deployed | retracting
    this.battery = 100; this.aipFuel = 100; this.snorkel = false;
    this.pingCd = 0;
    this.transient = 0;
    this.noise = 0;
    this.mastT = 0; // comm/periscope mast exposure
    this.scopeUp = false;
    this.scrapeCd = 0; this.creakT = 0; this.wakeAcc = 0;
    this.outside = false;
    this.drive = 'reactor';
  }

  get depth() { return this.trueDepth; }
  get kn() { return Math.abs(this.speed) * KN; }

  get floor() { return -heightAt(this.pos.x, this.pos.z); }

  /** Speed cap set by the current propulsion. */
  get capKn() {
    if (!this.c.aip) return this.c.flankKn;
    if (this.snorkel) return 10;
    if (this.battery <= 0) return this.aipFuel > 0 ? 8 : 1.5;
    return this.c.flankKn;
  }

  orderDepth(d, emergency = false) {
    const max = Math.min(this.c.crush + 40, this.floor - 6);
    this.orderedDepth = clamp(d, 0.5, Math.max(1, max));
    this.emergency = emergency;
    this.blowing = false;
  }

  setTransient(v) { this.transient = Math.max(this.transient, v); }

  update(dt, k) {
    const c = this.c;
    // ---- propulsion ----
    const o = ORDERS[this.order];
    const wantKn = Math.sign(o.kn) * Math.min(Math.abs(o.kn), this.capKn, o.kn < 0 ? 6 : 99);
    const target = wantKn / KN;
    this.speed += clamp(target - this.speed, -0.9 * dt, (this.kind === 'ssbn' ? 0.35 : 0.55) * dt);
    const kn = this.kn;
    if (c.aip) {
      if (this.snorkel && this.depth > PERI + 2) { this.snorkel = false; G.hud.feed('SNORKEL SECURED — TOO DEEP', 'bad'); }
      if (this.snorkel) {
        this.drive = 'snorkel';
        this.battery = Math.min(100, this.battery + 0.55 * dt);
      } else if (kn <= 8.2 && this.aipFuel > 0) {
        this.drive = 'aip';
        this.aipFuel = Math.max(0, this.aipFuel - (0.006 + 0.0025 * kn) * dt);
      } else {
        this.drive = 'battery';
        this.battery = Math.max(0, this.battery - (0.02 + 0.0009 * kn * kn) * dt);
      }
    } else this.drive = 'reactor';

    // ---- steering ----
    const turnIn = (k.left ? 1 : 0) - (k.right ? 1 : 0);
    const rate = c.turn * (0.3 + 0.7 * Math.min(1, kn / 10));
    this.yaw += turnIn * rate * dt * (this.speed < -0.1 ? -1 : 1);
    this.forward.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.turning = Math.abs(turnIn) > 0 && kn > 12;

    // ---- depth keeping ----
    if (k.up) this.orderDepth(this.orderedDepth - 12 * dt);
    if (k.down) this.orderDepth(this.orderedDepth + 12 * dt);
    const err = this.orderedDepth - this.depth;
    const rMax = this.blowing ? 9 : this.emergency ? 6 : 1.6 + kn * 0.18;
    this.vz += clamp(clamp(err * 0.3, -rMax, rMax) - this.vz, -2.4 * dt, 2.4 * dt);
    let depth = this.depth + this.vz * dt;
    if (this.blowing && depth < 2) this.blowing = false;
    if (this.emergency && Math.abs(err) < 4) this.emergency = false;
    // ice canopy
    if (getProfile() === 'arctic') {
      const ice = iceDraft(this.pos.x + this.forward.x * this.L * 0.4, this.pos.z + this.forward.z * this.L * 0.4);
      const top = ice + this.radius + 3.2;
      if (depth < top) {
        if (this.vz < -1.2 && this.scrapeCd <= 0) { this.scrapeCd = 1; this.damage(4 + Math.abs(this.vz) * 3, 'ice'); G.hud.feed('ICE COLLISION!', 'bad'); }
        depth = top;
        this.vz = Math.max(0, this.vz);
        if (this.orderedDepth < top) this.orderedDepth = top;
      }
    }
    depth = Math.max(0.5, depth);
    this.trueDepth = depth;

    // ---- movement & terrain ----
    const px = this.pos.x, pz = this.pos.z;
    this.pos.x += this.forward.x * this.speed * dt;
    this.pos.z += this.forward.z * this.speed * dt;
    this.pos.y = -depth;
    this.scrapeCd -= dt;
    const dir = Math.sign(this.speed) || 1;
    const bx = this.pos.x + this.forward.x * this.L * 0.5 * dir, bz = this.pos.z + this.forward.z * this.L * 0.5 * dir;
    let blocked = heightAt(bx, bz) > this.pos.y - this.radius - 1;
    if (!blocked && getProfile() === 'arctic') blocked = iceDraft(bx, bz) > depth - this.radius - 0.5;
    if (!blocked && MS.obstacles) {
      for (const ob of MS.obstacles) if (Math.hypot(bx - ob.x, bz - ob.z) < ob.r + this.radius) { blocked = true; break; }
    }
    if (blocked) {
      this.pos.x = px; this.pos.z = pz;
      if (this.kn > 3 && this.scrapeCd <= 0) {
        this.scrapeCd = 1.2;
        this.damage(3 + this.kn * 0.9, 'ground');
        G.hud.feed('COLLISION — HULL DAMAGE!', 'bad');
        this.setTransient(4000);
      }
      this.speed *= -0.2;
    }
    const ground = heightAt(this.pos.x, this.pos.z);
    if (this.pos.y < ground + this.radius + 1.5) {
      this.pos.y = ground + this.radius + 1.5;
      this.trueDepth = -this.pos.y;
      if (this.vz > 1.5 && this.scrapeCd <= 0) { this.scrapeCd = 1; this.damage(2 + this.vz * 2, 'ground'); }
      this.vz = Math.min(this.vz, 0);
      if (this.orderedDepth > this.trueDepth) this.orderedDepth = this.trueDepth;
    }
    const cx = this.pos.x - MS.center.x, cz = this.pos.z - MS.center.z;
    const r = Math.hypot(cx, cz);
    this.outside = r > MS.radius;
    if (r > MS.radius + 300) { const s = (MS.radius + 300) / r; this.pos.x = MS.center.x + cx * s; this.pos.z = MS.center.z + cz * s; }
    this.vel.copy(this.forward).multiplyScalar(this.speed);

    // ---- pressure hull ----
    if (this.depth > c.test) {
      const over = (this.depth - c.test) / (c.crush - c.test);
      this.creakT -= dt;
      if (this.creakT <= 0) { G.audio.creak(); this.creakT = rand(1.2, 2.6) / (1 + over * 2); this.setTransient(900); }
      this.hpLoss(dt * (this.depth > c.crush ? 25 : over * 1.5));
    }

    // ---- towed array ----
    if (this.towed === 'deploying' || this.towed === 'retracting') {
      this.towedT += dt;
      if (this.towedT > 14) {
        this.towed = this.towed === 'deploying' ? 'deployed' : 'stowed';
        G.hud.feed(this.towed === 'deployed' ? 'TOWED ARRAY STREAMED' : 'TOWED ARRAY RETRIEVED', 'good');
      }
    }
    if (this.towed === 'deployed' && kn > 18) {
      this.towed = 'stowed';
      this.towedLost = true;
      G.hud.feed('TOWED ARRAY PARTED — TOO FAST!', 'bad');
    }

    // ---- weapons upkeep ----
    const tube = this.tubes.find((t) => !t.loaded);
    if (tube && this.reserve > 0) {
      tube.t += dt;
      if (tube.t >= c.reload) { tube.loaded = true; tube.t = 0; this.reserve--; }
    }
    this.nmCd = Math.max(0, this.nmCd - dt);
    this.pingCd = Math.max(0, this.pingCd - dt);
    this.mastT = Math.max(0, this.mastT - dt);

    // ---- radiated noise (in "detection metres" for a quiet listener with sensitivity 1) ----
    this.transient = Math.max(0, this.transient - dt * 900);
    let n = c.base + c.k * kn * kn;
    const cav = 11 + this.depth * 0.055;
    this.cavitating = kn > cav;
    if (this.cavitating) n += 3500 + (kn - cav) * 300;
    if (this.snorkel) n += 3200;
    if (Math.abs(this.vz) > 2.2) n += 600; // hull popping
    if (this.blowing) n += 6000;
    if (this.turning) n += 400; // knuckle
    this.noise = n + this.transient;

    // ---- visuals ----
    this.pos.y = -this.trueDepth + (this.depth < 4 ? Math.sin(G.time * 0.9) * 0.25 : 0);
    const ud = this.mesh.userData;
    this.mesh.rotation.set(clamp(this.vz * 0.05, -0.3, 0.3), this.yaw, -turnIn * 0.08 * Math.min(1, kn / 15));
    ud.prop.rotation.z += this.speed * dt * 1.5;
    const mastLen = 2 - (-this.trueDepth + ud.mastBase);
    ud.mast.visible = (this.scopeUp || this.snorkel || this.mastT > 0) && mastLen > 0.2 && mastLen < 22;
    if (ud.mast.visible) ud.mast.scale.y = mastLen;
    ud.array.visible = this.towed === 'deployed';
    if (ud.array.visible) {
      const pts = ud.array.geometry.attributes.position;
      pts.setXYZ(1, Math.sin(G.time * 0.3) * 3, 2, -260);
      pts.needsUpdate = true;
    }
    this.wakeAcc += kn * dt * 0.25 + (this.cavitating ? dt * 10 : 0);
    while (this.wakeAcc >= 1) {
      this.wakeAcc -= 1;
      const sx = this.pos.x - this.forward.x * this.L * 0.5, sz = this.pos.z - this.forward.z * this.L * 0.5;
      G.fx.bubbles.emit(sx + rand(-1, 1), this.pos.y + rand(-1, 1), sz + rand(-1, 1), rand(-0.5, 0.5), rand(0.2, 1), rand(-0.5, 0.5), rand(1.2, 2.5), this.cavitating ? rand(0.6, 1.4) : rand(0.3, 0.7));
      if (this.depth < 4) G.fx.foam.emit(sx, 0.3, sz, rand(-1, 1), 0, rand(-1, 1), rand(4, 8), rand(2, 4));
    }
    if (this.snorkel && Math.random() < dt * 8) {
      const mx = this.pos.x + this.forward.x * ud.sailZ, mz = this.pos.z + this.forward.z * ud.sailZ;
      G.fx.smoke.emit(mx, 2, mz, rand(-0.5, 0.5), rand(1, 2), rand(-0.5, 0.5), rand(2, 4), rand(1.5, 3));
      G.fx.foam.emit(mx, 0.3, mz, rand(-0.5, 0.5), 0, rand(-0.5, 0.5), rand(2, 4), rand(1, 2));
    }
  }

  hpLoss(x) {
    if (!this.alive) return;
    this.hp -= x;
    if (this.hp <= 0) { this.hp = 0; this.alive = false; G.onPlayerDeath(this.depth > this.c.crush ? 'crush' : 'hull'); }
  }

  damage(amount, cause = 'blast') {
    if (!this.alive || G.state !== 'playing') return;
    this.hp -= amount;
    G.hud.damageFlash(amount);
    G.shake += amount * 0.04;
    G.audio.clang(Math.min(1, 0.3 + amount / 30));
    if (MS.interrupt) MS.interrupt('damage');
    MS.dangerT = Math.max(MS.dangerT, 20);
    if (this.hp <= 0) { this.hp = 0; this.alive = false; G.onPlayerDeath(cause); return; }
    if (amount > 15) setTimeout(() => G.audio.creak(), 400);
  }

  loadedTubes() { return this.tubes.filter((t) => t.loaded).length; }
  takeTube() {
    const t = this.tubes.find((x) => x.loaded);
    if (!t) return false;
    t.loaded = false; t.t = 0;
    return true;
  }
}
