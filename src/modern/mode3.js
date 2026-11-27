// "Silent War" (post-WWII) mode controller.
import * as THREE from 'three';
import { G } from '../state.js';
import { MS, KN } from './mstate.js';
import { heightAt, getProfile, iceDraft, ICE, balticCoastZ } from '../world.js';
import { ModernBoat, ORDERS, PERI } from './boat.js';
import {
  AISub, Civilian, ShadowTanker, Mothership, Cutter, Frigate, MPA, MTorpedo, OwnUUV, Missile, Unit,
  buildInfra, buildWindFarm, updateInfra, infraIntegrity, layerFactor, selfF, yawTo, hdist, distToLine,
} from './units.js';
import { Decoy, Wreck, rand, clamp, angleWrap } from '../entities.js';
import { MODERN_MISSIONS } from './missions3.js';
import { HUD3, contactName } from './hud3.js';

export { MODERN_MISSIONS };
const BEST = (id) => `deepstrike_modern_${id}`;
export const getModernBest = (id) => Number(localStorage.getItem(BEST(id))) || 0;
const _v = new THREE.Vector3(), _d = new THREE.Vector3(), _look = new THREE.Vector3();
const camLook = new THREE.Vector3();
const LISTS = () => [G.enemies, G.torpedoes, G.decoys, G.wrecks, MS.charges, MS.buoys, MS.missiles];
const deg = (yaw) => Math.round(((((-yaw * 180) / Math.PI) % 360) + 360) % 360);
const fmtB = (y) => `${String(deg(y)).padStart(3, '0')}°`;

let hud3 = null, ui = null, sensT = 0, msgT = {}, infraMeshes = [], turbineMeshes = [], ambT = 0;

/** Run fn after `delay` seconds of GAME time (respects pause, time compression and mission restarts). */
function later(delay, fn) { MS.events.push({ t: MS.clock + delay, fn }); }
function runEvents() {
  for (let i = MS.events.length - 1; i >= 0; i--) if (MS.clock >= MS.events[i].t) { const e = MS.events.splice(i, 1)[0]; e.fn(); }
}

function once(key, gap) {
  if (MS.clock - (msgT[key] ?? -1e9) < gap) return false;
  msgT[key] = MS.clock;
  return true;
}

// ======================================================================
// Simple whale (biologic contact)
// ======================================================================
class Whale extends Unit {
  constructor(pos) {
    const g = new THREE.Group();
    g.rotation.order = 'YXZ';
    const mat = new THREE.MeshStandardMaterial({ color: 0x2a3036, roughness: 0.9 });
    const b = new THREE.Mesh(new THREE.CapsuleGeometry(2.2, 11, 6, 12).rotateX(Math.PI / 2), mat);
    g.add(b);
    const fl = new THREE.Mesh(new THREE.BoxGeometry(7, 0.3, 2), mat);
    fl.position.z = -8;
    g.add(fl);
    super(g, { type: 'whale', cat: 'bio', label: 'BOWHEAD WHALE (BIOLOGIC)', catLabel: 'BIOLOGIC?', civilian: true, noiseBase: 600, noiseK: 30, L: 16, B: 4.4, H: 4.4, yaw: rand(0, 6.28), turnRate: 0.08 });
    this.pos.copy(pos);
    this.fluke = fl;
    this.singT = rand(10, 60);
    this.speed = 1.5;
  }
  update(dt) {
    if (Math.random() < dt * 0.03) this.tYaw = this.yaw + rand(-1.2, 1.2);
    const dx = this.pos.x - MS.center.x, dz = this.pos.z - MS.center.z;
    if (Math.hypot(dx, dz) > MS.radius - 500) this.tYaw = Math.atan2(-dx, -dz);
    this.tSpeed = 1.6;
    this.singT -= dt;
    if (this.singT <= 0) {
      this.singT = rand(40, 90);
      this.transient = 3500;
      if (G.player.pos.distanceTo(this.pos) < 5000) G.audio.whale(clamp(1 - G.player.pos.distanceTo(this.pos) / 5000, 0.1, 1));
    }
    this.steer(dt);
    const ice = getProfile() === 'arctic' ? iceDraft(this.pos.x, this.pos.z) : 0;
    this.pos.y = -Math.max(ice + 15, 40 + Math.sin(MS.clock * 0.02 + this.phase) * 20);
    this.fluke.rotation.x = Math.sin(G.time * 1.4 + this.phase) * 0.35;
    this.mesh.rotation.y = this.yaw;
  }
}

// ======================================================================
// Mission setup
// ======================================================================
function routeAround(cx, cz, r, n, jitter = 0.3) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand(-jitter, jitter);
    out.push(new THREE.Vector3(cx + Math.cos(a) * r, 0, cz + Math.sin(a) * r));
  }
  return out;
}

function setupArctic() {
  const P = ICE.polynya;
  const ssbn = new AISub('ssbn', new THREE.Vector3(P.x + 1800, -170, P.z + 900), Math.PI, 'ssbn', { route: routeAround(P.x, P.z, 2100, 6), patrolKn: 5, depth: 170 });
  const esc = new AISub('ssn', new THREE.Vector3(P.x + 600, -230, P.z - 1600), 0, 'escort', { guard: ssbn, orbit: 1700, patrolKn: 6, depth: 230 });
  G.enemies.push(ssbn, esc);
  for (let i = 0; i < 3; i++) G.enemies.push(new Whale(new THREE.Vector3(rand(-3000, 4000), -50, rand(-3000, 4000))));
  MS.ssbn = ssbn;
  MS.intel = { x: ssbn.pos.x + rand(-900, 900), z: ssbn.pos.z + rand(-900, 900), r: 2000, label: 'SOSUS CUE' };
  MS.launchPos = new THREE.Vector3(P.x, -30, P.z);
  MS.trailT = 0;
  MS.objectives = [
    { id: 'find', text: 'Find and classify the SSBN (SOSUS cue)' },
    { id: 'trail', text: 'Trail it undetected: 0:00 / 5:00' },
  ];
  MS.phase = 'search';
  return { pos: new THREE.Vector3(-1200, -150, -2600), yaw: Math.atan2(P.x + 1200, P.z + 2600) };
}

function setupDeterrent() {
  MS.launchBox = { x: 3200, z: 3300, r: 800 };
  const hunter = new AISub('ssn', new THREE.Vector3(500, -160, 600), 2.3, 'hunter', { route: [new THREE.Vector3(-2500, 0, 2600), new THREE.Vector3(2600, 0, -1800), new THREE.Vector3(3800, 0, 1200), new THREE.Vector3(-800, 0, 3800)], patrolKn: 7, depth: 160 });
  const fr = new Frigate(new THREE.Vector3(1500, 0, 2600), 0, routeAround(1800, 2200, 2200, 5));
  G.enemies.push(hunter, fr);
  for (let i = 0; i < 2; i++) G.enemies.push(new Civilian('cargo', new THREE.Vector3(rand(-5000, -3000), 0, rand(-2000, 3000)), Math.PI / 2, [new THREE.Vector3(6000, 0, rand(-3000, 4000))]));
  G.enemies.push(new Whale(new THREE.Vector3(-1500, -50, 0)));
  MS.objectives = [
    { id: 'box', text: 'Reach the launch box undetected' },
    { id: 'launch', text: 'Hold ≤ 45 m, ≤ 3 kn, press L: launch 4 missiles' },
    { id: 'escape', text: 'Escape: get 3 km from the launch point' },
  ];
  MS.phase = 'transit';
  MS.mpaT = 110;
  return { pos: new THREE.Vector3(-4600, -140, -3600), yaw: Math.atan2(3200 + 4600, 3300 + 3600) };
}

function setupBaltic(ghost) {
  MS.infra = buildInfra([
    { kind: 'data', name: 'DATA CABLE', from: new THREE.Vector3(-4300, 0, -1250), to: new THREE.Vector3(4300, 0, -900), segs: 12 },
    { kind: 'gas', name: 'GAS PIPELINE', from: new THREE.Vector3(-4300, 0, 2300), to: new THREE.Vector3(4300, 0, -2500), segs: 12 },
    { kind: 'power', name: 'POWER CABLE', from: new THREE.Vector3(2000, 0, 900), to: new THREE.Vector3(1900, 0, 3400), segs: 6 },
  ]);
  MS.turbines = buildWindFarm(2000, 200, 4, 3, 420);
  MS.obstacles = MS.turbines.map((t) => ({ x: t.x, z: t.z, r: 4 }));
  MS.harbor = new THREE.Vector3(600, 0, 1500); // coast guard patrol station
  MS.uuvFree = true;
  MS.ownUUV = new OwnUUV();
  MS.dasAlerts = [];
  for (let i = 0; i < 3; i++) G.enemies.push(new Civilian('trawler', new THREE.Vector3(rand(-3500, 3500), 0, rand(-2500, 2500)), rand(0, 6.28)));
  G.enemies.push(new Civilian('liner', new THREE.Vector3(-4400, 0, 2900), Math.PI / 2, [new THREE.Vector3(4400, 0, 2200), new THREE.Vector3(-4400, 0, 2900)]));
  if (!ghost) {
    const ms = new Mothership(new THREE.Vector3(-2600, 0, 1300), 0.5, new THREE.Vector3(-2400, 0, 1100), { uuvs: 5 });
    G.enemies.push(ms);
    MS.mother = ms;
    MS.schedule = [40, 220, 400, 580, 750];
    G.enemies.push(new Civilian('cargo', new THREE.Vector3(4400, 0, -3200), -Math.PI / 2, [new THREE.Vector3(-4400, 0, -2000), new THREE.Vector3(4400, 0, -3200)]));
    MS.tankerT = 20;
    MS.objectives = [
      { id: 'infra', text: 'Infrastructure integrity ≥ 60%' },
      { id: 'tanker', text: 'Stop the shadow-fleet tanker (photo + report)' },
      { id: 'mother', text: 'Expose the research vessel (photo + report)' },
    ];
    return { pos: new THREE.Vector3(-300, -40, -300), yaw: -Math.PI / 2 };
  }
  const ms = new Mothership(new THREE.Vector3(700, 0, -1500), 2.2, new THREE.Vector3(900, 0, -1300), { uuvs: 7, label: 'R/V "AKADEMIK SHIRAN" (MOTHERSHIP)' });
  G.enemies.push(ms);
  MS.mother = ms;
  const guard = new AISub('aip', new THREE.Vector3(1300, -60, -800), 0, 'guard', { guard: ms, orbit: 900, patrolKn: 5, depth: 62 });
  G.enemies.push(guard);
  MS.guard = guard;
  MS.schedule = [30, 160, 290, 420, 560, 700, 840];
  MS.objectives = [
    { id: 'mother', text: 'Get the mothership detained (photo + report)' },
    { id: 'guard', text: 'Sink the hostile submarine (after weapons release)' },
    { id: 'infra', text: 'Infrastructure integrity ≥ 50%' },
  ];
  return { pos: new THREE.Vector3(-3200, -45, 600), yaw: Math.PI / 2 + 0.3 };
}

// ======================================================================
// Callbacks
// ======================================================================
function hostile(e) { return e.alive && !e.civilian && !e.friendly && e.cat !== 'bio'; }

function installCallbacks() {
  MS.interrupt = (why) => {
    if (MS.timeScale > 1) { MS.timeScale = 1; G.hud.feed(`TIME COMPRESSION OFF${why ? ` — ${why}` : ''}`, 'gold'); }
  };
  MS.onHostileAct = (u) => {
    if (!u || u.weaponsFree || u.cat === 'air') { if (u && u.cat === 'air' && u.ship) u.ship.weaponsFree = true; return; }
    if (u.civilian) return;
    u.weaponsFree = true;
    G.hud.feed(`HOSTILE ACT — WEAPONS FREE ON ${u.sierra ? 'S' + u.sierra : u.label}`, 'gold');
  };
  MS.reportDatum = (pos, by) => {
    MS.datum = { pos: pos.clone(), t: MS.clock };
    for (const e of G.enemies) {
      if (!hostile(e) || e === by || !e.sens) continue;
      if (e.aware < 0.45) { e.aware = 0.45; e.setTrack(pos, 350); }
    }
    if (once('datum', 30)) G.hud.feed('ENEMY IS VECTORING UNITS TO OUR POSITION', 'bad');
  };
  MS.alert = (kind, o) => {
    const S = G.player;
    const brg = o && o.pos ? fmtB(yawTo(S.pos, o.pos)) : '';
    switch (kind) {
      case 'counter':
        if (o.cat === 'bio' || o.civilian) break;
        MS.stats.counter++;
        if (once('counter' + o.sierra, 20)) { G.hud.feed(`COUNTER-DETECTED BY ${o.sierra ? contactName(o) : o.label}!`, 'bad'); G.audio.alarm(); }
        MS.interrupt('counter-detected');
        MS.dangerT = 40;
        break;
      case 'ivan':
        if (once('ivan' + o.sierra, 30)) { G.hud.feed(`S${o.sierra} IS TURNING — CRAZY IVAN! ALL STOP!`, 'bad'); G.audio.alarm(); }
        MS.interrupt('Crazy Ivan');
        MS.dangerT = 30;
        break;
      case 'bolt':
        if (o.det > 0.2) G.hud.feed(`S${o.sierra} SPRINTING AWAY — WE'VE BEEN HEARD!`, 'bad');
        break;
      case 'ping':
        if (once('ping' + (o.sierra || o.type), 8)) G.hud.feed(`ACTIVE SONAR — ${o.sierra ? 'S' + o.sierra : o.label} BEARING ${brg}`, 'bad');
        MS.interrupt('active sonar');
        MS.dangerT = Math.max(MS.dangerT, 20);
        break;
      case 'helo': G.hud.feed('HELICOPTER LAUNCHED — EXPECT DIPPING SONAR', 'bad'); break;
      case 'snort': G.hud.feed('DIESEL NOISE — A CONVENTIONAL SUB IS SNORKELLING! NOW IS YOUR CHANCE', 'gold'); MS.interrupt('snorkel'); break;
      case 'buoy':
        if (once('buoy', 6)) G.hud.feed(`SONOBUOY SPLASH BEARING ${brg} — STAY CLEAR, STAY QUIET`, 'bad');
        MS.interrupt('sonobuoys');
        MS.dangerT = Math.max(MS.dangerT, 15);
        break;
      case 'lwt':
        G.hud.feed(`TORPEDO IN THE WATER! ${o.label} DROP BEARING ${brg}`, 'bad');
        G.audio.klaxon();
        MS.interrupt('torpedo');
        MS.dangerT = 60;
        break;
      case 'acquired':
        if (once('acq', 10)) { G.hud.feed('ENEMY TORPEDO HAS ACQUIRED US — DECOY (Q) AND TURN AWAY!', 'bad'); G.audio.alarm(); }
        break;
      case 'decoyed': if (once('decoyed', 5)) G.hud.feed('ENEMY TORPEDO SEDUCED BY DECOY!', 'good'); break;
      case 'das':
        MS.dasAlerts.push({ pos: o.pos, t: MS.clock });
        G.hud.feed(`CABLE OPERATOR: ACOUSTIC ANOMALY ON ${o.line.name} — BEARING ${brg}`, 'gold');
        G.audio.beep(1200, 0.12, 0.2);
        MS.interrupt('DAS alert');
        break;
      case 'planted':
        if (o.det > 0.3 || o.dasDone) G.hud.feed(`DRONE S${o.sierra || '?'} HAS PLANTED A CHARGE ON ${o.targetSeg.line.name}!`, 'bad');
        else if (once('planted', 30)) G.hud.feed('OPERATOR: TAMPERING SUSPECTED — CHECK THE PLOT', 'bad');
        MS.interrupt('charge');
        break;
      case 'disarmed': G.hud.feed('CHARGE DISARMED!', 'good'); G.score += 800; MS.stats.disarmed++; G.audio.pickup(); break;
      case 'detonated': G.hud.feed(`EXPLOSION ON ${o.seg.line.name}!`, 'bad'); MS.interrupt('explosion'); break;
      case 'infra': {
        const s = o.seg;
        G.hud.feed(`${s.line.name} SEGMENT ${s.i + 1} SEVERED${o.cause === 'anchor' ? ' — ANCHOR DRAG!' : ''}`, 'bad');
        if (o.cause === 'anchor') { MS.dasAlerts.push({ pos: s.mid.clone(), t: MS.clock }); MS.flags.cableCut = true; }
        MS.interrupt('infrastructure');
        break;
      }
      case 'infraHit':
        if (o.cause === 'anchor' && once('anchorHit', 20)) { G.hud.feed(`CABLE OPERATOR: ${o.seg.line.name} SIGNAL DEGRADING — SOMETHING IS DRAGGING!`, 'gold'); MS.dasAlerts.push({ pos: o.seg.mid.clone(), t: MS.clock }); MS.interrupt('cable'); }
        break;
      case 'detained':
        G.hud.feed(`${o.label} DETAINED BY THE COAST GUARD`, 'good');
        G.hud.banner('DETAINED', o.label, 3);
        G.audio.fanfare();
        G.score += 2500;
        o.anchorDown = false;
        break;
      case 'uuvlost': G.hud.feed(o.why === 'battery' ? 'DRONE BATTERY EXHAUSTED — LOST' : 'DRONE DESTROYED', 'bad'); if (MS.view === 'uuv') MS.view = 'ext'; break;
      case 'uuvdock': G.hud.feed('DRONE RECOVERED', 'good'); if (MS.view === 'uuv') MS.view = 'ext'; break;
      default: break;
    }
  };
  MS.onKilled = (e, src) => {
    if (MS.sel === e) MS.sel = null;
    if (src !== 'player' && src !== 'net') return;
    if (!e.weaponsFree) {
      MS.roeViolation = e;
      return;
    }
    const pts = e.score || 500;
    G.score += pts;
    MS.stats.kills++;
    G.hud.feed(`${src === 'net' ? 'NETTED' : 'DESTROYED'}: ${contactName(e)} +${pts}`, 'gold');
    if (e.cat === 'sub') G.hud.banner('TARGET DESTROYED', contactName(e), 3);
    if (src === 'net' && e.mother) addEvidence('drone', e.mother, 'CAPTURED DRONE', null);
  };
  G.blast = (pos, radius, maxDmg, exclude, src) => {
    const S = G.player;
    if (S.alive && S !== exclude) {
      const d = Math.max(0, pos.distanceTo(S.pos) - S.radius);
      if (d < radius) S.damage(maxDmg * (1 - d / radius), 'blast');
    }
    if (MS.ownUUV && MS.ownUUV.out && pos.distanceTo(MS.ownUUV.pos) < radius * 0.6) MS.ownUUV.lost('destroyed');
  };
  G.onEnemyKilled = () => {};
  G.onPlayerDeath = (cause) => {
    const S = G.player;
    G.state = 'dying';
    MS.dyingT = 4.5;
    MS.view = 'ext';
    MS.deathCause = cause;
    G.fx.explosion(S.pos, 2.2);
    G.audio.explosion(1, true);
    G.audio.silenceLoops();
    G.shake += 3;
    G.wrecks.push(new Wreck(S.mesh, true));
    G.hud.banner(cause === 'crush' ? 'HULL IMPLODED' : 'BOAT LOST', '', 4);
  };
}

// ======================================================================
// Player sensors: passive TMA, active ping, visual (periscope), drone sonar & camera
// ======================================================================
function playerSensors(dt) {
  const S = G.player, U = MS.ownUUV;
  const towed = S.towed === 'deployed' && S.kn <= 15;
  const sens = S.c.sens * selfF(S.kn) * (towed ? 1.8 : 1) * MS.ambient;
  const look = (S.scopeUp || S.depth < 3) && !(getProfile() === 'arctic' && iceDraft(S.pos.x, S.pos.z) > 0);
  const night = MS.mission.env.includes('night');
  const visR = night ? 3200 : getProfile() === 'baltic' ? 6500 : 8000;
  for (const e of G.enemies) {
    if (!e.alive) continue;
    if (e.cat === 'air') {
      const d = e.pos.distanceTo(S.pos);
      const seen = (look && d < visR * 1.3) || (S.depth < 70 && hdist(e.pos, S.pos) < (e.type === 'helo' ? 2500 : 1800));
      if (seen && !e.known) { e.known = true; G.hud.feed(`${e.label} ${look ? 'SIGHTED' : 'OVERHEAD'} — BEARING ${fmtB(yawTo(S.pos, e.pos))}`, 'bad'); MS.interrupt('aircraft'); }
      if (!seen && e.known && d > 9000) e.known = false;
      continue;
    }
    if (e.friendly) continue;
    const d = e.pos.distanceTo(S.pos);
    let R = e.noise * sens * layerFactor(e.pos.y, S.pos.y);
    const rel = angleWrap(yawTo(S.pos, e.pos) - S.yaw);
    if (!towed && Math.abs(rel) > 2.62) R *= 0.12;
    let q = d < R ? 1 - d / R : 0;
    if (U && U.out) {
      const du = e.pos.distanceTo(U.pos);
      const Ru = e.noise * 1.25 * selfF(U.speed * KN) * layerFactor(e.pos.y, U.pos.y) * MS.ambient;
      if (du < Ru) q = Math.max(q, 1 - du / Ru);
      if (du < 90) { q = 1; e.det = Math.max(e.det, 0.95); e.cam = true; } else e.cam = false;
    }
    const vis = look && e.cat === 'surface' && hdist(e.pos, S.pos) < visR;
    e.visual = vis;
    e.held = q > 0 || vis;
    if (vis) e.det = Math.min(1, e.det + dt * 0.25 + 0.02);
    else if (q > 0) e.det = Math.min(1, e.det + dt * 0.11 * (0.25 + q));
    else e.det = Math.max(0, e.det - dt * 0.012);
    if (e.held && e.det > 0.12 && !e.sierra) {
      e.sierra = MS.sierra++;
      G.hud.feed(`NEW CONTACT S${e.sierra} BEARING ${fmtB(yawTo(S.pos, e.pos))}`, 'kill');
      if (!MS.sel) MS.sel = e;
      if (hostile(e)) MS.interrupt('new contact');
    }
    if (e.sierra && e.det >= 0.55 && !e.classified) {
      e.classified = true;
      G.hud.feed(`S${e.sierra} CLASSIFIED: ${e.label}`, e.civilian ? 'kill' : 'gold');
      G.score += e.civilian ? 50 : 300;
      MS.stats.classified++;
    }
    if (e.held) {
      e.lastHeld = MS.clock;
      // TMA: bearing is exact, range (and depth) converge as the solution improves
      e.estT -= dt;
      if (e.estT <= 0 && e.det < 0.6) { e.estT = 25; e.errK = rand(-1, 1); }
      const k = vis || e.cam ? 0 : e.errK * (1 - e.det) * 0.6;
      const b = yawTo(S.pos, e.pos), hd = hdist(S.pos, e.pos) * (1 + k);
      e.est.set(S.pos.x + Math.sin(b) * hd, e.pos.y, S.pos.z + Math.cos(b) * hd);
      e.estDepth = e.cat === 'surface' ? e.H * 0.4 : Math.max(5, e.depth * (1 + k * 0.5));
    }
  }
  // the enemy may spot raised masts / snorkel
  if (S.depth <= PERI + 2 && (S.scopeUp || S.mastT > 0 || S.snorkel)) {
    const mR = (night ? 700 : 1700) * (S.snorkel ? 2 : 1) * (S.scopeUp && MS.zoom ? 1 : 1);
    for (const e of G.enemies) {
      if (!hostile(e) && e.type !== 'research') continue;
      if (e.cat !== 'surface' && e.cat !== 'air') continue;
      if (hdist(e.pos, S.pos) < mR * (e.cat === 'air' ? 1.6 : 1)) {
        if (e.type === 'research' && MS.guard) { MS.guard.aware = Math.min(1.2, MS.guard.aware + dt * 0.2); MS.guard.setTrack(S.pos, 150); if (once('spotted', 15)) G.hud.feed('MOTHERSHIP LOOKOUTS SPOTTED OUR MAST!', 'bad'); }
        else if (e.sens || e.cat === 'air') {
          e.aware = Math.min(1.2, (e.aware || 0) + dt * 0.5);
          if (e.setTrack) e.setTrack(S.pos, 80);
          if (e.cat === 'air' && e.aware >= 1) MS.reportDatum(S.pos, e);
          if (once('spotted', 15)) G.hud.feed(`${e.label} SPOTTED OUR MAST!`, 'bad');
        }
      }
    }
  }
}

function contactsForTab() {
  return G.enemies.filter((e) => e.alive && e.sierra && (e.held || MS.clock - (e.lastHeld || 0) < 60));
}

function cycleContact() {
  const list = contactsForTab().sort((a, b) => a.sierra - b.sierra);
  if (!list.length) { MS.sel = null; G.hud.feed('NO CONTACTS HELD', 'bad'); return; }
  const i = list.indexOf(MS.sel);
  MS.sel = list[(i + 1) % list.length];
  G.audio.lockTone();
}

// ======================================================================
// Player actions
// ======================================================================
function fireTorpedo() {
  const S = G.player;
  if (!S.alive) return;
  const C = MS.sel && MS.sel.alive && MS.sel.sierra ? MS.sel : null;
  if (C && !C.weaponsFree) {
    G.hud.feed(`WEAPONS HOLD — ${C.civilian ? 'CIVILIAN VESSEL' : C.friendly ? 'FRIENDLY' : `S${C.sierra} NOT CLEARED BY ROE`}`, 'bad');
    G.audio.beep(220, 0.12, 0.1);
    return;
  }
  if (C && C.det < 0.2) { G.hud.feed('SOLUTION TOO WEAK — KEEP LISTENING', 'bad'); return; }
  if (!S.takeTube()) { G.hud.feed(S.reserve ? 'TUBES RELOADING' : 'NO TORPEDOES LEFT', 'bad'); return; }
  const aim = C ? C.est.clone() : _v.set(S.pos.x + Math.sin(MS.aimYaw) * 5000, S.pos.y, S.pos.z + Math.cos(MS.aimYaw) * 5000).clone();
  const p = S.pos.clone().addScaledVector(S.forward, S.L * 0.5 + 2);
  const d = hdist(p, aim);
  const t = new MTorpedo('player', p, S.yaw, { heavy: true, aim, aimDepth: C ? C.estDepth : S.depth, target: C, enable: Math.max(700, d - 1600), shooter: S });
  G.torpedoes.push(t);
  S.setTransient(6500);
  G.audio.launch(1);
  G.shake += 0.3;
  MS.stats.fired++;
  G.hud.feed(`TORPEDO AWAY${C ? ` — S${C.sierra}, WIRE-GUIDED` : ' — SNAPSHOT DOWN THE BEARING'}`, 'gold');
}

function activePing() {
  const S = G.player;
  if (S.pingCd > 0) return;
  S.pingCd = 25;
  S.setTransient(14000);
  G.audio.ping(1);
  G.fx.pingWave(S.pos);
  let n = 0;
  for (const e of G.enemies) {
    if (!e.alive || e.cat === 'air' || e.friendly) continue;
    const d = e.pos.distanceTo(S.pos);
    if (d < 8000 * layerFactor(e.pos.y, S.pos.y)) {
      e.det = Math.max(e.det, 0.9);
      e.held = true;
      if (!e.sierra) e.sierra = MS.sierra++;
      e.errK *= 0.1;
      e.est.copy(e.pos);
      e.estDepth = e.cat === 'surface' ? 2 : e.depth;
      n++;
    }
    if (e.sens && d < 16000) { e.aware = Math.max(e.aware, 1.05); e.setTrack(S.pos, 120); }
  }
  G.hud.feed(`ACTIVE PING — ${n} CONTACT${n === 1 ? '' : 'S'} LOCALISED. EVERYONE HEARD THAT!`, 'gold');
}

function dropDecoy() {
  const S = G.player;
  if (S.nm <= 0 || S.nmCd > 0) return;
  S.nm--; S.nmCd = 4;
  const d = new Decoy('player', S.pos.clone().addScaledVector(S.forward, -S.L * 0.6), S.forward.clone().multiplyScalar(-1.5));
  d.life = 35;
  G.decoys.push(d);
  G.audio.decoy();
  G.hud.feed('DECOY LAUNCHED', 'gold');
}

function addEvidence(kind, target, label, img) {
  if (MS.evidence.some((e) => e.kind === kind && e.target === target)) return false;
  const ev = { kind, target, label, img: img || placeholderImg(label), reported: false, t: MS.clock };
  MS.evidence.push(ev);
  hud3.addEvidence(ev);
  G.score += 600;
  G.hud.feed(`EVIDENCE: ${label} — TRANSMIT IT (H) AT PERISCOPE DEPTH`, 'gold');
  return true;
}

function placeholderImg(label) {
  const c = document.createElement('canvas');
  c.width = 160; c.height = 90;
  const g = c.getContext('2d');
  g.fillStyle = '#123'; g.fillRect(0, 0, 160, 90);
  g.fillStyle = '#ffc23a'; g.font = '10px monospace'; g.fillText(label.slice(0, 26), 6, 48);
  return c.toDataURL();
}

function takePhoto() {
  const S = G.player, U = MS.ownUUV;
  if (MS.view !== 'scope' && MS.view !== 'uuv') { G.hud.feed('PHOTOS: USE THE PERISCOPE (V) OR THE DRONE CAMERA (U)', 'bad'); return; }
  const cam = G.camera;
  cam.getWorldDirection(_d);
  const half = THREE.MathUtils.degToRad(cam.fov / 2) * Math.max(1, cam.aspect) * 0.9;
  const inView = (p, maxR) => {
    _v.subVectors(p, cam.position);
    const d = _v.length();
    return d < maxR && _v.normalize().angleTo(_d) < half;
  };
  const found = [];
  if (MS.view === 'scope') {
    const maxR = MS.zoom ? 4500 : 2200;
    for (const e of G.enemies) {
      if (!e.alive || e.cat !== 'surface') continue;
      if (e.type === 'tanker' && e.anchorDown && inView(_v.copy(e.pos).setY(5), maxR)) found.push(['anchor', e, 'TANKER DRAGGING ANCHOR']);
      if (e.type === 'research' && e.launching && inView(_v.copy(e.pos).setY(5), maxR)) found.push(['launch', e, 'RESEARCH VESSEL LAUNCHING DRONE']);
    }
  } else if (U && U.out) {
    for (const e of G.enemies) {
      if (!e.alive) continue;
      if (e.type === 'tanker' && e.anchorDown && inView(e.anchorPos, 110)) found.push(['anchor', e, 'ANCHOR CHAIN ON THE CABLE']);
      if (e.cat === 'uuv' && e.mother && inView(e.pos, 80)) found.push(['drone', e.mother, e.state === 'plant' ? 'DRONE PLANTING A CHARGE' : 'HOSTILE SEABED DRONE']);
    }
    for (const c of MS.charges) if (c.alive && inView(c.pos, 70) && MS.mother) found.push(['charge', MS.mother, 'EXPLOSIVE CHARGE ON THE SEABED']);
  }
  MS.photoReq = { found };
  G.audio.shutter();
  document.body.classList.add('flash');
  setTimeout(() => document.body.classList.remove('flash'), 120);
}

// called right after the frame is rendered so the canvas still holds the image
function afterRender() {
  if (!MS.photoReq) return;
  const req = MS.photoReq;
  MS.photoReq = null;
  let img;
  try {
    const src = G.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = 192; c.height = 108;
    c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
    img = c.toDataURL('image/jpeg', 0.7);
  } catch { img = null; }
  if (!req.found.length) { G.hud.feed('PHOTO TAKEN — NOTHING INCRIMINATING IN FRAME', 'kill'); return; }
  let any = false;
  for (const [kind, target, label] of req.found) any = addEvidence(kind, target, label, img) || any;
  if (!any) G.hud.feed('ALREADY DOCUMENTED', 'kill');
}

function transmit() {
  const S = G.player;
  if (getProfile() === 'arctic' && iceDraft(S.pos.x, S.pos.z) > 0) { G.hud.feed('CANNOT RAISE MASTS UNDER THE ICE', 'bad'); return; }
  if (S.depth > PERI + 2) { G.hud.feed(`COMMS MAST: COME TO PERISCOPE DEPTH (${PERI} m) FIRST — KEY 1`, 'bad'); return; }
  const pend = MS.evidence.filter((e) => !e.reported);
  if (!pend.length) { G.hud.feed('NOTHING NEW TO REPORT', 'kill'); return; }
  S.mastT = 18;
  G.audio.transmit();
  G.hud.feed('TRANSMITTING EVIDENCE…', 'kill');
  later(6, () => {
    if (G.state === 'over') return;
    for (const ev of pend) {
      ev.reported = true;
      if (ev.node) ev.node.classList.add('sent');
      const t = ev.target;
      if (!t || MS.reported.has(t)) continue;
      MS.reported.add(t);
      G.score += 1000;
      if (!t.detained && t.alive) {
        t.hailed = true; // VHF challenge: stop what you're doing
        G.enemies.push(new Cutter(MS.harbor.clone(), t));
        G.hud.feed(`HQ: EVIDENCE CONFIRMED — ${t.label} HAILED ON VHF, COAST GUARD DISPATCHED`, 'good');
      }
      if (MS.guard && t === MS.mother && !MS.guard.weaponsFree) {
        MS.guard.weaponsFree = true;
        G.hud.feed('HQ: HOSTILE ACT CONFIRMED — WEAPONS FREE ON THE GUARD SUBMARINE!', 'gold');
        G.hud.banner('WEAPONS FREE', 'Hostile submarine', 3);
      }
    }
  });
}

function toggleUUV() {
  const S = G.player, U = MS.ownUUV;
  if (!U) { G.hud.feed('THIS BOAT CARRIES NO DRONE', 'bad'); return; }
  if (!U.alive) { G.hud.feed('DRONE LOST', 'bad'); return; }
  if (U.out) { MS.view = MS.view === 'uuv' ? 'ext' : 'uuv'; if (MS.view === 'uuv') U.mode = 'manual'; return; }
  if (U.battery < 30) { G.hud.feed(`DRONE CHARGING — ${Math.round(U.battery)}%`, 'bad'); return; }
  if (S.kn > 8) { G.hud.feed('SLOW BELOW 8 kn TO LAUNCH THE DRONE', 'bad'); return; }
  U.launch(S);
  MS.view = 'uuv';
  S.setTransient(700);
  G.hud.feed('DRONE LAUNCHED — YOU ARE FLYING IT (U: back to the boat)', 'gold');
}

// ======================================================================
// Camera
// ======================================================================
function updateCamera(dt) {
  const S = G.player, cam = G.camera, k = G.keys;
  const iceAbove = getProfile() === 'arctic' && iceDraft(S.pos.x, S.pos.z) > 0;
  if (MS.view === 'scope' && (S.depth > PERI + 2.5 || iceAbove || !S.alive)) { MS.view = 'ext'; G.hud.feed(iceAbove ? 'ICE OVERHEAD — PERISCOPE DOWN' : 'PERISCOPE DOWN — TOO DEEP', 'bad'); }
  if (MS.view === 'uuv' && !(MS.ownUUV && MS.ownUUV.out)) MS.view = 'ext';
  let fov = 60;
  S.scopeUp = MS.view === 'scope';
  if (MS.view === 'scope') {
    const rk = MS.zoom ? 0.2 : 0.7;
    if (k.has('ArrowLeft')) MS.scopeRel += rk * dt;
    if (k.has('ArrowRight')) MS.scopeRel -= rk * dt;
    cam.position.set(S.pos.x + S.forward.x * S.mesh.userData.sailZ, 1.3 + Math.sin(G.time * 1.3) * 0.2, S.pos.z + S.forward.z * S.mesh.userData.sailZ);
    const yaw = S.yaw + MS.scopeRel;
    _look.set(cam.position.x + Math.sin(yaw) * 100, cam.position.y + Math.sin(MS.scopePitch) * 100, cam.position.z + Math.cos(yaw) * 100);
    cam.lookAt(_look);
    fov = MS.zoom ? 8 : 40;
  } else if (MS.view === 'uuv') {
    const U = MS.ownUUV;
    _d.set(U.pos.x - U.forward.x * 9, U.pos.y + 2.5, U.pos.z - U.forward.z * 9);
    cam.position.lerp(_d, 1 - Math.exp(-dt * 6));
    _look.copy(U.pos).addScaledVector(U.forward, 10);
    camLook.lerp(_look, 1 - Math.exp(-dt * 8));
    cam.lookAt(camLook);
    fov = 70;
  } else if (MS.view === 'cine' && MS.cine) {
    const c = MS.cine;
    cam.position.set(c.pos.x + 140, 25, c.pos.z + 140);
    const m = MS.missiles.find((x) => x.alive);
    _look.copy(m ? m.pos : c.pos);
    camLook.lerp(_look, 1 - Math.exp(-dt * 3));
    cam.lookAt(camLook);
    fov = 55;
  } else {
    if (k.has('ArrowLeft')) MS.cam.yaw -= 1.2 * dt;
    if (k.has('ArrowRight')) MS.cam.yaw += 1.2 * dt;
    const D = MS.cam.dist, yaw = S.yaw + Math.PI + MS.cam.yaw, pitch = MS.cam.pitch;
    _d.set(S.pos.x + Math.sin(yaw) * Math.cos(pitch) * D, S.pos.y + Math.sin(pitch) * D + 4, S.pos.z + Math.cos(yaw) * Math.cos(pitch) * D);
    cam.position.lerp(_d, 1 - Math.exp(-dt * (G.state === 'dying' ? 1 : 4)));
    cam.position.y = Math.max(cam.position.y, heightAt(cam.position.x, cam.position.z) + 3);
    if (getProfile() === 'arctic') cam.position.y = Math.min(cam.position.y, -iceDraft(cam.position.x, cam.position.z) - 1);
    if (Math.abs(cam.position.y) < 0.8) cam.position.y = cam.position.y >= 0 ? 0.8 : -0.8;
    _look.copy(S.pos).addScaledVector(S.forward, 15);
    camLook.lerp(_look, 1 - Math.exp(-dt * 6));
    cam.lookAt(camLook);
  }
  G.shake = Math.min(G.shake, 3) * Math.exp(-dt * 4);
  if (G.shake > 0.01) {
    const s = MS.view === 'scope' ? G.shake * 0.12 : G.shake;
    cam.position.x += (Math.random() - 0.5) * s;
    cam.position.y += (Math.random() - 0.5) * s;
    cam.position.z += (Math.random() - 0.5) * s;
  }
  if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 10); cam.updateProjectionMatrix(); }
  G.fx.setScale((G.renderer.getPixelRatio() * innerHeight) / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))));
  if (MS.view === 'ext' || MS.view === 'scope') {
    cam.getWorldDirection(_d);
    MS.aimYaw = Math.atan2(_d.x, _d.z);
  }
}

// ======================================================================
// Mission logic
// ======================================================================
function obj(id) { return MS.objectives.find((o) => o.id === id); }

function missionLogic(dt) {
  const S = G.player, m = MS.mission;
  MS.prompt = null;
  if (m.id === 'arctic') {
    const B = MS.ssbn;
    if (MS.phase === 'search' && B.det >= 0.55) {
      MS.phase = 'trail';
      obj('find').done = true;
      G.hud.banner('SSBN FOUND', `S${B.sierra} · get into its baffles and trail it`, 4);
      MS.intel = null;
    }
    if (MS.phase === 'trail') {
      const ok = B.alive && B.held && B.det >= 0.45 && hdist(B.pos, S.pos) < 4500 && B.aware < 1 && B.state !== 'evade';
      if (ok) MS.trailT += dt;
      if (!ok && B.alive && once('trailHint', 45)) G.hud.feed(B.state === 'evade' ? 'THE SSBN IS RUNNING — REACQUIRE QUIETLY' : 'TRAIL BROKEN — CLOSE TO < 4.5 km AND HOLD CONTACT', 'bad');
      const o = obj('trail');
      o.text = `Trail it undetected: ${Math.floor(MS.trailT / 60)}:${String(Math.floor(MS.trailT % 60)).padStart(2, '0')} / 5:00`;
      if (ok) G.score += Math.round(dt * 10);
      if (MS.trailT >= 300) {
        o.done = true;
        MS.phase = 'crisis';
        MS.launchT = 260;
        B.state = 'launch';
        B.weaponsFree = true;
        for (const e of G.enemies) if (e.cat === 'sub') { e.weaponsFree = true; if (e !== B) { e.aware = Math.max(e.aware, 0.5); e.setTrack(S.pos, 900); } }
        MS.objectives.push({ id: 'stop', text: 'FLASH: STOP THE LAUNCH — sink the SSBN' });
        G.hud.banner('FLASH TRAFFIC', 'The SSBN is heading for the polynya to launch · WEAPONS FREE', 6);
        G.audio.klaxon();
        MS.interrupt('FLASH traffic');
      }
    }
    if (MS.phase === 'crisis') {
      if (!B.alive) { obj('stop').done = true; MS.launchT = null; return endMission('success'); }
      MS.launchT -= dt;
      if (MS.launchT <= 0) {
        MS.launchT = null;
        MS.phase = 'launched';
        launchSalvo(B.pos.clone().setY(-28), 4, 4);
        obj('stop').failed = true;
        MS.endT = 14;
      }
    }
    if (MS.phase === 'launched') { MS.endT -= dt; if (MS.endT <= 0) return endMission('launched'); }
  } else if (m.id === 'deterrent') {
    MS.mpaT -= dt;
    if (MS.mpaT <= 0) {
      MS.mpaT = rand(200, 260);
      const a = rand(0, 6.28);
      const focus = MS.datum && MS.clock - MS.datum.t < 200 ? MS.datum.pos : _v.set(S.pos.x + rand(-2500, 2500), 0, S.pos.z + rand(-2500, 2500)).clone();
      G.enemies.push(new MPA(new THREE.Vector3(Math.cos(a) * 9000, 0, Math.sin(a) * 9000), focus));
      G.hud.feed('ESM: MARITIME PATROL AIRCRAFT RADAR DETECTED', 'bad');
    }
    const inBox = hdist(S.pos, MS.launchBox) < MS.launchBox.r;
    if (MS.phase === 'transit' && inBox) {
      MS.phase = 'box';
      obj('box').done = true;
      if (MS.stats.counter === 0) { G.score += 3000; G.hud.feed('ARRIVED UNDETECTED +3000', 'gold'); }
      G.hud.banner('IN THE LAUNCH BOX', 'Slow to ≤ 3 kn, ≤ 45 m, then L', 4);
    }
    if (MS.phase === 'box' || MS.phase === 'prep') {
      const steady = S.depth <= 45 && S.kn <= 3.2 && inBox;
      if (MS.phase === 'box') MS.prompt = steady ? 'READY — PRESS L TO BEGIN THE LAUNCH SEQUENCE' : `LAUNCH CONDITIONS: DEPTH ≤ 45 m (${Math.round(S.depth)}), SPEED ≤ 3 kn (${S.kn.toFixed(1)})${inBox ? '' : ', INSIDE THE BOX'}`;
      if (MS.phase === 'prep') {
        if (steady) MS.prepT -= dt;
        MS.prompt = steady ? `LAUNCH SEQUENCE — ${Math.ceil(MS.prepT)} s` : 'HOLD LAUNCH CONDITIONS! SEQUENCE PAUSED';
        if (MS.prepT <= 0) {
          MS.phase = 'firing';
          MS.salvo = { n: 0, t: 0 };
          MS.launchPoint = S.pos.clone();
        }
      }
    }
    if (MS.phase === 'firing') {
      MS.salvo.t -= dt;
      if (MS.salvo.t <= 0 && S.missiles > 0) {
        MS.salvo.t = 6;
        S.missiles--;
        const p = S.pos.clone().addScaledVector(S.forward, -4 + MS.salvo.n * 2.2);
        MS.missiles.push(new Missile(p.setY(S.pos.y + 4)));
        MS.salvo.n++;
        S.setTransient(25000);
        MS.reportDatum(S.pos, null);
        for (const e of G.enemies) if (hostile(e) && e.sens && hdist(e.pos, S.pos) < 9000) { e.aware = Math.max(e.aware, 1.05); e.setTrack(S.pos, 450); }
        if (MS.salvo.n === 1) { MS.cine = { pos: S.pos.clone() }; MS.view = 'cine'; MS.cineT = 9; }
        G.score += 1500;
      }
      if (S.missiles <= 0 && MS.salvo.t <= 0) {
        MS.phase = 'escape';
        obj('launch').done = true;
        MS.escapeT = 0;
        G.hud.banner('SALVO COMPLETE', 'Every hunter knows where you are. RUN!', 4);
      }
    }
    if (MS.cineT > 0) { MS.cineT -= dt; if (MS.cineT <= 0 && MS.view === 'cine') MS.view = 'ext'; }
    if (MS.phase === 'escape') {
      MS.escapeT += dt;
      const d = hdist(S.pos, MS.launchPoint);
      obj('escape').text = `Escape: ${(d / 1000).toFixed(1)} / 3.0 km from the launch point`;
      if (d > 3000) { obj('escape').done = true; return endMission('success'); }
    }
  } else {
    // Baltic missions
    const ms = MS.mother;
    while (MS.schedule.length && MS.clock >= MS.schedule[0]) {
      MS.schedule.shift();
      if (ms && ms.alive && !ms.detained) {
        const segs = MS.infra.flatMap((l) => l.segs).filter((s) => !s.broken && hdist(s.mid, ms.pos) < 4200 && !MS.charges.some((c) => c.alive && c.seg === s));
        if (segs.length) {
          const pref = m.id === 'ghost' ? segs.filter((s) => s.line.kind !== 'data') : segs;
          const pick = (pref.length ? pref : segs)[Math.floor(Math.random() * (pref.length || segs.length))];
          ms.requestLaunch(pick);
        }
      }
    }
    if (m.id === 'baltic' && MS.tankerT != null) {
      MS.tankerT -= dt;
      if (MS.tankerT <= 0) {
        MS.tankerT = null;
        const route = [new THREE.Vector3(2600, 0, -930), new THREE.Vector3(5200, 0, -300)];
        const t = new ShadowTanker(new THREE.Vector3(-400, 0, -1290), 1.45, route, { x: 1800, z: -1000, r: 900 });
        G.enemies.push(t);
        MS.tanker = t;
        G.hud.feed('INTEL: SANCTIONED TANKER ENTERING THE AREA FROM THE WEST — WATCH THE DATA CABLE', 'gold');
      }
    }
    if (MS.flags.anchorDropped && once('anchorDrop', 1e9)) {
      G.hud.feed('ACOUSTIC: CHAIN RATTLE — A SHIP JUST DROPPED ANCHOR NEAR THE DATA CABLE!', 'bad');
      MS.interrupt('anchor');
    }
    if (MS.tanker && obj('tanker')) {
      const o = obj('tanker');
      if (MS.tanker.detained) o.done = true;
      else if (MS.tanker.done || !MS.tanker.alive) o.failed = true;
    }
    if (ms && obj('mother') && ms.detained) obj('mother').done = true;
    if (MS.guard && obj('guard') && !MS.guard.alive && MS.guard.weaponsFree) obj('guard').done = true;
    const integ = infraIntegrity();
    const need = m.id === 'ghost' ? 0.5 : 0.6;
    const io = obj('infra');
    io.text = `Infrastructure integrity ≥ ${need * 100}%: ${Math.round(integ * 100)}%`;
    io.failed = integ < need;
    const activeThreats = MS.charges.some((c) => c.alive) || G.enemies.some((e) => e.alive && e.cat === 'uuv');
    if (m.id === 'ghost' && obj('mother').done && obj('guard').done && !activeThreats && integ >= need) { MS.endT = (MS.endT ?? 8) - dt; if (MS.endT <= 0) return endMission('success'); }
    if (m.id === 'baltic' && obj('mother').done && obj('tanker').done && !activeThreats && integ >= need) { MS.endT = (MS.endT ?? 8) - dt; if (MS.endT <= 0) return endMission('success'); }
    if (integ < need - 0.25) return endMission('infra');
    if (MS.clock >= m.duration) {
      const ok = integ >= need && (m.id === 'ghost' ? obj('mother').done : true);
      return endMission(ok ? 'success' : 'timeout');
    }
  }
}

function launchSalvo(pos, n, gap) {
  MS.cine = { pos: pos.clone() };
  MS.view = 'cine';
  MS.cineT = 10;
  for (let i = 0; i < n; i++) later(i * gap, () => MS.missiles.push(new Missile(new THREE.Vector3(pos.x + rand(-20, 20), pos.y, pos.z + rand(-20, 20)))));
}

// ======================================================================
// Step
// ======================================================================
function prune(list) {
  for (let i = list.length - 1; i >= 0; i--) {
    const o = list[i];
    if (!o.alive) {
      if (o.mesh && o.mesh.parent) o.mesh.parent.remove(o.mesh);
      if (o.mesh && o.mesh.userData && o.mesh.userData.chain) { G.scene.remove(o.mesh.userData.chain); G.scene.remove(o.mesh.userData.anchor); }
      list.splice(i, 1);
    }
  }
}

function readInput(uuv) {
  const k = G.keys;
  if (uuv) return { fwd: k.has('KeyW'), back: k.has('KeyS'), left: k.has('KeyA'), right: k.has('KeyD'), up: k.has('KeyR'), down: k.has('KeyF') };
  return { left: k.has('KeyA'), right: k.has('KeyD'), up: k.has('KeyR'), down: k.has('KeyF') };
}

function logic(dt) {
  const S = G.player;
  MS.clock += dt;
  MS.dangerT = Math.max(0, MS.dangerT - dt);
  runEvents();
  const uuvView = MS.view === 'uuv';
  if (G.state === 'playing') S.update(dt, uuvView ? {} : readInput(false));
  if (MS.ownUUV) MS.ownUUV.update(dt, uuvView ? readInput(true) : null);
  sensT -= dt;
  if (sensT <= 0) { playerSensors(0.25); sensT = 0.25; }
  for (const list of LISTS()) for (let i = 0; i < list.length; i++) if (list[i].alive) list[i].update(dt);
  updateInfra(dt);
  for (const t of MS.turbines || []) t.mesh.userData.rotor.rotation.z += dt * 1.1;
  // collisions with surface ships' hulls when shallow
  for (const e of G.enemies) {
    if (!e.alive || e.cat !== 'surface' || !S.alive) continue;
    if (S.depth < e.H / 2 + S.radius + 2 && e.hitTest(S.pos, S.radius) && once('coll' + e.sierra, 3)) {
      S.damage(e.kn > 5 ? 45 : 10, 'collision');
      G.hud.feed(`COLLISION WITH ${e.label}!`, 'bad');
      if (e.civilian) MS.stats.incidents++;
    }
  }
  for (const list of LISTS()) prune(list);
  if (MS.sel && !MS.sel.alive) MS.sel = null;
  if (MS.roeViolation) { const v = MS.roeViolation; MS.roeViolation = null; return endMission('roe', v); }
  // danger / time compression
  const threat = G.torpedoes.some((t) => t.alive && !t.isPlayer) || G.enemies.some((e) => hostile(e) && e.aware > 0.3 && e.sens);
  if (threat) MS.dangerT = Math.max(MS.dangerT, 5);
  if (MS.dangerT > 0 && MS.timeScale > 1) MS.interrupt('enemy activity');
  if (G.state === 'playing') missionLogic(dt);
  else if (G.state === 'dying') { MS.dyingT -= dt; if (MS.dyingT <= 0) endMission('lost'); }
}

function ambience(dt) {
  ambT -= dt;
  if (ambT > 0) return;
  ambT = rand(4, 12);
  if (getProfile() === 'arctic') G.audio.iceCrack(rand(0.2, 0.7));
}

function updateAudio() {
  const S = G.player, A = G.audio;
  if (!S.alive || G.state !== 'playing') { A.silenceLoops(); return; }
  const lv = Math.min(1, S.kn / S.c.flankKn);
  if (S.drive === 'reactor') { A.setEngine(0.15 + lv * 0.5, S.cavitating); A.setDrive(null, 0); }
  else { A.setEngine(0, S.cavitating); A.setDrive(S.drive === 'snorkel' ? 'diesel' : 'electric', lv); }
  let best = null, bd = 1e9, ad = 1e9;
  for (const e of G.enemies) {
    if (!e.alive) continue;
    const d = e.pos.distanceTo(S.pos);
    if (e.cat === 'air') ad = Math.min(ad, d);
    else if (e.held && e.kn > 2 && d < bd) { bd = d; best = e; }
  }
  A.setScrews(best ? clamp(1 - bd / 6000, 0, 1) ** 1.4 : 0, best ? 1 + best.kn * 0.25 : 1);
  A.setPlane(ad < 3500 ? (1 - ad / 3500) ** 2 * (S.depth > 30 ? 0.3 : 1) : 0);
}

// ======================================================================
// Debrief
// ======================================================================
function endMission(outcome, culprit) {
  if (G.state === 'over') return;
  const m = MS.mission, S = G.player;
  G.state = 'over';
  G.audio.silenceLoops();
  G.hud.show(false);
  hud3.show(false);
  if (outcome === 'success') { G.score += 5000 + Math.round(S.hp * 20); if (MS.stats.counter === 0) G.score += 4000; }
  if (outcome === 'roe') G.score = Math.round(G.score * 0.25);
  const prev = getModernBest(m.id);
  const isNew = outcome === 'success' && G.score > prev;
  if (isNew) localStorage.setItem(BEST(m.id), String(G.score));
  const titles = {
    success: 'MISSION ACCOMPLISHED', lost: 'BOAT LOST', launched: 'MISSILES LAUNCHED', roe: 'ROE VIOLATION',
    infra: 'INFRASTRUCTURE LOST', timeout: 'MISSION FAILED', ended: 'PATROL ENDED',
  };
  const subs = {
    success: `${m.name} — well done, captain.`,
    lost: MS.deathCause === 'crush' ? 'The hull imploded below crush depth.' : 'Sunk with all hands.',
    launched: 'The SSBN fired its missiles through the polynya. You were too late.',
    roe: `You fired on ${culprit ? culprit.label : 'a protected contact'}. Diplomatic catastrophe — you are relieved of command.`,
    infra: 'The seabed infrastructure has been crippled. The saboteurs won this round.',
    timeout: 'The clock ran out before the objectives were met.',
    ended: 'You ended the patrol early.',
  };
  ui.title.textContent = titles[outcome];
  ui.title.classList.toggle('red', outcome !== 'success' && outcome !== 'ended');
  ui.sub.textContent = subs[outcome];
  const done = MS.objectives.filter((o) => o.done).length;
  const stars = outcome === 'success' ? 1 + (MS.stats.counter === 0 ? 1 : 0) + (S.hp > 60 ? 1 : 0) : Math.min(1, done);
  const mins = Math.floor(MS.clock / 60), secs = Math.floor(MS.clock % 60);
  const rows = [
    ['SCORE', G.score.toLocaleString()],
    ['OBJECTIVES', `${done} / ${MS.objectives.length}`],
    ['CONTACTS CLASSIFIED', MS.stats.classified],
    ['TIMES COUNTER-DETECTED', MS.stats.counter],
    ['TORPEDOES FIRED / HITS', `${MS.stats.fired} / ${MS.stats.hits}`],
    ['ENEMY TORPEDOES OUTRUN', MS.stats.evaded],
    ['KILLS', MS.stats.kills],
  ];
  if (MS.infra.length) rows.push(['INFRASTRUCTURE', `${Math.round(infraIntegrity() * 100)}%`], ['CHARGES DISARMED', MS.stats.disarmed], ['EVIDENCE GATHERED', MS.evidence.length]);
  if (m.id === 'arctic') rows.push(['TIME IN TRAIL', `${Math.floor(MS.trailT / 60)}:${String(Math.floor(MS.trailT % 60)).padStart(2, '0')}`]);
  rows.push(['TIME ON STATION', `${mins}:${String(secs).padStart(2, '0')}`], ['RATING', '★'.repeat(stars) + '☆'.repeat(3 - stars)], ['BEST SCORE', Math.max(prev, isNew ? G.score : 0).toLocaleString()]);
  ui.stats.replaceChildren();
  for (const [k, v] of rows) {
    const a = document.createElement('div'); a.textContent = k;
    const b = document.createElement('div'); b.className = 'v'; b.textContent = String(v);
    ui.stats.append(a, b);
  }
  if (MS.evidence.length) {
    const strip = document.createElement('div');
    strip.className = 'sunklist';
    for (const ev of MS.evidence) { const i = document.createElement('img'); i.src = ev.img; i.alt = ev.label; i.title = ev.label; i.className = 'evthumb'; strip.append(i); }
    ui.stats.append(strip);
  }
  if (isNew) { const n = document.createElement('div'); n.className = 'new'; n.textContent = '★ NEW BEST SCORE ★'; ui.stats.append(n); }
  document.getElementById('restartBtn').firstChild.textContent = 'RETRY MISSION ';
  ui.over.classList.remove('hidden');
}

// ======================================================================
// Public API
// ======================================================================
export const MODERN = {
  MS,
  start(id) {
    if (!hud3) {
      hud3 = new HUD3();
      ui = { over: document.getElementById('gameover'), title: document.getElementById('goTitle'), sub: document.getElementById('goSub'), stats: document.getElementById('goStats') };
    }
    this.clear();
    const m = MODERN_MISSIONS.find((x) => x.id === id) || MODERN_MISSIONS[0];
    Object.assign(MS, {
      active: true, mission: m, clock: 0, timeScale: 1, dangerT: 0, view: 'ext', cam: { yaw: 0, pitch: 0.2, dist: 80 },
      scopeRel: 0, scopePitch: 0, zoom: false, sel: null, sierra: 1, layer: m.layer, layerF: m.layerF ?? 0.55, ambient: m.ambient,
      radius: m.radius, center: { x: 0, z: 0 }, plotRange: m.profile === 'baltic' ? 4000 : 6000, evidence: [], reported: new Set(),
      objectives: [], phase: '', infra: [], charges: [], buoys: [], missiles: [], datum: null, flags: {}, intel: null, launchBox: null,
      events: [], launchT: null, ssbn: null, mother: null, guard: null, tanker: null, ownUUV: null, obstacles: null, turbines: null, dasAlerts: [],
      schedule: [], uuvFree: false, endT: null, cine: null, cineT: 0, prompt: null, roeViolation: null, photoReq: null, buoyTrack: null, deathCause: null,
      stats: { fired: 0, hits: 0, kills: 0, classified: 0, counter: 0, evaded: 0, disarmed: 0, incidents: 0 },
    });
    msgT = {}; sensT = 0;
    G.world.setProfile(m.profile, m.env);
    G.camera.far = 9000;
    G.camera.updateProjectionMatrix();
    installCallbacks();
    let start;
    if (m.id === 'arctic') start = setupArctic();
    else if (m.id === 'deterrent') start = setupDeterrent();
    else start = setupBaltic(m.id === 'ghost');
    G.player = new ModernBoat(m.boat, start.pos, start.yaw);
    G.player.orderDepth(-start.pos.y);
    G.mode = 'modern';
    G.state = 'playing';
    G.score = 0; G.shake = 0;
    G.afterRender = afterRender;
    document.body.classList.add('modern');
    G.hud.clear();
    G.hud.show(true);
    hud3.show(true);
    hud3.reset();
    G.hud.banner(m.name, m.when, 4);
    setTimeout(() => {
      if (!MS.active || G.state !== 'playing') return;
      G.hud.feed(`OBJECTIVE: ${m.goal.toUpperCase()}`, 'gold');
      G.hud.feed('W/S SPEED ORDERS · 1-4 DEPTH · Y TOWED ARRAY · T TIME COMPRESSION', 'kill');
    }, 1500);
    G.camera.position.set(G.player.pos.x - G.player.forward.x * 80, G.player.pos.y + 20, G.player.pos.z - G.player.forward.z * 80);
    camLook.copy(G.player.pos);
    G.audio.init();
  },

  clear() {
    // Free GPU buffers of everything this mission created (shared cached geometries simply re-upload if reused)
    const dispose = (obj) => obj && obj.traverse((n) => {
      if (n.geometry) n.geometry.dispose();
      if (n.material) (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose());
    });
    for (const list of LISTS()) {
      for (const o of list) {
        dispose(o.mesh);
        if (o.mesh && o.mesh.parent) o.mesh.parent.remove(o.mesh);
        if (o.mesh && o.mesh.userData && o.mesh.userData.chain) { G.scene.remove(o.mesh.userData.chain); G.scene.remove(o.mesh.userData.anchor); }
      }
      list.length = 0;
    }
    for (const l of MS.infra || []) for (const s of l.segs) { G.scene.remove(s.mesh); s.mesh.geometry.dispose(); s.mat.dispose(); }
    MS.infra = [];
    for (const t of MS.turbines || []) { dispose(t.mesh); G.scene.remove(t.mesh); }
    MS.turbines = null;
    if (MS.ownUUV) { dispose(MS.ownUUV.mesh); G.scene.remove(MS.ownUUV.mesh); MS.ownUUV = null; }
    if (G.player && G.player.mesh && G.player.mesh.parent) { if (MS.active) dispose(G.player.mesh); G.scene.remove(G.player.mesh); }
  },

  teardown() {
    if (!MS.active) return;
    this.clear();
    MS.active = false;
    if (hud3) hud3.show(false);
    G.afterRender = null;
    document.body.classList.remove('modern', 'flash');
    G.audio.silenceLoops();
    G.world.setProfile('arcade');
    G.camera.far = 2600;
    G.camera.fov = 65;
    G.camera.updateProjectionMatrix();
  },

  endPatrol() { endMission('ended'); },

  step(dt) {
    const steps = G.state === 'playing' ? MS.timeScale : 1;
    for (let i = 0; i < steps; i++) {
      if (i > 0) G.time += dt;
      logic(dt);
      if (G.state === 'over') return;
    }
    const S = G.player;
    G.fx.update(dt * steps, G.time, G.scene.fog.density);
    updateCamera(dt);
    G.world.update(dt * steps, G.camera, G.time, S.alive ? clamp((40 - S.hp) / 40, 0, 1) : 0);
    ambience(dt * steps);
    updateAudio();
    G.hud.updateCommon(dt);
    hud3.update(dt);
  },

  keydown(e) {
    const S = G.player;
    if (!S.alive) return;
    if (MS.view === 'uuv' && ['KeyW', 'KeyS'].includes(e.code)) return; // drone flight keys
    switch (e.code) {
      case 'KeyW': S.order = Math.min(ORDERS.length - 1, S.order + 1); G.hud.feed(ORDERS[S.order].name, 'kill'); break;
      case 'KeyS': S.order = Math.max(0, S.order - 1); G.hud.feed(ORDERS[S.order].name, 'kill'); break;
      case 'KeyX': S.order = 1; G.hud.feed('ALL STOP', 'kill'); break;
      case 'Digit1': S.orderDepth(PERI); G.hud.feed(`PERISCOPE DEPTH (${PERI} m)`, 'kill'); break;
      case 'Digit2': S.orderDepth(MS.layer ? Math.max(25, MS.layer - 18) : 80); G.hud.feed(MS.layer ? 'ABOVE THE LAYER' : 'MAKE DEPTH 80 m', 'kill'); break;
      case 'Digit3': S.orderDepth(MS.layer ? MS.layer + 25 : 200); G.hud.feed(MS.layer ? 'BELOW THE LAYER' : 'MAKE DEPTH 200 m', 'kill'); break;
      case 'Digit4': S.orderDepth(Math.min(S.c.test * 0.85, S.floor - 10)); G.hud.feed('TAKE HER DEEP', 'kill'); break;
      case 'KeyC': S.orderDepth(Math.min(S.c.test * 0.8, S.floor - 12), true); S.order = Math.max(S.order, 6); G.audio.klaxon(); G.hud.feed('EMERGENCY DEEP!', 'bad'); if (MS.view === 'scope') MS.view = 'ext'; break;
      case 'KeyB':
        if (getProfile() === 'arctic' && iceDraft(S.pos.x, S.pos.z) > 0) { G.hud.feed('ICE OVERHEAD — CANNOT BLOW TO THE SURFACE', 'bad'); break; }
        S.orderDepth(1); S.blowing = true; G.hud.feed('EMERGENCY BLOW!', 'gold'); break;
      case 'KeyV':
        if (MS.view === 'scope') MS.view = 'ext';
        else if (getProfile() === 'arctic' && iceDraft(S.pos.x, S.pos.z) > 0) G.hud.feed('ICE OVERHEAD — NO PERISCOPE', 'bad');
        else if (S.depth <= PERI + 2.5) { MS.view = 'scope'; MS.scopeRel = angleWrap(MS.aimYaw - S.yaw); }
        else G.hud.feed(`TOO DEEP — PERISCOPE DEPTH IS ${PERI} m (KEY 1)`, 'bad');
        break;
      case 'Tab': cycleContact(); break;
      case 'Space': fireTorpedo(); break;
      case 'KeyE': activePing(); break;
      case 'KeyQ': dropDecoy(); break;
      case 'KeyY':
        if (!S.c.towed || S.towedLost) { G.hud.feed('NO TOWED ARRAY', 'bad'); break; }
        if (S.towed === 'stowed') { if (S.kn > 15) { G.hud.feed('SLOW BELOW 15 kn TO STREAM THE ARRAY', 'bad'); break; } S.towed = 'deploying'; S.towedT = 0; G.hud.feed('STREAMING TOWED ARRAY…', 'kill'); }
        else if (S.towed === 'deployed') { S.towed = 'retracting'; S.towedT = 0; G.hud.feed('RETRIEVING TOWED ARRAY…', 'kill'); }
        break;
      case 'KeyN':
        if (!S.c.aip) { G.hud.feed('NUCLEAR BOAT — NO SNORKEL NEEDED', 'kill'); break; }
        if (!S.snorkel && S.depth > PERI + 2) { G.hud.feed('SNORKEL: COME TO PERISCOPE DEPTH FIRST', 'bad'); break; }
        S.snorkel = !S.snorkel;
        G.hud.feed(S.snorkel ? 'SNORKELLING — DIESELS RUNNING. LOUD!' : 'SNORKEL SECURED', S.snorkel ? 'bad' : 'kill');
        break;
      case 'KeyG': takePhoto(); break;
      case 'KeyH': transmit(); break;
      case 'KeyU': toggleUUV(); break;
      case 'KeyJ': if (MS.ownUUV && MS.ownUUV.out) { MS.ownUUV.mode = 'recall'; MS.view = 'ext'; G.hud.feed('DRONE RETURNING TO THE BOAT', 'kill'); } break;
      case 'KeyL':
        if (MS.mission.id !== 'deterrent') break;
        if (MS.phase !== 'box') { G.hud.feed(MS.phase === 'transit' ? 'NOT IN THE LAUNCH BOX YET' : 'LAUNCH ALREADY UNDER WAY', 'bad'); break; }
        if (S.depth > 45 || S.kn > 3.2) { G.hud.feed('LAUNCH CONDITIONS NOT MET', 'bad'); break; }
        MS.phase = 'prep'; MS.prepT = 30; G.audio.klaxon(); G.hud.feed('LAUNCH SEQUENCE INITIATED — HOLD STEADY', 'gold');
        break;
      case 'KeyZ': MS.plotRange = MS.plotRange === 2000 ? 4000 : MS.plotRange === 4000 ? 8000 : MS.plotRange === 8000 ? 16000 : 2000; break;
      case 'KeyT': {
        const next = MS.timeScale >= 16 ? 1 : MS.timeScale * 2;
        if (next > 1 && MS.dangerT > 0) { G.hud.feed('ENEMY ACTIVITY — CANNOT COMPRESS TIME', 'bad'); break; }
        MS.timeScale = next;
        G.hud.feed(`TIME COMPRESSION ${next}x`, 'kill');
        break;
      }
      default: break;
    }
  },

  mouseDown(button) { if (button === 0 && G.state === 'playing' && MS.view !== 'uuv') fireTorpedo(); },
  mouseDrag(dx, dy) {
    if (MS.view === 'scope') { MS.scopeRel -= dx * (MS.zoom ? 0.0008 : 0.003); MS.scopePitch = clamp(MS.scopePitch - dy * 0.002, -0.08, 0.5); }
    else { MS.cam.yaw -= dx * 0.006; MS.cam.pitch = clamp(MS.cam.pitch + dy * 0.004, -0.6, 1.2); }
  },
  wheel(dy) {
    if (MS.view === 'scope') MS.zoom = dy < 0;
    else MS.cam.dist = clamp(MS.cam.dist + Math.sign(dy) * 10, 25, 400);
  },
};
