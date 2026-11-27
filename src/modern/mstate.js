// Shared state for the modern ("Silent War") mode.
export const KN = 1.94; // m/s → knots

export const MS = {
  active: false,
  mission: null,
  clock: 0,
  timeScale: 1,
  dangerT: 0,
  view: 'ext',
  cam: { yaw: 0, pitch: 0.2, dist: 70 },
  scopeRel: 0, scopePitch: 0, zoom: false,
  aimYaw: 0,
  sel: null, // selected contact
  sierra: 1,
  layer: 120, // thermocline / halocline depth (m), 0 = none
  layerF: 0.55, // range multiplier when listener and source are on opposite sides
  ambient: 1, // ambient-noise range multiplier (ice noise < 1)
  radius: 5000,
  center: { x: 0, z: 0 },
  plotRange: 6000,
  evidence: [], // {kind, label, img, target}
  reported: new Set(),
  objectives: [],
  phase: '',
  stats: null,
  infra: [], // infrastructure lines
  charges: [],
  uuvs: [],
  buoys: [],
  missiles: [],
  datum: null,
  flags: {},

  // installed by mode3.js
  hearPlayer: null,
  reportDatum: null,
  onKilled: null,
  onHostileAct: null,
  interrupt: null,
  alert: null,
};
