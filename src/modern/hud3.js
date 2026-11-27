// HUD for the "Silent War" mode: boat status, depth gauge, weapons, contact panel, stealth meter,
// sonar waterfall, tactical plot, evidence strip, periscope / UUV overlays.
import * as THREE from 'three';
import { G } from '../state.js';
import { MS, KN } from './mstate.js';
import { heightAt, getProfile, iceDraft, ICE, BALTIC_ISLANDS, balticCoastZ } from '../world.js';
import { ORDERS, PERI } from './boat.js';
import { angleWrap, clamp } from '../entities.js';
import { yawTo, layerFactor, selfF } from './units.js';

const TEMPLATE = `
<div id="m-scope" class="hidden"><div class="mask"></div><div class="ret"><i class="h"></i><i class="v"></i></div><div class="tape"></div><div class="info"></div></div>
<div id="m-uuvcam" class="hidden"><div class="scan"></div><div class="info"></div><div class="disarm"></div></div>
<div id="m-cine" class="hidden"><i></i><i></i></div>
<div id="m-top" class="panel">
  <div class="lbl" id="m-mission"></div>
  <div id="m-score">0</div>
  <div id="m-obj"></div>
  <div id="m-roe"></div>
  <div class="lbl"><span id="m-clock">00:00</span> · TIME <b id="m-time">1x</b></div>
  <div id="m-charges"></div>
</div>
<div id="m-evidence"></div>
<div id="m-compass"><span id="m-heading">000°</span></div>
<div id="m-stealth"><div class="lbl">COUNTER-DETECTION</div><div class="bar"><div id="m-aware" class="fill green"></div></div><div id="m-awaretxt">UNDETECTED</div></div>
<div id="m-alerts" aria-live="assertive"></div>
<div id="m-markers"></div>
<div id="m-boat" class="panel">
  <div class="row"><span class="lbl">ORDER</span><b id="m-order">AHEAD 1/3</b><span id="m-drive" class="tag2">REACTOR</span></div>
  <div class="row"><span class="lbl">SPEED</span><b id="m-speed">0 kn</b><span class="lbl">NOISE</span><div class="bar"><div id="m-noise" class="fill"></div></div></div>
  <div class="row"><span class="lbl">HULL</span><div class="bar"><div id="m-hull" class="fill green"></div></div><span id="m-hulltxt">100%</span></div>
  <div class="row" id="m-pwrrow"><span class="lbl" id="m-pwrlbl">AIP</span><div class="bar"><div id="m-pwr" class="fill"></div></div><span id="m-pwrtxt"></span></div>
  <div class="row" id="m-battrow"><span class="lbl">BATTERY</span><div class="bar"><div id="m-batt" class="fill"></div></div><span id="m-batttxt"></span></div>
  <div class="row"><span class="lbl">ARRAY</span><b id="m-towed">STOWED</b><span id="m-cav" class="tag2">QUIET</span></div>
  <div class="row readout"><span>DEPTH <b id="m-depth">0</b> m</span><span>ORDERED <b id="m-ordered">0</b> m</span><span id="m-keelwrap">KEEL <b id="m-keel">0</b> m</span></div>
</div>
<div id="m-gauge" aria-hidden="true"><div id="m-gmarks"></div><div id="m-gfloor"></div><div id="m-gorder"></div><div id="m-gnow"></div></div>
<div id="m-weapons" class="panel">
  <div class="wcol"><span class="lbl">TUBES</span><div id="m-tubes" class="tubes"></div></div>
  <div class="wcol"><span class="lbl">RESERVE</span><b id="m-reserve">0</b></div>
  <div class="wcol"><span class="lbl">DECOYS Q</span><b id="m-nm">0</b></div>
  <div class="wcol"><span class="lbl">PING E</span><b id="m-ping">READY</b></div>
  <div class="wcol" id="m-uuvcol"><span class="lbl">UUV U</span><b id="m-uuv">DOCKED</b></div>
  <div class="wcol" id="m-misscol"><span class="lbl">MISSILES</span><b id="m-miss">4</b></div>
</div>
<div id="m-contact" class="panel">
  <div class="lbl">SELECTED CONTACT · Tab</div>
  <div id="m-ctitle">NO CONTACT</div>
  <div class="grid">
    <span>BEARING</span><b id="m-cbrg">—</b><span>RANGE</span><b id="m-crng">—</b>
    <span>COURSE</span><b id="m-ccrs">—</b><span>SPEED</span><b id="m-cspd">—</b>
    <span>DEPTH</span><b id="m-cdep">—</b><span>ROE</span><b id="m-croe">—</b>
  </div>
  <div class="row"><span class="lbl">SOLUTION</span><div class="bar"><div id="m-cdet" class="fill amber"></div></div><span id="m-cdettxt">—</span></div>
  <div class="row"><span class="lbl">ITS EARS</span><div class="bar"><div id="m-caware" class="fill green"></div></div><span id="m-cawaretxt">—</span></div>
</div>
<canvas id="m-fall" width="230" height="110" aria-label="Sonar waterfall"></canvas>
<div id="m-hint"></div>
`;

const _p = new THREE.Vector3();
const deg = (yaw) => ((((-yaw * 180) / Math.PI) % 360) + 360) % 360;
const fmtB = (b) => `${String(Math.round(b) % 360).padStart(3, '0')}°`;
const fmtR = (d) => (d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`);
const mmss = (t) => `${Math.floor(Math.max(0, t) / 60)}:${String(Math.floor(Math.max(0, t) % 60)).padStart(2, '0')}`;

export function contactName(e) {
  if (e.friendly) return e.label;
  const s = e.sierra ? `S${e.sierra}` : '??';
  if (e.det < 0.25) return `${s} · UNKNOWN`;
  if (e.det < 0.55) return `${s} · ${e.catLabel || 'CONTACT'}`;
  return `${s} · ${e.label}`;
}

export class HUD3 {
  constructor() {
    this.root = document.getElementById('modernhud');
    this.root.innerHTML = TEMPLATE;
    this.el = {};
    for (const n of this.root.querySelectorAll('[id]')) this.el[n.id.replace('m-', '')] = n;
    this.cache = {};
    this.pool = [];
    this.radar = document.getElementById('radar');
    this.ctx = this.radar.getContext('2d');
    this.fall = this.el.fall.getContext('2d');
    this.fallT = 0;
    this.tubeEls = [];
    this.thumbs = 0;
  }

  show(v) { this.root.classList.toggle('hidden', !v); }
  set(id, t) { if (this.cache[id] !== t) { this.cache[id] = t; this.el[id].textContent = t; } }

  reset() {
    const S = G.player;
    this.el.tubes.replaceChildren();
    this.tubeEls = S.tubes.map(() => {
      const t = document.createElement('div');
      t.className = 'tube';
      const f = document.createElement('i');
      t.appendChild(f);
      this.el.tubes.appendChild(t);
      return { t, f };
    });
    this.el.evidence.replaceChildren();
    this.thumbs = 0;
    this.fall.fillStyle = '#000';
    this.fall.fillRect(0, 0, 230, 110);
    this.cache = {};
    this.el.uuvcol.style.display = S.c.uuv ? '' : 'none';
    this.el.misscol.style.display = S.c.missiles ? '' : 'none';
    this.el.pwrrow.style.display = S.c.aip ? '' : 'none';
    this.el.battrow.style.display = S.c.aip ? '' : 'none';
    // depth gauge marks
    const max = this.gaugeMax();
    const marks = [['PERI', PERI, ''], ...(MS.layer ? [[getProfile() === 'baltic' ? 'HALOCLINE' : 'LAYER', MS.layer, 'layer']] : []), ['TEST', S.c.test, 'test'], ['CRUSH', S.c.crush, 'crush']];
    this.el.gmarks.replaceChildren(...marks.filter((m) => m[1] <= max).map(([n, d, c]) => {
      const m = document.createElement('div');
      m.className = `mk ${c}`;
      m.style.top = `${(d / max) * 100}%`;
      const s = document.createElement('span');
      s.textContent = n;
      m.appendChild(s);
      return m;
    }));
  }

  gaugeMax() { return getProfile() === 'baltic' ? 130 : 620; }

  addEvidence(ev) {
    const d = document.createElement('figure');
    const img = document.createElement('img');
    img.src = ev.img;
    img.alt = ev.label;
    const c = document.createElement('figcaption');
    c.textContent = ev.label;
    d.append(img, c);
    this.el.evidence.appendChild(d);
    ev.node = d;
  }

  project(pos) {
    _p.copy(pos).project(G.camera);
    if (_p.z > 1 || _p.z < -1) return null;
    return { x: (_p.x * 0.5 + 0.5) * innerWidth, y: (-_p.y * 0.5 + 0.5) * innerHeight };
  }

  update(dt) {
    const S = G.player, el = this.el, m = MS.mission;
    this.set('mission', `${m.name} · ${m.when}`);
    this.set('score', G.score.toLocaleString());
    // objectives
    const objTxt = MS.objectives.map((o) => `${o.done ? '✓' : o.failed ? '✗' : '○'} ${o.text}`).join('\n');
    if (this.cache.obj !== objTxt) {
      this.cache.obj = objTxt;
      el.obj.replaceChildren(...MS.objectives.map((o) => { const d = document.createElement('div'); d.className = o.done ? 'done' : o.failed ? 'fail' : ''; d.textContent = `${o.done ? '✓' : o.failed ? '✗' : '○'} ${o.text}`; return d; }));
    }
    const free = G.enemies.filter((e) => e.alive && e.weaponsFree && e.cat === 'sub' && e.sierra).map((e) => `S${e.sierra}`);
    this.set('roe', free.length ? `ROE: WEAPONS FREE — ${free.join(', ')}${MS.uuvFree ? ' + UUVs' : ''}` : MS.uuvFree ? 'ROE: WEAPONS HOLD · UUVs FREE' : 'ROE: WEAPONS HOLD');
    el.roe.className = free.length ? 'free' : 'hold';
    this.set('clock', MS.mission.duration ? `${mmss(MS.clock)} / ${mmss(MS.mission.duration)}` : mmss(MS.clock));
    this.set('time', `${MS.timeScale}x`);
    el.time.className = MS.timeScale > 1 ? 'amber' : '';
    const ch = MS.charges.filter((c) => c.alive && c.known);
    const chTxt = ch.map((c) => `⚠ CHARGE ${c.seg.line.name} #${c.seg.i + 1} — ${mmss(c.timer)}${c.disarm > 0 ? ` (DISARMING ${Math.round((c.disarm / 4) * 100)}%)` : ''}`).join('\n');
    if (this.cache.charges !== chTxt) {
      this.cache.charges = chTxt;
      el.charges.replaceChildren(...ch.map((c) => { const d = document.createElement('div'); d.textContent = `⚠ CHARGE ${c.seg.line.name} #${c.seg.i + 1} — ${mmss(c.timer)}`; return d; }));
    }
    if (ch.length) ch.forEach((c, i) => { const n = el.charges.children[i]; if (n) n.textContent = `⚠ CHARGE · ${c.seg.line.name} #${c.seg.i + 1} — ${mmss(c.timer)}${c.disarm > 0 ? ` · DISARMING ${Math.round((c.disarm / 4) * 100)}%` : ''}`; });

    this.set('heading', `HDG ${fmtB(deg(S.yaw))}`);
    // stealth meter
    let top = null, ta = 0;
    for (const e of G.enemies) if (e.alive && !e.civilian && !e.friendly && e.aware > ta) { ta = e.aware; top = e; }
    for (const b of MS.buoys) if (b.alive && b.aware > ta) { ta = b.aware; top = { label: 'SONOBUOY FIELD', sierra: 0, det: 1 }; }
    const a = clamp(ta, 0, 1);
    el.aware.style.width = `${a * 100}%`;
    el.aware.className = `fill ${a >= 1 ? 'red' : a > 0.35 ? 'amber' : 'green'}`;
    const who = top ? (top.sierra ? contactName(top) : top.label) : '';
    this.set('awaretxt', a >= 1 ? `COUNTER-DETECTED · ${who}` : a > 0.35 ? `SUSPICIOUS · ${who}` : a > 0.05 ? `FAINT INTEREST · ${who}` : 'UNDETECTED');
    el.stealth.className = a >= 1 ? 'bad' : a > 0.35 ? 'warn' : '';

    // boat
    this.set('order', ORDERS[S.order].name);
    const drives = { reactor: 'REACTOR', aip: 'AIP · SILENT', battery: S.battery <= 0 ? 'BATTERY FLAT' : 'BATTERY', snorkel: 'SNORKEL · DIESEL' };
    this.set('drive', drives[S.drive]);
    el.drive.className = `tag2 ${S.drive === 'snorkel' || S.battery <= 0 ? 'loud' : ''}`;
    this.set('speed', `${S.kn.toFixed(1)} kn`);
    const n = Math.min(1, S.noise / 9000);
    el.noise.style.width = `${Math.max(3, Math.sqrt(n) * 100)}%`;
    el.noise.className = `fill ${S.noise > 4000 ? 'red' : S.noise > 1800 ? 'amber' : 'green'}`;
    const hp = S.hp / S.maxHp;
    el.hull.style.width = `${hp * 100}%`;
    el.hull.className = `fill ${hp < 0.3 ? 'red' : hp < 0.6 ? 'amber' : 'green'}`;
    this.set('hulltxt', `${Math.ceil(S.hp)}%`);
    if (S.c.aip) {
      el.pwr.style.width = `${S.aipFuel}%`;
      this.set('pwrlbl', 'AIP FUEL');
      this.set('pwrtxt', `${S.aipFuel.toFixed(0)}%`);
      el.batt.style.width = `${S.battery}%`;
      el.batt.className = `fill ${S.battery < 20 ? 'red' : S.battery < 40 ? 'amber' : ''}`;
      this.set('batttxt', `${S.battery.toFixed(0)}%${S.drive === 'snorkel' ? ' ↑' : ''}`);
    }
    const tw = { stowed: S.c.towed ? 'STOWED (Y)' : 'NONE', deploying: 'STREAMING…', deployed: 'STREAMED ✓', retracting: 'RETRIEVING…' }[S.towed];
    this.set('towed', S.towedLost ? 'LOST' : tw);
    this.set('cav', S.cavitating ? 'CAVITATING!' : S.kn < 0.5 ? 'SILENT' : 'QUIET');
    el.cav.className = `tag2 ${S.cavitating ? 'loud' : ''}`;
    this.set('depth', String(Math.round(S.depth)));
    this.set('ordered', String(Math.round(S.orderedDepth)));
    if (getProfile() === 'arctic') {
      const ice = iceDraft(S.pos.x, S.pos.z);
      this.set('keelwrap', ice <= 0 ? 'OPEN WATER ABOVE' : `ICE ABOVE ${Math.round(S.depth - ice)} m`);
    } else {
      const keel = Math.max(0, Math.round(S.pos.y - heightAt(S.pos.x, S.pos.z) - S.radius));
      this.set('keelwrap', `KEEL ${keel > 800 ? '—' : keel} m`);
    }
    const gm = this.gaugeMax();
    const g = (d) => `${Math.min(100, (d / gm) * 100)}%`;
    el.gnow.style.top = g(S.depth);
    el.gorder.style.top = g(S.orderedDepth);
    const floor = -heightAt(S.pos.x, S.pos.z);
    el.gfloor.style.top = g(floor);
    el.gfloor.style.display = floor < gm ? 'block' : 'none';

    // weapons
    S.tubes.forEach((t, i) => {
      const u = this.tubeEls[i];
      if (!u) return;
      u.t.className = `tube ${t.loaded ? 'loaded' : ''}`;
      u.f.style.height = t.loaded ? '100%' : `${(t.t / S.c.reload) * 100}%`;
    });
    this.set('reserve', String(S.reserve));
    this.set('nm', String(S.nm));
    this.set('ping', S.pingCd > 0 ? `${Math.ceil(S.pingCd)}s` : 'READY');
    const U = MS.ownUUV;
    this.set('uuv', !U ? '—' : !U.alive ? 'LOST' : U.out ? `OUT ${Math.round(U.battery)}%` : U.battery < 99 ? `CHARGING ${Math.round(U.battery)}%` : 'DOCKED');
    this.set('miss', String(S.missiles));

    // contact panel
    const C = MS.sel;
    if (C && C.alive && C.sierra) {
      const d = Math.hypot(C.est.x - S.pos.x, C.est.z - S.pos.z);
      const b = deg(Math.atan2(C.est.x - S.pos.x, C.est.z - S.pos.z));
      this.set('ctitle', `${contactName(C)}${C.held ? '' : ' · LOST'}${C.visual ? ' · VISUAL' : ''}`);
      this.set('cbrg', fmtB(b));
      this.set('crng', `${fmtR(d)}${C.det < 0.9 ? ` ±${fmtR(d * (1 - C.det) * 0.6)}` : ''}`);
      this.set('ccrs', C.det >= 0.5 ? fmtB(deg(C.yaw + (C.errK * (1 - C.det) * 0.5))) : '—');
      this.set('cspd', C.det >= 0.5 ? `${(C.kn * (1 + C.errK * (1 - C.det) * 0.3)).toFixed(0)} kn` : '—');
      this.set('cdep', C.cat === 'sub' || C.cat === 'uuv' || C.cat === 'bio' ? (C.det >= 0.6 ? `~${Math.round(C.estDepth)} m` : '?') : 'SURFACE');
      this.set('croe', C.friendly ? 'FRIENDLY' : C.cat === 'bio' && C.det >= 0.55 ? 'BIOLOGIC' : C.civilian && C.det >= 0.55 ? 'CIVILIAN — HOLD' : C.weaponsFree ? 'WEAPONS FREE' : 'HOLD');
      el.croe.className = C.weaponsFree ? 'free' : 'hold';
      el.cdet.style.width = `${C.det * 100}%`;
      el.cdet.className = `fill ${C.det > 0.75 ? 'green' : C.det > 0.4 ? 'amber' : 'red'}`;
      this.set('cdettxt', `${Math.round(C.det * 100)}%`);
      const ca = clamp(C.aware, 0, 1);
      el.caware.style.width = `${ca * 100}%`;
      el.caware.className = `fill ${ca >= 1 ? 'red' : ca > 0.35 ? 'amber' : 'green'}`;
      this.set('cawaretxt', C.civilian || C.friendly || !C.sens ? 'n/a' : ca >= 1 ? 'HEARS YOU' : ca > 0.35 ? 'LISTENING' : 'DEAF');
    } else {
      this.set('ctitle', 'NO CONTACT SELECTED');
      for (const k of ['cbrg', 'crng', 'ccrs', 'cspd', 'cdep', 'croe']) this.set(k, '—');
      el.cdet.style.width = '0%'; el.caware.style.width = '0%';
      this.set('cdettxt', '—'); this.set('cawaretxt', '—');
    }

    // alerts
    const alerts = [];
    const inc = G.torpedoes.filter((t) => t.alive && !t.isPlayer && t.pos.distanceTo(S.pos) < 9000);
    if (inc.length) {
      const near = Math.min(...inc.map((t) => t.pos.distanceTo(S.pos)));
      const homing = inc.some((t) => t.homing === S);
      alerts.push([`⚠ TORPEDO ${fmtR(near)}${homing ? ' — HOMING ON US!' : ''} ⚠`, 'bad']);
    }
    if (S.depth > S.c.test) alerts.push([S.depth > S.c.crush ? 'CRUSH DEPTH!' : 'BELOW TEST DEPTH', 'bad']);
    if (S.cavitating) alerts.push(['CAVITATING — SLOW DOWN OR GO DEEPER', 'amber']);
    if (MS.launchT != null && MS.launchT > 0) alerts.push([`☢ LAUNCH IN ${mmss(MS.launchT)} ☢`, 'bad']);
    if (S.outside) alerts.push(['LEAVING OPERATING AREA', 'amber']);
    if (S.c.aip && S.battery < 15 && S.drive === 'battery') alerts.push(['BATTERY LOW — SLOW TO AIP SPEED', 'amber']);
    if (MS.prompt) alerts.push([MS.prompt, 'amber']);
    const txt = alerts.slice(0, 3).map((x) => x[0]).join('|');
    if (this.cache.alerts !== txt) {
      this.cache.alerts = txt;
      el.alerts.replaceChildren(...alerts.slice(0, 3).map(([t, c]) => { const d = document.createElement('div'); d.className = c; d.textContent = t; return d; }));
    }

    // view overlays
    el.scope.classList.toggle('hidden', MS.view !== 'scope');
    if (MS.view === 'scope') {
      const rel = angleWrap(MS.aimYaw - S.yaw);
      el.scope.querySelector('.tape').textContent = `${fmtB(deg(MS.aimYaw))} · REL ${Math.abs(Math.round((rel * 180) / Math.PI))}° ${rel >= 0 ? 'PORT' : 'STBD'}`;
      el.scope.querySelector('.info').textContent = `PERISCOPE ${MS.zoom ? '8x' : '1.5x'} (wheel) · ←/→ train · G photograph · H transmit`;
    }
    el.uuvcam.classList.toggle('hidden', MS.view !== 'uuv');
    if (MS.view === 'uuv' && U) {
      const alt = U.pos.y - heightAt(U.pos.x, U.pos.z);
      el.uuvcam.querySelector('.info').textContent = `UUV CAM · BATT ${Math.round(U.battery)}% · DEPTH ${Math.round(-U.pos.y)} m · ALT ${alt.toFixed(1)} m · ${(U.speed * KN).toFixed(1)} kn · ${U.mode === 'recall' ? 'RETURNING' : 'MANUAL'} — W/S A/D R/F · G photo · J recall · U back`;
      const dc = MS.charges.find((c) => c.alive && c.disarm > 0);
      el.uuvcam.querySelector('.disarm').textContent = dc ? `DISARMING CHARGE ${Math.round((dc.disarm / 4) * 100)}%` : '';
    }
    el.cine.classList.toggle('hidden', MS.view !== 'cine');

    // markers
    let mi = 0;
    const markable = [...G.enemies.filter((e) => e.alive && (e.sierra || e.friendly || e.known)), ...MS.charges.filter((c) => c.alive && c.known)];
    for (const e of markable) {
      const pos = e.visual || e.friendly || e.cat === 'air' || e instanceof Object && e.timer != null && e.exact ? e.pos : e.est || e.pos;
      if (e.cat === 'air' && !e.known) continue;
      _p.set(pos.x, e.cat === 'surface' ? (e.H || 6) + 8 : pos.y, pos.z);
      const sp = this.project(_p);
      if (!sp || sp.x < -20 || sp.y < -20 || sp.x > innerWidth + 20 || sp.y > innerHeight + 20) continue;
      let mk = this.pool[mi];
      if (!mk) {
        mk = document.createElement('div');
        mk.appendChild(document.createElement('span'));
        el.markers.appendChild(mk);
        this.pool.push(mk);
      }
      const d = Math.hypot(pos.x - S.pos.x, pos.z - S.pos.z);
      const isCharge = e.timer != null;
      const cls = isCharge ? 'charge' : e.friendly ? 'friend' : e.civilian ? 'civ' : e.cat === 'air' ? 'plane' : e.cat === 'uuv' ? 'uuv' : e.cat === 'bio' ? 'bio' : e.cat === 'sub' ? 'boat' : 'escort';
      mk.className = `wmk ${cls} ${e.held || e.visual || isCharge || e.friendly ? '' : 'sound'} ${e === MS.sel ? 'lock' : ''}`;
      mk.style.display = 'block';
      mk.style.left = `${sp.x}px`;
      mk.style.top = `${sp.y}px`;
      const near = e === MS.sel || d < 1500 || Math.abs(angleWrap(Math.atan2(pos.x - S.pos.x, pos.z - S.pos.z) - MS.aimYaw)) < 0.08;
      mk.firstChild.textContent = near ? `${isCharge ? `CHARGE ${mmss(e.timer)}` : e.cat === 'air' ? e.label : contactName(e)} ${fmtR(d)}` : '';
      mi++;
    }
    for (; mi < this.pool.length; mi++) this.pool[mi].style.display = 'none';

    // hint
    let hint;
    if (MS.view === 'uuv') hint = 'Drone: W/S speed · A/D turn · R/F up/down · touch a charge to disarm it · ram an enemy drone to net it · G photograph · J return to the boat';
    else if (S.depth <= PERI + 2) hint = 'V periscope · G photograph (in periscope view) · H transmit evidence · N snorkel (AIP) · 2/3/4 go deeper';
    else hint = 'Slow = quiet · stay out of their stern-forward arc during a Crazy Ivan · Y towed array · Tab contact · Space fire · Q decoy · E ping (loud!)';
    this.set('hint', hint);

    this.drawFall(dt);
    this.drawPlot();
  }

  // ---------------- sonar waterfall (relative bearing, bow at centre) ----------------
  drawFall(dt) {
    this.fallT += dt * MS.timeScale;
    if (this.fallT < 0.35) return;
    this.fallT = 0;
    const ctx = this.fall, W = 230, H = 110;
    ctx.drawImage(this.el.fall, 0, 0, W, H - 1, 0, 1, W, H - 1);
    const S = G.player;
    const row = new Float32Array(W);
    const towed = S.towed === 'deployed';
    const self = 0.12 + Math.min(0.5, S.kn / 40) + (S.cavitating ? 0.25 : 0);
    for (let i = 0; i < W; i++) row[i] = self * (0.5 + Math.random() * 0.5);
    const addSrc = (pos, level) => {
      const rel = angleWrap(yawTo(S.pos, pos) - S.yaw);
      const x = Math.round(W / 2 - (rel / Math.PI) * (W / 2));
      for (let k = -3; k <= 3; k++) {
        const xi = x + k;
        if (xi >= 0 && xi < W) row[xi] += level * Math.exp(-(k * k) / 2.5);
      }
    };
    const sens = S.c.sens * selfF(S.kn) * (towed && S.kn <= 15 ? 1.8 : 1) * MS.ambient;
    for (const e of G.enemies) {
      if (!e.alive || e.cat === 'air' || !e.noise) continue;
      const d = e.pos.distanceTo(S.pos);
      const R = e.noise * sens * layerFactor(e.pos.y, S.pos.y) * 1.25;
      if (d < R) addSrc(e.pos, Math.pow(1 - d / R, 0.7) * 1.4);
    }
    for (const t of G.torpedoes) if (t.alive && t.pos.distanceTo(S.pos) < 9000) addSrc(t.pos, 1.8);
    for (const d of G.decoys) if (d.alive) addSrc(d.pos, 1.2);
    const img = ctx.createImageData(W, 1);
    for (let i = 0; i < W; i++) {
      let v = row[i];
      const rel = Math.abs((i - W / 2) / (W / 2));
      if (!towed && rel > 0.83) v *= 0.25; // baffles
      v = clamp(v, 0, 1.5);
      img.data[i * 4] = v * 60;
      img.data[i * 4 + 1] = Math.min(255, v * 230);
      img.data[i * 4 + 2] = v * 90;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    // selected contact tick
    const C = MS.sel;
    if (C && C.alive && C.sierra) {
      const rel = angleWrap(yawTo(S.pos, C.est) - S.yaw);
      const x = W / 2 - (rel / Math.PI) * (W / 2);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x - 1, 0, 2, 1);
    }
  }

  // ---------------- tactical plot (north-up? no: heading-up, like the other modes) ----------------
  drawPlot() {
    const ctx = this.ctx, Wd = this.radar.width, C = Wd / 2, R = C - 6, RANGE = MS.plotRange, K = R / RANGE;
    const S = G.player;
    const sy = Math.sin(S.yaw), cy = Math.cos(S.yaw);
    const toS = (x, z) => {
      const dx = x - S.pos.x, dz = z - S.pos.z;
      const f = dx * sy + dz * cy, r = -dx * cy + dz * sy;
      return [C + r * K, C - f * K];
    };
    ctx.clearRect(0, 0, Wd, Wd);
    ctx.save();
    ctx.beginPath(); ctx.arc(C, C, R, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = 'rgba(0,18,14,0.4)';
    ctx.fillRect(0, 0, Wd, Wd);
    const prof = getProfile();
    if (prof === 'baltic') {
      ctx.fillStyle = 'rgba(150,135,95,0.5)';
      ctx.beginPath();
      for (let x = -6000; x <= 6000; x += 150) { const [px, py] = toS(x, balticCoastZ(x)); x === -6000 ? ctx.moveTo(px, py) : ctx.lineTo(px, py); }
      let [px, py] = toS(6000, 12000); ctx.lineTo(px, py);
      [px, py] = toS(-6000, 12000); ctx.lineTo(px, py);
      ctx.closePath(); ctx.fill();
      for (const isl of BALTIC_ISLANDS) { const [ix, iy] = toS(isl.x, isl.z); ctx.beginPath(); ctx.arc(ix, iy, isl.r * 0.9 * K, 0, Math.PI * 2); ctx.fill(); }
    }
    if (prof === 'arctic') {
      ctx.strokeStyle = 'rgba(200,230,255,0.07)';
      for (const k of ICE.keels) { const [x, y] = toS(k.x, k.z); ctx.beginPath(); ctx.arc(x, y, k.r * 0.8 * K, 0, Math.PI * 2); ctx.stroke(); }
      const P = ICE.polynya;
      const [x, y] = toS(P.x, P.z);
      ctx.strokeStyle = 'rgba(120,200,255,0.9)';
      ctx.beginPath(); ctx.arc(x, y, Math.max(3, P.r * K), 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = 'rgba(120,200,255,0.9)'; ctx.font = '9px monospace'; ctx.fillText('POLYNYA', x + 6, y - 4);
    }
    // infrastructure
    for (const line of MS.infra) {
      const col = line.kind === 'gas' ? '110,220,120' : line.kind === 'power' ? '255,170,60' : '120,200,255';
      for (const s of line.segs) {
        const [ax, ay] = toS(s.a.x, s.a.z), [bx, by] = toS(s.b.x, s.b.z);
        ctx.strokeStyle = s.broken ? 'rgba(255,60,40,0.9)' : `rgba(${col},${0.35 + 0.5 * (s.hp / 100)})`;
        ctx.lineWidth = s.broken ? 1 : 2;
        ctx.setLineDash(s.broken ? [2, 3] : []);
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      }
    }
    ctx.setLineDash([]); ctx.lineWidth = 1;
    if (MS.turbines) { ctx.fillStyle = 'rgba(230,230,230,0.7)'; for (const t of MS.turbines) { const [x, y] = toS(t.x, t.z); ctx.fillRect(x - 1, y - 1, 2, 2); } }
    // rings & boundary
    ctx.strokeStyle = 'rgba(109,255,158,0.2)';
    for (const f of [1 / 3, 2 / 3]) { ctx.beginPath(); ctx.arc(C, C, R * f, 0, Math.PI * 2); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(255,194,58,0.35)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * Math.PI * 2; const [x, y] = toS(MS.center.x + Math.cos(a) * MS.radius, MS.center.z + Math.sin(a) * MS.radius); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    ctx.setLineDash([]);
    // baffles wedge
    if (S.towed !== 'deployed') {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath(); ctx.moveTo(C, C); ctx.arc(C, C, R, Math.PI / 2 - 0.52, Math.PI / 2 + 0.52); ctx.closePath(); ctx.fill();
    }
    // own noise ring: how far a quiet, sensitive listener could hear us
    ctx.strokeStyle = 'rgba(255,194,58,0.45)';
    ctx.beginPath(); ctx.arc(C, C, Math.min(R, S.noise * MS.ambient * K), 0, Math.PI * 2); ctx.stroke();
    // zones
    const ring = (z, col, label) => {
      const [x, y] = toS(z.x, z.z);
      ctx.strokeStyle = col; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.arc(x, y, Math.max(4, z.r * K), 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      if (label) { ctx.fillStyle = col; ctx.font = '9px monospace'; ctx.fillText(label, x + 6, y + 3); }
    };
    if (MS.intel) ring(MS.intel, 'rgba(255,255,255,0.6)', MS.intel.label);
    if (MS.launchBox) ring(MS.launchBox, 'rgba(255,194,58,0.9)', 'LAUNCH BOX');
    for (const a of MS.dasAlerts || []) if (MS.clock - a.t < 90) ring({ x: a.pos.x, z: a.pos.z, r: 160 }, 'rgba(255,120,60,0.9)', 'DAS');
    // buoys
    for (const b of MS.buoys) if (b.alive && b.known) { const [x, y] = toS(b.pos.x, b.pos.z); ctx.strokeStyle = '#ffd23a'; ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI * 2); ctx.stroke(); }
    // charges
    for (const c of MS.charges) {
      if (!c.alive || !c.known) continue;
      const [x, y] = toS(c.pos.x, c.pos.z);
      ctx.fillStyle = Math.sin(G.time * 8) > 0 ? '#ff3a2a' : '#ffffff';
      ctx.beginPath(); ctx.moveTo(x, y - 5); ctx.lineTo(x + 4, y + 3); ctx.lineTo(x - 4, y + 3); ctx.closePath(); ctx.fill();
    }
    // contacts
    const pulse = 0.7 + 0.3 * Math.sin(G.time * 6);
    for (const e of G.enemies) {
      if (!e.alive) continue;
      if (e.cat === 'air') {
        if (!e.known) continue;
        const [x, y] = toS(e.pos.x, e.pos.z);
        ctx.strokeStyle = '#ffe25a';
        ctx.beginPath(); ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4); ctx.stroke();
        continue;
      }
      if (!e.sierra && !e.friendly) continue;
      const p = e.friendly || e.visual ? e.pos : e.est;
      const [x, y] = toS(p.x, p.z);
      const al = e.held || e.visual || e.friendly ? 1 : 0.35;
      const col = e.friendly ? `rgba(90,150,255,${al})` : e.civilian ? `rgba(200,205,210,${al})` : e.cat === 'bio' ? `rgba(110,230,140,${al})` : e.cat === 'uuv' ? `rgba(255,150,60,${al})` : e.cat === 'sub' ? `rgba(255,80,60,${al})` : `rgba(255,120,90,${al})`;
      ctx.fillStyle = col; ctx.strokeStyle = col;
      if (e.det < 0.4 && !e.visual && !e.friendly) {
        // bearing-only: a line of bearing
        ctx.globalAlpha = 0.5 * al;
        const [fx, fy] = toS(S.pos.x + Math.sin(yawTo(S.pos, p)) * RANGE * 1.5, S.pos.z + Math.cos(yawTo(S.pos, p)) * RANGE * 1.5);
        ctx.beginPath(); ctx.moveTo(C, C); ctx.lineTo(fx, fy); ctx.stroke();
        ctx.globalAlpha = 1;
        continue;
      }
      if (!e.visual && !e.friendly && e.det < 0.9) {
        ctx.globalAlpha = 0.25;
        const d = Math.hypot(p.x - S.pos.x, p.z - S.pos.z);
        ctx.beginPath(); ctx.arc(x, y, Math.max(3, d * (1 - e.det) * 0.6 * K), 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      const s = e.cat === 'uuv' ? 2.5 : e.cat === 'bio' ? 2 : 4;
      ctx.beginPath();
      if (e.cat === 'sub' || e.cat === 'uuv') { ctx.moveTo(x, y - s - 1); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s + 1); ctx.lineTo(x - s, y); ctx.closePath(); }
      else ctx.rect(x - s, y - s, s * 2, s * 2);
      if (e.cat === 'sub' && e.aware >= 1) { ctx.fillStyle = `rgba(255,40,30,${pulse})`; }
      ctx.fill();
      if (e.det >= 0.5 || e.visual) {
        const [hx, hy] = toS(p.x + Math.sin(e.yaw) * e.speed * 40, p.z + Math.cos(e.yaw) * e.speed * 40);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(hx, hy); ctx.stroke();
      }
      if (e.sierra && (e.det >= 0.25 || e.visual)) { ctx.font = '9px monospace'; ctx.fillText(`S${e.sierra}`, x + 5, y - 4); }
      if (e === MS.sel) { ctx.strokeStyle = '#fff'; ctx.strokeRect(x - 8, y - 8, 16, 16); }
    }
    for (const t of G.torpedoes) {
      if (!t.alive) continue;
      if (!t.isPlayer && t.pos.distanceTo(S.pos) > 9000) continue;
      const [x, y] = toS(t.pos.x, t.pos.z);
      ctx.fillStyle = t.isPlayer ? '#7ef0ff' : Math.sin(G.time * 20) > 0 ? '#ff2a1a' : '#fff';
      ctx.beginPath(); ctx.arc(x, y, t.isPlayer ? 2 : 3, 0, Math.PI * 2); ctx.fill();
      if (t.isPlayer && t.wire) { ctx.strokeStyle = 'rgba(126,240,255,0.35)'; ctx.beginPath(); ctx.moveTo(C, C); ctx.lineTo(x, y); ctx.stroke(); }
    }
    for (const d of G.decoys) if (d.alive) { const [x, y] = toS(d.pos.x, d.pos.z); ctx.fillStyle = '#ffd23a'; ctx.fillRect(x - 1.5, y - 1.5, 3, 3); }
    const U = MS.ownUUV;
    if (U && U.out) { const [x, y] = toS(U.pos.x, U.pos.z); ctx.fillStyle = '#f2c230'; ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.moveTo(C, C - 7); ctx.lineTo(C + 5, C + 6); ctx.lineTo(C, C + 3); ctx.lineTo(C - 5, C + 6); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(109,255,158,0.85)';
    ctx.font = '10px monospace';
    ctx.fillText(`PLOT ${RANGE / 1000}km (Z)`, 8, Wd - 8);
    ctx.fillText(S.towed === 'deployed' ? 'TOWED ARRAY' : 'HULL SONAR', Wd - 80, Wd - 8);
  }
}
