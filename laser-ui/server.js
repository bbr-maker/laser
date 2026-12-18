#!/usr/bin/env node
'use strict';
/*
 * laser-ui v2 (BBR) : interface tactile pour graveur laser GRBL pilote par CNCjs.
 *   navigateur (ecran 480x320)  <--WebSocket-->  ce serveur  <--socket.io-->  CNCjs  <--USB-->  carte GRBL (Two Trees LKS)
 * Compatible Node.js 12+ (pas de syntaxe recente).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const execFile = require('child_process').execFile;
const express = require('express');
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const ioClient = require('socket.io-client');

function expand(p) { return p && p.charAt(0) === '~' ? path.join(os.homedir(), p.slice(1)) : p; }
function merge(a, b) {
  const out = {};
  Object.keys(a).forEach(function (k) { out[k] = a[k]; });
  Object.keys(b || {}).forEach(function (k) {
    out[k] = (a[k] && typeof a[k] === 'object' && !Array.isArray(a[k])) ? merge(a[k], b[k]) : b[k];
  });
  return out;
}

const DEFAULTS = {
  uiPort: 3000,
  listen: '127.0.0.1',
  ui: { brand: 'BBR MAKER', title: 'BBR LASER', version: 'V2.0' },
  display: { width: 480, height: 320, mode: 'fit', pad: 0, offsetX: 0, offsetY: 0, calib: false },   // mode 'fit' = adapte a la fenetre; 'fixed' = 480x320 en haut a gauche (ecran qui rogne)
  cncjs: { host: 'localhost', port: 8000, serialPort: '/dev/ttyUSB0', baudrate: 115200, controllerType: 'Grbl', rcFile: '~/.cncrc' },
  gcodeDir: '~/gcode',
  machine: { sMax: 1000, workX: 300, workY: 300 },
  board: { endstops: false, softLimits: true, probeOrigin: false, requireOrigin: true },  // probeOrigin: fins de course X/Y en serie sur l'entree Probe, origine par G38.2
  origin: { fast: 1500, slow: 150, maxDist: 320, back: 3, centerX: 155, centerY: 185, gotoCenter: true, beforeStart: false },  // endstops: true = bouton Origine ($H). softLimits: l'interface refuse les deplacements/travaux hors de la zone machine (0..workX, 0..workY)
  jog: { feed: 3000, useJogCommand: true },
  laser: { testMaxPercent: 5, testSeconds: 3 },
  frame: { feed: 3000, laserPercent: 1 },
  pointer: { dx: 0, dy: 0 },               // decalage croix rouge -> point laser (mm) : la croix vise (tete + dx, tete + dy)
  focus: { height: 2 },                    // hauteur de cale (mm) affichee dans l'assistant   // laserPercent: puissance du cadrage VISIBLE (plafonnee a laser.testMaxPercent)
  gpio: { enabled: false, tool: 'pinctrl', activeHigh: true, pump: 20, fan: 21, fanOffDelaySeconds: 60 },
  power: { enabled: false },               // true = le bouton rouge peut eteindre / redemarrer le Raspberry (sudo shutdown)
  macros: [
    { name: 'Centre', gcode: ['G90', 'G21', 'G0 X150 Y150'] },
    { name: 'Coin 0,0', gcode: ['G90', 'G21', 'G0 X0 Y0'] },
    { name: 'Débloquer', gcode: ['$X'] },
    { name: 'Lire $$', gcode: ['$$'] }
  ]
};
const cfgPath = process.env.LASER_UI_CONFIG || path.join(__dirname, 'config.json');
let userCfg = {};
try { userCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); } catch (e) { console.log('config.json absent ou invalide, valeurs par defaut'); }
const cfg = merge(DEFAULTS, userCfg);
cfg.gcodeDir = expand(cfg.gcodeDir);

function log() { console.log.apply(console, ['[' + new Date().toISOString().slice(11, 19) + ']'].concat([].slice.call(arguments))); }

// ---------------------------------------------------------------- etat
const state = {
  link: 'connexion',                 // connexion | ok | erreur
  port: cfg.cncjs.serialPort,
  portOpen: false,
  activeState: 'Inconnu',            // Idle | Run | Hold | Alarm | Jog | Home | Check | Door | Sleep
  wpos: { x: 0, y: 0 }, mpos: { x: 0, y: 0 },
  ov: [100, 100, 100],               // surcharges GRBL: vitesse, rapide, puissance (%)
  workflow: 'idle',                  // idle | running | paused
  sender: { total: 0, sent: 0, received: 0, elapsedTime: 0, remainingTime: 0 },
  file: { name: '', lines: 0, bbox: null },
  aux: { pump: false, fan: false, auto: true },
  laserOn: false,
  fw: '', settings: {},
  pi: { temp: null },
  message: '',
  origin: { probe: false, done: false, running: false, cx: 0, cy: 0 },
  ui: Object.assign({}, cfg.ui, { display: cfg.display }),
  limits: {
    testMaxPercent: cfg.laser.testMaxPercent, workX: cfg.machine.workX, workY: cfg.machine.workY,
    endstops: !!cfg.board.endstops, softLimits: !!cfg.board.softLimits, power: !!cfg.power.enabled, sMax: cfg.machine.sMax,
    macros: cfg.macros.map(function (m) { return m.name; }),
    frameLaserPercent: Math.min(cfg.frame.laserPercent, cfg.laser.testMaxPercent)
  },
  pointer: { dx: 0, dy: 0, measuring: false },
  focus: { height: 2 },
  place: { x: 0, y: 0 }
};
let preview = null;                   // trace du fichier charge (envoye a part)

// ---------------------------------------------------------------- temperature du Pi
function readPiTemp() {
  fs.readFile('/sys/class/thermal/thermal_zone0/temp', 'utf8', function (err, d) {
    if (!err) { const t = Math.round(parseInt(d, 10) / 100) / 10; if (isFinite(t) && t !== state.pi.temp) { state.pi.temp = t; broadcastSoon(); } }
  });
}
setInterval(readPiTemp, 5000); readPiTemp();
// port serie : rouvert automatiquement s'il se ferme (sauf fermeture manuelle depuis Reglages)
let manualClosed = false;
setInterval(function () {
  if (socket && socket.connected && !state.portOpen && !manualClosed && state.workflow === 'idle') {
    socket.emit('open', cfg.cncjs.serialPort, { baudrate: Number(cfg.cncjs.baudrate), controllerType: cfg.cncjs.controllerType });
  }
}, 5000);
// ---------------------------------------------------------------- pont Wi-Fi LaserGRBL : etat en direct (127.0.0.1:2324)
const WIFI_PORT = Number((cfg.wifi && cfg.wifi.statusPort) || 2324);
state.wifi = { active: false };
function wifiReq(method, p, cb) {
  const rq = http.request({ host: '127.0.0.1', port: WIFI_PORT, path: p, method: method, timeout: 1500 }, function (res) {
    let b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { let j = null; try { j = JSON.parse(b); } catch (e) {} cb && cb(j); });
  });
  rq.on('error', function () { cb && cb(null); }); rq.on('timeout', function () { rq.destroy(); }); rq.end();
}
setInterval(function () {
  wifiReq('GET', '/status', function (j) {
    const was = !!state.wifi.active, now = !!(j && j.active);
    const w = j ? { active: now, who: j.who, since: j.since, grbl: j.grbl, x: j.x, y: j.y, m: j.m, bridge: true } : { active: false, bridge: false };
    if (JSON.stringify(w) !== JSON.stringify(state.wifi)) { state.wifi = w; broadcastSoon(); }
    if (was && !now) { state.message = 'LaserGRBL deconnecte : l\'ecran reprend la main'; }
  });
}, 1000);

// ---------------------------------------------------------------- GPIO (assistance d'air, ventilateur)
function gpioSet(name, on) {
  state.aux[name] = !!on;
  if (!cfg.gpio.enabled) { log('GPIO simule:', name, on ? 'ON' : 'OFF'); broadcastSoon(); return; }
  const pin = cfg.gpio[name];
  const level = (on === cfg.gpio.activeHigh) ? 'dh' : 'dl';
  execFile(cfg.gpio.tool, ['set', String(pin), 'op', level], function (err) {
    if (err) { log('GPIO erreur', err.message); state.message = 'GPIO: ' + err.message; }
    broadcastSoon();
  });
}
let fanTimer = null;
function autoAuxStart() {
  if (!state.aux.auto) return;
  if (fanTimer) { clearTimeout(fanTimer); fanTimer = null; }
  gpioSet('pump', true); gpioSet('fan', true);
}
function autoAuxStop() {
  if (!state.aux.auto) return;
  gpioSet('pump', false);
  if (fanTimer) clearTimeout(fanTimer);
  fanTimer = setTimeout(function () { gpioSet('fan', false); fanTimer = null; }, cfg.gpio.fanOffDelaySeconds * 1000);
}
if (cfg.gpio.enabled) { gpioSet('pump', false); gpioSet('fan', false); }

// ---------------------------------------------------------------- liaison CNCjs
let socket = null;
function makeToken() {
  const rc = JSON.parse(fs.readFileSync(expand(cfg.cncjs.rcFile), 'utf8'));
  if (!rc.secret) throw new Error('"secret" absent de ' + cfg.cncjs.rcFile + ' (lance CNCjs une fois pour le creer)');
  return jwt.sign({ id: '', name: 'laser-ui' }, rc.secret, { expiresIn: '30d' });
}
function connectCnc() {
  let token;
  try { token = makeToken(); } catch (e) { state.link = 'erreur'; state.message = e.message; log('ERREUR', e.message); setTimeout(connectCnc, 5000); return; }
  const url = 'ws://' + cfg.cncjs.host + ':' + cfg.cncjs.port;
  socket = ioClient.connect(url, { query: 'token=' + token, reconnection: true });
  socket.on('connect', function () {
    log('CNCjs connecte');
    state.link = 'ok'; state.message = '';
    socket.emit('open', cfg.cncjs.serialPort, { baudrate: Number(cfg.cncjs.baudrate), controllerType: cfg.cncjs.controllerType });
    broadcastSoon();
  });
  socket.on('connect_error', function () { state.link = 'erreur'; state.message = 'CNCjs injoignable'; broadcastSoon(); });
  socket.on('disconnect', function () { state.link = 'erreur'; state.portOpen = false; state.message = 'CNCjs deconnecte'; broadcastSoon(); });
  socket.on('serialport:read', function (data) {
    let restorePending = false;
    String(data || '').split(/\r?\n/).forEach(function (l) {
      l = l.trim(); if (!l) return;
      if (l.indexOf('Grbl ') === 0) { restorePending = true; log('carte redemarree : restauration prevue'); if (originRun.running) originFail('carte redemarree'); }
      originWatch(l);
      if (restorePending && l.indexOf('<Idle') === 0) { restorePending = false; log('restauration automatique GRBL desactivee'); }
      if (l.charAt(0) === '<') {
        if (l.indexOf('Pn:') >= 0 || l !== lastStatus) { lastStatus = l; pushConsole('<', l); }
      } else pushConsole('<', l);
    });
  });
  socket.on('serialport:open', function () { state.portOpen = true; state.portError = ''; log('port ouvert'); originInvalidate('port ouvert : origine a refaire'); broadcastSoon(); });
  socket.on('serialport:close', function () { state.portOpen = false; broadcastSoon(); });
  socket.on('serialport:error', function (o) { // message lisible, affiche une seule fois (le port est reessaye toutes les 5 s)
    const e = o && o.err, raw = String((e && (e.message || e.code)) || (typeof e === 'string' ? e : '') || JSON.stringify(e || {}));
    let txt = 'Laser injoignable : ' + raw.slice(0, 80);
    if (/ENOENT|No such file|cannot open|not found/i.test(raw)) txt = 'Laser non detecte : cable USB ou alimentation du laser ?';
    else if (/EBUSY|busy|lock|EACCES|denied/i.test(raw)) txt = 'Port USB du laser occupe ou interdit (autre programme ?)';
    if (txt !== state.portError) { state.message = txt; log('port serie :', raw); }
    state.portError = txt; broadcastSoon();
  });
  socket.on('controller:state', function (type, st) {
    const s = (st && st.status) || {};
    if (s.activeState) state.activeState = s.activeState;
    if (s.wpos) { state.wpos = { x: Number(s.wpos.x), y: Number(s.wpos.y) }; }
    if (s.mpos) { state.mpos = { x: Number(s.mpos.x), y: Number(s.mpos.y) }; }
    if (Array.isArray(s.ov) && s.ov.length >= 3) state.ov = s.ov.map(Number);
    const spindle = st && st.parserstate && st.parserstate.spindle;
    state.laserOn = (spindle === 'M3' || spindle === 'M4');
    broadcastSoon();
  });
  socket.on('controller:settings', function (type, data) {
    if (!data) return;
    if (data.version) state.fw = String(data.version);
    if (data.settings) state.settings = data.settings;
    broadcastSoon();
  });
  socket.on('workflow:state', function (wf) {
    const prev = state.workflow;
    state.workflow = wf;
    if (wf === 'running' && prev === 'idle') autoAuxStart();
    if (wf === 'idle' && prev !== 'idle') autoAuxStop();
    broadcastSoon();
  });
  socket.on('sender:status', function (st) {
    state.sender = { total: st.total || 0, sent: st.sent || 0, received: st.received || 0, elapsedTime: st.elapsedTime || 0, remainingTime: st.remainingTime || 0 };
    if (estCum && state.file.est) { const i = Math.min(estCum.length - 1, state.sender.received || 0), ov = (state.ov && state.ov[0]) || 100; state.sender.estRemain = Math.max(0, Math.round((estCum[estCum.length - 1] - estCum[i]) * 100 / ov)); }
    broadcastSoon();
  });
  socket.on('gcode:load', function (name, gcode) { setFile(name, gcode); });
  socket.on('gcode:unload', function () { state.file = { name: '', lines: 0, bbox: null }; preview = null; sendPreviewAll(); broadcastSoon(); });
}
function cmd() { // cmd('gcode', ['G0 X1'])  /  cmd('unlock')
  if (!socket || !socket.connected) { state.message = 'CNCjs non connecte'; broadcastSoon(); return false; }
  socket.emit.apply(socket, ['command', cfg.cncjs.serialPort].concat([].slice.call(arguments)));
  return true;
}
function gcode(lines) { return cmd('gcode', Array.isArray(lines) ? lines : [lines]); }

// ---------------------------------------------------------------- G-code: trace (apercu) + boite englobante
function buildPreview(text, maxPts) {
  maxPts = maxPts || 6000;
  let x = 0, y = 0, abs = true, k = 1, motion = 0, spindle = 'M5', s = 0;
  const bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const bbAll = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const paths = []; let cur = null, anyBurn = false, anyMove = false, total = 0;
  const lines = text.split(/\r?\n/);
  function grow(b, px, py) { b.minX = Math.min(b.minX, px); b.maxX = Math.max(b.maxX, px); b.minY = Math.min(b.minY, py); b.maxY = Math.max(b.maxY, py); }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\(.*?\)/g, '').replace(/;.*$/, '').toUpperCase();
    if (!l.trim()) continue;
    if (/(?<![A-Z])G91(?!\.)/.test(l)) abs = false;
    if (/(?<![A-Z])G90(?!\.)/.test(l)) abs = true;
    if (/(?<![A-Z])G20(?!\d)/.test(l)) k = 25.4;
    if (/(?<![A-Z])G21(?!\d)/.test(l)) k = 1;
    const g = l.match(/(?<![A-Z])G0*([0-3])(?!\d)/);
    if (g) motion = parseInt(g[1], 10);
    const mm = l.match(/(?<![A-Z])M0*([345])(?!\d)/);
    if (mm) spindle = 'M' + mm[1];
    const sw = l.match(/(?<![A-Z])S(-?\d*\.?\d+)/);
    if (sw) s = parseFloat(sw[1]);
    const mx = l.match(/X(-?\d*\.?\d+)/), my = l.match(/Y(-?\d*\.?\d+)/);
    if (!(mx || my)) continue;
    const nx = mx ? (abs ? parseFloat(mx[1]) * k : x + parseFloat(mx[1]) * k) : x;
    const ny = my ? (abs ? parseFloat(my[1]) * k : y + parseFloat(my[1]) * k) : y;
    const burning = (spindle === 'M3' || spindle === 'M4') && s > 0 && motion >= 1;
    anyMove = true; grow(bbAll, nx, ny);
    const pts = [];
    if ((motion === 2 || motion === 3) && /[IJ]-?\d/.test(l)) {
      const mi = l.match(/I(-?\d*\.?\d+)/), mj = l.match(/J(-?\d*\.?\d+)/);
      const cx = x + (mi ? parseFloat(mi[1]) * k : 0), cy = y + (mj ? parseFloat(mj[1]) * k : 0);
      const r = Math.hypot(x - cx, y - cy);
      let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
      if (motion === 2) { while (a1 >= a0 - 1e-9) a1 -= 2 * Math.PI; } else { while (a1 <= a0 + 1e-9) a1 += 2 * Math.PI; }
      const n = Math.max(2, Math.min(64, Math.ceil(Math.abs(a1 - a0) * r / 1.0)));
      for (let j = 1; j <= n; j++) { const a = a0 + (a1 - a0) * j / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    } else pts.push([nx, ny]);
    if (burning) {
      anyBurn = true;
      if (!cur) { cur = [x, y, i + 1]; paths.push(cur); grow(bb, x, y); total++; }
      pts.forEach(function (p) { cur.push(p[0], p[1], i + 1); grow(bb, p[0], p[1]); total++; });
    } else cur = null;
    x = nx; y = ny;
  }
  // decimation si trop de points
  if (total > maxPts) {
    const stride = Math.ceil(total / maxPts);
    paths.forEach(function (p, idx) {
      const out = [];
      const n = p.length / 3;
      for (let j = 0; j < n; j++) if (j % stride === 0 || j === n - 1) out.push(p[3 * j], p[3 * j + 1], p[3 * j + 2]);
      paths[idx] = out;
    });
  }
  const r2 = function (v) { return Math.round(v * 100) / 100; };
  const round = function (p) { return p.map(function (v, idx) { return idx % 3 === 2 ? v : r2(v); }); };
  return { bbox: anyBurn ? bb : (anyMove ? bbAll : null), paths: paths.map(round), lines: lines.length };
}
// estimation de duree : longueur des trajets / vitesse, avec acceleration ($120) ; cumul par ligne pour le temps restant
let estCum = null;
function estimate(text) {
  const acc = Number((state.settings && (state.settings['$120'] || state.settings['120'])) || 500), rapid = 6000;
  let x = 0, y = 0, abs = true, k = 1, motion = 0, feed = 1000, t = 0;
  const lines = text.split(/\r?\n/), cum = new Float64Array(lines.length + 1);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\(.*?\)/g, '').replace(/;.*$/, '').toUpperCase();
    if (l.trim()) {
      if (/(?<![A-Z])G91(?!\.)/.test(l)) abs = false; if (/(?<![A-Z])G90(?!\.)/.test(l)) abs = true;
      if (/(?<![A-Z])G20(?!\d)/.test(l)) k = 25.4; if (/(?<![A-Z])G21(?!\d)/.test(l)) k = 1;
      const g = l.match(/(?<![A-Z])G0*([0-3])(?!\d)/); if (g) motion = parseInt(g[1], 10);
      const fm = l.match(/F(\d*\.?\d+)/); if (fm) feed = parseFloat(fm[1]) * k;
      const dw = l.match(/(?<![A-Z])G0*4(?!\d).*P(\d*\.?\d+)/); if (dw) t += parseFloat(dw[1]);
      const mx = l.match(/X(-?\d*\.?\d+)/), my = l.match(/Y(-?\d*\.?\d+)/);
      if (mx || my) {
        const nx = mx ? (abs ? parseFloat(mx[1]) * k : x + parseFloat(mx[1]) * k) : x;
        const ny = my ? (abs ? parseFloat(my[1]) * k : y + parseFloat(my[1]) * k) : y;
        let L = Math.hypot(nx - x, ny - y);
        if ((motion === 2 || motion === 3) && /[IJ]/.test(l)) {
          const mi = l.match(/I(-?\d*\.?\d+)/), mj = l.match(/J(-?\d*\.?\d+)/);
          const cx = x + (mi ? parseFloat(mi[1]) * k : 0), cy = y + (mj ? parseFloat(mj[1]) * k : 0), r = Math.hypot(x - cx, y - cy);
          let a0 = Math.atan2(y - cy, x - cx), a1 = Math.atan2(ny - cy, nx - cx);
          if (motion === 2) { while (a1 >= a0 - 1e-9) a1 -= 2 * Math.PI; } else { while (a1 <= a0 + 1e-9) a1 += 2 * Math.PI; }
          L = Math.abs(a1 - a0) * r;
        }
        const v = Math.max(1, (motion === 0 ? rapid : feed)) / 60;   // mm/s
        t += L > v * v / acc ? L / v + v / acc : 2 * Math.sqrt(L / acc);
        x = nx; y = ny;
      }
    }
    cum[i + 1] = t;
  }
  return { total: t, cum: cum };
}
function setFile(name, text) {
  const pv = buildPreview(text);
  preview = { name: name, bbox: pv.bbox, paths: pv.paths, lines: pv.lines };
  const es = estimate(text); estCum = es.cum;
  state.file = { name: name, lines: pv.lines, bbox: pv.bbox, selfOrigin: /G38\.2/i.test(text), est: Math.round(es.total) };  // selfOrigin: fichier LaserGRBL qui fait lui-meme l'Origine
  log('fichier charge:', name, pv.lines, 'lignes,', pv.paths.length, 'traits');
  sendPreviewAll(); broadcastSoon();
}

// ---------------------------------------------------------------- commandes de l'interface
let laserTimer = null;
function laserOff() {
  if (laserTimer) { clearTimeout(laserTimer); laserTimer = null; }
  gcode('M5');
}
function listFiles() {
  try {
    return fs.readdirSync(cfg.gcodeDir).filter(function (f) { return /\.(gcode|nc|gc|ngc|tap)$/i.test(f); }).sort();
  } catch (e) { return []; }
}
function num(v, def, min, max) { v = Number(v); if (!isFinite(v)) v = def; return Math.max(min, Math.min(max, v)); }
function busy() { return state.workflow === 'running'; }
// ---------------------------------------------------------------- origine par palpage (fins de course X/Y en serie sur Probe)
const PROBE = !!cfg.board.probeOrigin;
const originRun = { running: false, prb: 0, startAfter: false, done: false, mx: 0, my: 0, timer: null };
function originPublish() {
  state.origin = { probe: PROBE, done: originRun.done, running: originRun.running,
    cx: cfg.origin.centerX, cy: cfg.origin.centerY, mx: originRun.mx, my: originRun.my };
  broadcastSoon();
}
function originInvalidate(why) {
  if (!originRun.done) return;
  originRun.done = false; log('origine invalidee:', why); state.message = why; originPublish();
}
function originFail(why) {
  if (originRun.timer) { clearTimeout(originRun.timer); originRun.timer = null; }
  originRun.running = false; originRun.startAfter = false; originRun.done = false;
  state.message = 'Origine echouee : ' + why; log('origine echouee:', why); originPublish();
}
function originLines() {
  const o = cfg.origin, f = function (v) { return Number(v).toFixed(3).replace(/\.?0+$/, ''); };
  return ['M5', 'G21 G91 G54', 'G0 X5 Y5',
    'G38.2 X-' + f(o.maxDist) + ' F' + f(o.fast), 'G0 X' + f(o.back), 'G38.2 X-' + f(o.back + 2) + ' F' + f(o.slow), 'G10 L20 P1 X0', 'G0 X5',
    'G38.2 Y-' + f(o.maxDist) + ' F' + f(o.fast), 'G0 Y' + f(o.back), 'G38.2 Y-' + f(o.back + 2) + ' F' + f(o.slow), 'G10 L20 P1 Y0', 'G0 Y5',
    'G90', 'G4 P0.2', '$#'];
}
function startOrigin(startAfter) {
  if (!PROBE) { state.message = 'Origine par palpage desactivee (config board.probeOrigin)'; return; }
  if (originRun.running) { state.message = 'Origine deja en cours'; return; }
  if (state.workflow !== 'idle') { state.message = 'Origine refusee : travail en cours'; return; }
  if (!/^Idle/.test(state.activeState)) { state.message = 'Machine non prete (' + state.activeState + ') : Debloquer'; return; }
  originRun.running = true; originRun.prb = 0; originRun.startAfter = !!startAfter; originRun.done = false;
  originRun.timer = setTimeout(function () { if (originRun.running) originFail('delai depasse'); }, 120000);
  state.message = 'Origine : recherche des fins de course...'; originPublish();
  gcode(originLines());
}
function originWatch(l) { // analyse des reponses de la carte pendant l'origine
  if (/^ALARM:\s*[123]/.test(l)) originInvalidate('alarme ' + l + ' : origine a refaire');
  if (!originRun.running) return;
  if (/^ALARM/.test(l)) { originFail(/ALARM:\s*4/.test(l) ? 'fin de course deja appuye au depart' : (/ALARM:\s*5/.test(l) ? 'aucun contact (cablage Probe ?)' : l)); return; }
  if (/^error/.test(l)) { originFail(l); return; }
  if (l.indexOf('[PRB:') === 0) { if (/:1\]$/.test(l)) originRun.prb++; else originFail('palpage sans contact'); return; }
  const m = /^\[G54:(-?[\d.]+),(-?[\d.]+)/.exec(l);
  if (m && originRun.prb >= 4) {
    if (originRun.timer) { clearTimeout(originRun.timer); originRun.timer = null; }
    originRun.mx = Number(m[1]); originRun.my = Number(m[2]);
    originRun.running = false; originRun.done = true; state.place = { x: 0, y: 0 };
    log('origine OK, G54 =', originRun.mx, originRun.my);
    const after = originRun.startAfter; originRun.startAfter = false;
    if (after) { state.message = 'Origine OK : lancement'; setTimeout(doStart, 500); }
    else if (cfg.origin.gotoCenter) { state.message = 'Origine OK : retour au centre'; gotoCenter(); }
    else state.message = 'Origine OK';
    originPublish();
  }
}
function gotoCenter() {
  if (!originRun.done) { state.message = 'Fais l\'Origine d\'abord'; return; }
  const x = originRun.mx + Number(cfg.origin.centerX), y = originRun.my + Number(cfg.origin.centerY);
  gcode(['G90', 'G21', 'G53 G0 X' + x.toFixed(3) + ' Y' + y.toFixed(3)]);
}
// bornes de la zone en coordonnees machine
function zoneMin() { return PROBE ? { x: originRun.mx, y: originRun.my } : { x: 0, y: 0 }; }
function clampMove(dx, dy) {
  if (!cfg.board.softLimits || (PROBE && !originRun.done)) return { dx: dx, dy: dy, hit: false };
  const z = zoneMin();
  const nx = Math.max(z.x, Math.min(z.x + cfg.machine.workX, state.mpos.x + dx));
  const ny = Math.max(z.y, Math.min(z.y + cfg.machine.workY, state.mpos.y + dy));
  const cdx = nx - state.mpos.x, cdy = ny - state.mpos.y;
  return { dx: cdx, dy: cdy, hit: Math.abs(cdx - dx) > 1e-6 || Math.abs(cdy - dy) > 1e-6 };
}
function outOfArea(bb) {
  if (PROBE && !originRun.done && cfg.board.requireOrigin) return 'Fais l\'Origine d\'abord';
  if (!cfg.board.softLimits || !bb || (PROBE && !originRun.done)) return null;
  const z = zoneMin();
  const wx = state.mpos.x - state.wpos.x - z.x, wy = state.mpos.y - state.wpos.y - z.y, tol = 0.5;
  const x0 = bb.minX + wx, x1 = bb.maxX + wx, y0 = bb.minY + wy, y1 = bb.maxY + wy;
  if (x0 < -tol || y0 < -tol || x1 > cfg.machine.workX + tol || y1 > cfg.machine.workY + tol) {
    return 'Le travail depasse la zone: X ' + x0.toFixed(0) + '..' + x1.toFixed(0) + ' / Y ' + y0.toFixed(0) + '..' + y1.toFixed(0) + ' (max ' + cfg.machine.workX + 'x' + cfg.machine.workY + ')';
  }
  return null;
}

// Filtre de la console : whitelist. Pas d'ecriture de reglages, pas de reset, pas de cycle, puissance limitee.
function checkLine(l) {
  const ok = { ok: true }, fail = function (r) { return { ok: false, reason: r }; };
  if (/^\$(RST|N)|^\$\d+=/.test(l)) return fail('ecriture ou reset des reglages interdits ici (onglet Reglages)');
  if (l.charAt(0) === '$') return /^\$(\$|I|G|H|X|#)$/.test(l) ? ok : fail('commande $ non autorisee');
  if (/^M(2|30|0)\b/.test(l)) return fail('fin de programme non autorisee');
  if (/^G(28|30|38|80)/.test(l)) return fail('cycle non autorise');
  if (/^M[34]/.test(l)) {
    const sm = /S(\d+(\.\d+)?)/.exec(l), s = sm ? Number(sm[1]) : 0;
    const max = Math.round(cfg.machine.sMax * cfg.laser.testMaxPercent / 100);
    if (s > max) return fail('puissance au-dessus de la limite de test (' + cfg.laser.testMaxPercent + ' %)');
    return ok;
  }
  if (/^(G[0-4]|G1|G10|G17|G20|G21|G53|G54|G90|G91|G92|M5|F|S)/.test(l)) return ok;
  return fail('commande non reconnue');
}

function hull(P) { // enveloppe convexe (monotone chain), simplifiee a ~1 mm
  P = P.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  const cr = function (o, a, b) { return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]); };
  const lo = [], up = [];
  P.forEach(function (p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); });
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  const h = lo.slice(0, -1).concat(up.slice(0, -1)), out = [];
  h.forEach(function (p) { const q = out[out.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1) out.push(p); });
  return out;
}
function shiftBox(bb, dx, dy) { return { minX: bb.minX + dx, maxX: bb.maxX + dx, minY: bb.minY + dy, maxY: bb.maxY + dy }; }
let pointerRef = null;
function savePointer(dx, dy) {
  cfg.pointer.dx = dx; cfg.pointer.dy = dy; state.pointer.dx = dx; state.pointer.dy = dy;
  try { userCfg.pointer = { dx: dx, dy: dy }; fs.writeFileSync(cfgPath, JSON.stringify(userCfg, null, 2)); } catch (e) { log('config non enregistree:', e.message); }
}
function doStart() {
  if (state.workflow !== 'idle') return;
  if (!/^Idle/.test(state.activeState)) { state.message = 'Machine non prete (' + state.activeState + ')'; return; }
  const out = state.file.selfOrigin ? null : outOfArea(state.file.bbox);
  if (out) { state.message = out; return; }
  cmd('gcode:start');
}
const handlers = {
  jog: function (m) {
    const step = num(m.step, 1, 0.01, 100);
    const feed = cfg.jog.feed;
    let dx = Math.sign(num(m.dx, 0, -1, 1)) * step, dy = Math.sign(num(m.dy, 0, -1, 1)) * step;
    if (!dx && !dy) return;
    if (busy()) { state.message = 'Deplacement refuse: travail en cours'; return; }
    const c = clampMove(dx, dy);
    if (Math.abs(c.dx) < 0.001 && Math.abs(c.dy) < 0.001) { state.message = 'Limite de la zone atteinte'; return; }
    if (c.hit) state.message = 'Deplacement limite a la zone';
    dx = Math.round(c.dx * 1000) / 1000; dy = Math.round(c.dy * 1000) / 1000;
    let axes = '';
    if (dx) axes += ' X' + dx;
    if (dy) axes += ' Y' + dy;
    if (cfg.jog.useJogCommand) gcode('$J=G91 G21' + axes + ' F' + feed);
    else gcode(['G91', 'G21', 'G0' + axes, 'G90']);
  },
  jog_cancel: function () { cmd('jogcancel'); },
  zero: function () { gcode('G10 L20 P1 X0 Y0'); },
  goto0: function () { if (!busy()) gcode(['G90', 'G21', 'G0 X0 Y0']); },
  home: function () {
    if (cfg.board && cfg.board.manualZero) { state.message = 'Origine desactivee (zero manuel) : pose la tete au coin, puis Zero XY'; return; }
    if (busy()) return;
    if (PROBE) { startOrigin(false); return; }
    if (cfg.board.endstops) cmd('homing');
    else gcode(['G90', 'G21', 'G53 G0 X0 Y0']);   // sans fins de course: retour au zero machine (mise sous tension)
  },
  unlock: function () { cmd('unlock'); },
  reset: function () { laserOff(); cmd('reset'); },
  center: function () { if (busy()) return; gotoCenter(); },
  start: function () {
    if (state.workflow !== 'idle') { state.message = 'Un travail est deja en cours'; return; }
    if (state.activeState !== 'Idle') { state.message = 'Machine non prete (' + state.activeState + ')'; return; }
    if (!state.file.name) { state.message = 'Aucun fichier charge'; return; }
    if (PROBE && cfg.origin.beforeStart) { startOrigin(true); return; }
    doStart();
  },
  pause: function () { if (state.workflow === 'running') cmd('gcode:pause'); },
  resume: function () { if (state.workflow === 'paused') cmd('gcode:resume'); },
  stop: function () { // arret: coupe le laser, arrete l'envoi, reinitialise la carte
    if (state.wifi && state.wifi.active) { wifiReq('POST', '/stop'); state.message = 'ARRET envoye au laser (pilote par LaserGRBL)'; return; }
    const moving = originRun.running || !/^Idle/.test(state.activeState) || state.workflow !== 'idle';
    if (originRun.running) originFail('arret demande');
    cmd('gcode:stop', { force: true }); laserOff(); cmd('reset');
    if (moving) originInvalidate('arret pendant un mouvement : origine a refaire');
    state.message = 'Arret demande';
  },
  frame_shape: function (m) { // cadrage qui suit la VRAIE forme (chaque trace), laser eteint ; images -> contour exterieur
    if (!preview || !preview.paths || !preview.paths.length) { handlers.frame(m); return; }
    if (state.workflow !== 'idle' || state.activeState !== 'Idle') { state.message = 'Machine occupee'; return; }
    const out = outOfArea(state.file.bbox); if (out) { state.message = out; return; }
    const seen = {}, traces = []; let len = 0;
    preview.paths.forEach(function (p) {
      if (p.length < 6) return;
      const key = p[0].toFixed(1) + ',' + p[1].toFixed(1) + ',' + p[p.length - 3].toFixed(1) + ',' + p[p.length - 2].toFixed(1) + ',' + p.length;
      if (seen[key]) return; seen[key] = 1;           // passes repetees : une seule fois
      const t = []; for (let i = 0; i + 2 < p.length; i += 3) { t.push([p[i], p[i + 1]]); if (t.length > 1) len += Math.hypot(p[i] - t[t.length - 2][0], p[i + 1] - t[t.length - 2][1]); }
      traces.push(t);
    });
    if (traces.length > 150 || len > 6000) { handlers.frame_hull(m); state.message = 'Image : cadrage du contour exterieur'; return; }
    const ox = m && m.cross ? -cfg.pointer.dx : 0, oy = m && m.cross ? -cfg.pointer.dy : 0;
    const f = cfg.frame.feed, r = function (v) { return v.toFixed(3); };
    const g = ['M5', 'G90 G21'];
    traces.forEach(function (t) {
      g.push('G0 X' + r(t[0][0] + ox) + ' Y' + r(t[0][1] + oy));
      for (let i = 1; i < t.length; i++) g.push('G1 X' + r(t[i][0] + ox) + ' Y' + r(t[i][1] + oy) + ' F' + f);
    });
    g.push('G0 X' + r(state.wpos.x) + ' Y' + r(state.wpos.y));
    gcode(g);
    state.message = 'Cadrage de la forme (' + traces.length + ' trace' + (traces.length > 1 ? 's' : '') + ')';
  },
  frame_hull: function (m) { // cadrage qui suit le CONTOUR du dessin (enveloppe), pas un rectangle
    if (!preview || !preview.paths || !preview.paths.length) { state.message = 'Cadrage impossible (aucun fichier)'; return; }
    if (state.workflow !== 'idle' || state.activeState !== 'Idle') { state.message = 'Machine occupee'; return; }
    const out = outOfArea(state.file.bbox); if (out) { state.message = out; return; }
    const pts = [];
    preview.paths.forEach(function (p) { for (let i = 0; i + 2 < p.length; i += 3) pts.push([p[i], p[i + 1]]); });
    const h = hull(pts); if (h.length < 3) { state.message = 'Contour introuvable'; return; }
    const ox = m && m.cross ? -cfg.pointer.dx : 0, oy = m && m.cross ? -cfg.pointer.dy : 0;
    const f = cfg.frame.feed, r = function (v) { return v.toFixed(3); };
    const g = ['M5', 'G90 G21', 'G0 X' + r(h[0][0] + ox) + ' Y' + r(h[0][1] + oy) + ' F' + f];
    h.slice(1).concat([h[0]]).forEach(function (q) { g.push('G1 X' + r(q[0] + ox) + ' Y' + r(q[1] + oy) + ' F' + f); });
    g.push('G0 X' + r(state.wpos.x) + ' Y' + r(state.wpos.y));
    gcode(g);
    state.message = 'Cadrage du contour' + (m && m.cross ? ' (croix rouge)' : '');
  },
  frame: function (m) {
    let bb = state.file.bbox;
    if (bb && m && m.cross) bb = shiftBox(bb, -cfg.pointer.dx, -cfg.pointer.dy);
    if (!bb) { state.message = 'Cadrage impossible (aucun fichier)'; return; }
    if (state.workflow !== 'idle' || state.activeState !== 'Idle') { state.message = 'Machine occupee'; return; }
    const outF = outOfArea(bb);
    if (outF) { state.message = outF; return; }
    const f = cfg.frame.feed;
    const r = function (v) { return v.toFixed(3); };
    gcode(['M5', 'G90 G21', 'G0 X' + r(bb.minX) + ' Y' + r(bb.minY) + ' F' + f, 'G1 X' + r(bb.maxX) + ' Y' + r(bb.minY) + ' F' + f,
      'G1 X' + r(bb.maxX) + ' Y' + r(bb.maxY), 'G1 X' + r(bb.minX) + ' Y' + r(bb.maxY), 'G1 X' + r(bb.minX) + ' Y' + r(bb.minY),
      'G0 X' + r(state.wpos.x) + ' Y' + r(state.wpos.y)]);   // retour a la position de depart
    state.message = m && m.cross ? 'Cadrage : la croix rouge suit le contour' : 'Cadrage';
  },
  frame_laser: function () { // cadrage VISIBLE: le laser trace le contour a tres faible puissance (lunettes !)
    const bb = state.file.bbox;
    if (!bb) { state.message = 'Cadrage impossible (aucun fichier)'; return; }
    if (state.workflow !== 'idle' || state.activeState !== 'Idle') { state.message = 'Machine occupee'; return; }
    const out = outOfArea(bb);
    if (out) { state.message = out; return; }
    const pct = Math.min(cfg.frame.laserPercent, cfg.laser.testMaxPercent);
    const sv = Math.round(pct / 100 * cfg.machine.sMax);
    if (sv <= 0) { state.message = 'Puissance de cadrage nulle'; return; }
    const f = cfg.frame.feed, r = function (v) { return v.toFixed(3); };
    gcode(['M5', 'G90 G21', 'G0 X' + r(bb.minX) + ' Y' + r(bb.minY) + ' F' + f, 'M3 S' + sv,
      'G1 X' + r(bb.maxX) + ' Y' + r(bb.minY) + ' F' + f, 'G1 X' + r(bb.maxX) + ' Y' + r(bb.maxY),
      'G1 X' + r(bb.minX) + ' Y' + r(bb.maxY), 'G1 X' + r(bb.minX) + ' Y' + r(bb.minY), 'M5', 'G0 X' + r(state.wpos.x) + ' Y' + r(state.wpos.y)]);
    state.message = 'Cadrage visible ' + pct + ' %';
  },
  laser_test: function (m) {
    if (state.workflow !== 'idle') return;
    const pct = num(m.percent, 1, 0, cfg.laser.testMaxPercent);
    const s = Math.round(pct / 100 * cfg.machine.sMax);
    if (s <= 0) return;
    gcode(['G1 F1000', 'M3 S' + s]);   // en mode laser, il faut un mode G1 pour allumer a l'arret
    if (laserTimer) clearTimeout(laserTimer);
    laserTimer = setTimeout(laserOff, cfg.laser.testSeconds * 1000); // arret automatique
  },
  laser_off: function () { laserOff(); },
  wifi_release: function () { // l'ecran reprend le laser (refuse si LaserGRBL grave)
    wifiReq('POST', '/release', function (j) { state.message = j && j.ok ? 'Laser repris par l\'ecran' : 'Reprise refusee : ' + ((j && j.why) || 'pont injoignable'); broadcastSoon(); });
  },
  focus_test: function (m) { // test de mise au point "escalier" : une ligne, pause (M0), on tourne la molette, Suite...
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee : test refuse'; return; }
    const n = Math.round(num(m.lines, 7, 3, 9)), pct = Math.round(num(m.percent, 25, 5, 60)), feed = Math.round(num(m.feed, 1200, 300, 4000));
    const sv = Math.round(pct / 100 * cfg.machine.sMax), r = function (v) { return v.toFixed(2); };
    const x0 = state.wpos.x, y0 = state.wpos.y, L = 20, gap = 4;
    const g = ['; BBR Maker - test hauteur laser : ' + n + ' lignes, ' + pct + ' %, F' + feed, 'G90 G21', 'M5'];
    for (let i = 1; i <= n; i++) {
      const y = y0 + (i - 1) * gap;
      g.push('; ligne ' + i, 'G0 X' + r(x0) + ' Y' + r(y), 'M4 S' + sv, 'G1 X' + r(x0 + L) + ' F' + feed, 'M5');
      for (let k = 0; k < i; k++) { // numero de ligne = nombre de petits traits a droite
        const tx = x0 + L + 3 + k * 1.5;
        g.push('G0 X' + r(tx) + ' Y' + r(y), 'M4 S' + sv, 'G1 Y' + r(y + 2) + ' F' + feed, 'M5');
      }
      if (i < n) g.push('; PAUSE : tourne la molette Z d un quart de tour (toujours le meme sens), puis Suite', 'M0');
    }
    g.push('M5', 'G0 X' + r(x0) + ' Y' + r(y0));
    const text = g.join('\n') + '\n', name = '_test-hauteur.nc';
    const out = outOfArea(buildPreview(text, 3000).bbox);
    if (out) { state.message = out; return; }
    try { fs.writeFileSync(path.join(cfg.gcodeDir, name), text); } catch (e) { log('test hauteur: ecriture impossible', e.message); }
    cmd('gcode:load', name, text, {}, function () {});
    setFile(name, text);
    state.message = 'Test hauteur charge (' + n + ' lignes) : Accueil > Cadrer puis Lancer';
  },

  // ===================== AJOUTS BBR : placement, focale, croix rouge =====================
  goto: function (m) { // aller a une position (coordonnees de travail)
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee'; return; }
    const x = Number(m.x), y = Number(m.y);
    if (!isFinite(x) || !isFinite(y)) { state.message = 'Position invalide'; return; }
    const c = clampMove(x - state.wpos.x, y - state.wpos.y);
    if (c.hit) { state.message = 'Position hors de la zone machine'; return; }
    gcode(['G90', 'G21', 'G0 X' + x.toFixed(3) + ' Y' + y.toFixed(3)]);
  },
  place_here: function (m) { // deplace le fichier charge pour que son centre tombe sous la tete (ou sous la croix rouge)
    const bb = state.file.bbox;
    if (!bb) { state.message = 'Charge un fichier d\'abord'; return; }
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee'; return; }
    if (PROBE && !originRun.done) { state.message = 'Fais l\'Origine d\'abord'; return; }
    const hx = state.wpos.x + (m.cross ? cfg.pointer.dx : 0), hy = state.wpos.y + (m.cross ? cfg.pointer.dy : 0);
    const cx = (bb.minX + bb.maxX) / 2, cy = (bb.minY + bb.maxY) / 2;
    const sx = hx - cx, sy = hy - cy;
    const g54x = state.mpos.x - state.wpos.x + sx, g54y = state.mpos.y - state.wpos.y + sy;
    const test = shiftBox(bb, 0, 0); // verification de la zone avec le nouveau decalage
    const z = zoneMin(), wx = g54x - z.x, wy = g54y - z.y;
    if (cfg.board.softLimits && (test.minX + wx < -0.5 || test.minY + wy < -0.5 || test.maxX + wx > cfg.machine.workX + 0.5 || test.maxY + wy > cfg.machine.workY + 0.5)) {
      state.message = 'Placement refuse : le fichier depasserait la zone machine'; return;
    }
    gcode(['G10 L2 P1 X' + g54x.toFixed(3) + ' Y' + g54y.toFixed(3)]);
    state.place = { x: Math.round((g54x - originRun.mx) * 10) / 10, y: Math.round((g54y - originRun.my) * 10) / 10 };
    state.message = 'Fichier centre ' + (m.cross ? 'sous la croix rouge' : 'sous la tete') + ' : fais Cadrer pour verifier';
  },
  place_reset: function () { // remet les coordonnees du fichier telles qu'il a ete cree (apres l'Origine)
    if (state.workflow !== 'idle') { state.message = 'Travail en cours'; return; }
    if (!originRun.done) { state.message = 'Fais l\'Origine d\'abord'; return; }
    gcode(['G10 L2 P1 X' + originRun.mx.toFixed(3) + ' Y' + originRun.my.toFixed(3)]);
    state.place = { x: 0, y: 0 };
    state.message = 'Placement d\'origine du fichier retabli';
  },
  ramp_test: function (m) { // test de la rampe : un trait droit (planchette inclinee) depuis la position actuelle
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee : test refuse'; return; }
    const L = num(m.length, 140, 20, 200), pct = num(m.percent, 20, 5, 60), feed = num(m.feed, 3000, 300, 3000);
    const dir = Number(m.dir) === -1 ? -1 : 1;
    const c = clampMove(dir * L, 0);
    if (c.hit) { state.message = 'Le trait sortirait de la zone : recule la tete'; return; }
    const sv = Math.round(pct / 100 * cfg.machine.sMax);
    gcode(['G21', 'M5', 'G91', 'M4 S' + sv, 'G1 X' + (dir * L).toFixed(2) + ' F' + feed, 'M5', 'G90']);
    state.message = 'Test rampe : trait de ' + L + ' mm a ' + pct + ' %';
  },
  pointer_fire: function () { // etape 1 : petit point laser a la position actuelle (memorisee)
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee'; return; }
    const pct = Math.min(cfg.laser.testMaxPercent, 4), s = Math.round(pct / 100 * cfg.machine.sMax);
    pointerRef = { x: state.wpos.x, y: state.wpos.y };
    gcode(['G1 F1000', 'M3 S' + s, 'G4 P1.5', 'M5']);
    state.pointer.measuring = true;
    state.message = 'Point laser fait : amene la CROIX ROUGE pile sur le point, puis Enregistrer';
  },
  pointer_save: function () { // etape 2 : la croix est sur le point -> decalage = point - tete
    if (!pointerRef) { state.message = 'Fais d\'abord le point laser'; return; }
    const dx = Math.round((pointerRef.x - state.wpos.x) * 100) / 100, dy = Math.round((pointerRef.y - state.wpos.y) * 100) / 100;
    if (Math.abs(dx) > 40 || Math.abs(dy) > 40) { state.message = 'Decalage trop grand (' + dx + ', ' + dy + ') : recommence'; return; }
    savePointer(dx, dy); pointerRef = null; state.pointer.measuring = false;
    state.message = 'Decalage croix enregistre : X ' + dx + '  Y ' + dy + ' mm';
  },
  pointer_set: function (m) { // saisie manuelle
    const dx = num(m.dx, 0, -40, 40), dy = num(m.dy, 0, -40, 40);
    savePointer(dx, dy); state.message = 'Decalage croix : X ' + dx + '  Y ' + dy + ' mm';
  },
  laser_to_cross: function () { // deplace la tete pour que le LASER tombe la ou etait la croix rouge
    if (state.workflow !== 'idle' || !/^Idle/.test(state.activeState)) { state.message = 'Machine occupee'; return; }
    const dx = cfg.pointer.dx, dy = cfg.pointer.dy;
    if (!dx && !dy) { state.message = 'Decalage croix non mesure (Reglages > Croix rouge)'; return; }
    const c = clampMove(dx, dy);
    if (c.hit) { state.message = 'Deplacement hors zone'; return; }
    gcode(['G91', 'G21', 'G0 X' + dx.toFixed(3) + ' Y' + dy.toFixed(3), 'G90']);
    state.message = 'Le laser est maintenant la ou visait la croix';
  },
  focus_set: function (m) { // hauteur de cale affichee
    const h = Math.round(num(m.height, 2, 0.5, 40) * 10) / 10;
    cfg.focus.height = h; state.focus.height = h;
    try { userCfg.focus = Object.assign({}, userCfg.focus || {}, { height: h }); fs.writeFileSync(cfgPath, JSON.stringify(userCfg, null, 2)); } catch (e) { log('config non enregistree:', e.message); }
    state.message = 'Hauteur de cale : ' + h + ' mm';
  },
  override: function (m) { // surcharge GRBL 1.1: vitesse ou puissance, +-10 ou remise a 100 %
    const d = Number(m.delta);
    if ([0, 10, -10, 1, -1].indexOf(d) < 0) return;
    if (m.target === 'feed') cmd('feedOverride', d);
    else if (m.target === 'spindle') cmd('spindleOverride', d);
  },
  macro: function (m) {
    const mc = cfg.macros[Number(m.index)];
    if (!mc) return;
    if (busy()) { state.message = 'Macro refusee: travail en cours'; return; }
    gcode(mc.gcode);
    state.message = 'Macro: ' + mc.name;
  },
  settings: function () { gcode('$$'); },
  power: function (m) {
    if (!cfg.power.enabled) { state.message = 'Arret du Pi desactive (config.power.enabled)'; return; }
    if (m.action === 'shutdown') { log('extinction demandee'); execFile('sudo', ['shutdown', '-h', 'now'], function (e) { if (e) log(e.message); }); }
    if (m.action === 'reboot') { log('redemarrage demande'); execFile('sudo', ['shutdown', '-r', 'now'], function (e) { if (e) log(e.message); }); }
  },
  aux: function (m) {
    if (m.name === 'pump' || m.name === 'fan') gpioSet(m.name, !!m.on);
    if (m.name === 'auto') { state.aux.auto = !!m.on; broadcastSoon(); }
  },
  console: function (m) { // console comme CNCjs : toutes les commandes, avec confirmation pour les commandes a risque
    let line = String(m.line || '').trim();
    if (!line) return;
    let ok = false;
    if (/^CONFIRMER\s+/i.test(line)) { ok = true; line = line.replace(/^CONFIRMER\s+/i, '').trim(); }
    const up = line.toUpperCase().replace(/\s+/g, '');
    const risk = /^\$RST|^\$N=|^G28|^G30|^G38|^G80|^M2|^M30/.test(up);
    if (risk && !ok) { state.message = 'Commande a risque : tape CONFIRMER ' + line; pushConsole('<', 'a confirmer : CONFIRMER ' + line); return; }
    if (/^M[34]/.test(up)) {
      const sv = Number((up.match(/S([0-9.]+)/) || [])[1] || 0);
      const max = Math.round(cfg.machine.sMax * cfg.laser.testMaxPercent / 100);
      if (sv > max && !ok) { state.message = 'Puissance > ' + cfg.laser.testMaxPercent + ' % : tape CONFIRMER ' + line; pushConsole('<', 'a confirmer : CONFIRMER ' + line); return; }
    }
    pushConsole('>', line);
    if (line === '?' || line === '!' || line === '~') { if (socket && socket.connected) socket.emit('write', cfg.cncjs.serialPort, line); return; }
    gcode(line);
  },
  clearconsole: function () { consoleBuf = []; wss.clients.forEach(function (c) { send(c, { type: 'console', lines: [] }); }); },
  endstops: function (m) { // active/desactive les fins de course ($21 limites, $22 retour a l'origine)
    if (PROBE) { state.message = 'Fins de course sur Probe : $21/$22 restent a 0'; return; }
    if (busy() || state.workflow !== 'idle') { state.message = 'Changement refuse: travail en cours'; return; }
    if (state.activeState !== 'Idle') { state.message = 'Changement refuse: machine occupee'; return; }
    const on = !!m.on;
    gcode(['$21=' + (on ? 1 : 0), '$22=' + (on ? 1 : 0)]);
    cfg.board.endstops = on; state.limits.endstops = on;
    try {
      userCfg.board = Object.assign({}, userCfg.board || {}, { endstops: on });
      fs.writeFileSync(cfgPath, JSON.stringify(userCfg, null, 2));
    } catch (e) { log('config non enregistree:', e.message); }
    state.message = 'Fins de course ' + (on ? 'ACTIVEES' : 'DESACTIVEES');
  },
  savelog: function (m) { // enregistre le journal de la console dans logs/ (fichier .txt horodate)
    const text = (consoleBuf.length ? consoleBuf.map(function (l) { return new Date(l.t).toISOString().slice(11, 19) + ' ' + l.dir + ' ' + l.text; }).join('\n') : String(m.text || '')).slice(0, 200000);
    if (!text.trim()) { state.message = 'Journal vide'; return; }
    try {
      const dir = path.join(__dirname, 'logs');
      fs.mkdirSync(dir, { recursive: true });
      const name = 'console-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.txt';
      fs.writeFileSync(path.join(dir, name), text + '\n');
      state.message = 'Journal enregistre : logs/' + name;
    } catch (e) { state.message = 'Enregistrement impossible: ' + e.message; }
  },
  serialconnect: function () { // ouvre le port serie via CNCjs
    manualClosed = false;
    if (!socket || !socket.connected) { state.message = 'CNCjs non connecte'; return; }
    socket.emit('open', cfg.cncjs.serialPort, { baudrate: Number(cfg.cncjs.baudrate), controllerType: cfg.cncjs.controllerType });
    state.message = 'Ouverture du port demandee';
  },
  serialdisconnect: function () { // ferme le port serie (refuse pendant un travail)
    if (!socket || !socket.connected) { state.message = 'CNCjs non connecte'; return; }
    if (busy() || state.workflow !== 'idle') { state.message = 'Fermeture refusee: travail en cours'; return; }
    manualClosed = true;
    socket.emit('close', cfg.cncjs.serialPort);
    state.message = 'Fermeture du port demandee';
  },
  setsetting: function (m) { // reglages modifiables depuis l'ecran (liste blanche, bornes de securite)
    const LIMITS = { 'laser.testMaxPercent': [1, 5], 'laser.testSeconds': [1, 5], 'frame.feed': [500, 4000] };
    const key = String(m.key || ''), r = LIMITS[key];
    if (!r) { state.message = 'Reglage non autorise'; return; }
    const v = Number(m.value);
    if (!(v >= r[0] && v <= r[1])) { state.message = 'Valeur hors limite (' + r[0] + ' a ' + r[1] + ')'; return; }
    const parts = key.split('.');
    cfg[parts[0]][parts[1]] = v;
    if (key === 'laser.testMaxPercent') state.limits.testMaxPercent = v;
    try {
      userCfg[parts[0]] = Object.assign({}, userCfg[parts[0]] || {}, { [parts[1]]: v });
      fs.writeFileSync(cfgPath, JSON.stringify(userCfg, null, 2));
      state.message = 'Reglage enregistre : ' + key + ' = ' + v;
    } catch (e) { state.message = 'Enregistrement impossible: ' + e.message; }
    broadcastSoon();
  },
  upload: function (m) { // reception d'un G-code envoye depuis le navigateur (ex. PC du salon)
    const name = path.basename(String(m.name || '')).replace(/[^\w.\- ]/g, '_');
    if (!/\.(gcode|nc|gc|ngc|tap)$/i.test(name)) { state.message = 'Format refuse (gcode, nc, tap...)'; return; }
    const text = String(m.text || '');
    if (!text.trim()) { state.message = 'Fichier vide'; return; }
    if (text.length > 5000000) { state.message = 'Fichier trop gros (max 5 Mo)'; return; }
    try {
      fs.mkdirSync(cfg.gcodeDir, { recursive: true });
      fs.writeFileSync(path.join(cfg.gcodeDir, name), text);
      state.message = 'Fichier recu : ' + name;
      log('fichier recu : ' + name);
      wss.clients.forEach(function (c) { send(c, { type: 'files', files: listFiles() }); });
    } catch (e) { state.message = 'Ecriture impossible: ' + e.message; }
  },
  grbl_set: function (m) { // ecriture d'un reglage GRBL (liste blanche, bornes, machine a l'arret)
    const LIMITS = { '6': [0, 1], '5': [0, 1], '21': [0, 1], '22': [0, 1], '23': [0, 7], '27': [0, 10], '30': [100, 1000], '32': [0, 1], '100': [1, 1000], '101': [1, 1000], '110': [1, 20000], '111': [1, 20000], '120': [1, 5000], '121': [1, 5000], '130': [1, 1000], '131': [1, 1000] };
    const key = String(m.key || ''), r = LIMITS[key];
    if (!r) { state.message = 'Reglage non autorise'; return; }
    if (busy() || state.workflow !== 'idle') { state.message = 'Reglage refuse: travail en cours'; return; }
    if (state.activeState !== 'Idle') { state.message = 'Reglage refuse: machine occupee'; return; }
    const v = Number(m.value);
    if (!(v >= r[0] && v <= r[1])) { state.message = 'Valeur hors limite (' + r[0] + ' a ' + r[1] + ')'; return; }
    gcode(['$' + key + '=' + v]);
    setTimeout(function () { gcode(['$$']); }, 600);
    state.message = 'Reglage envoye : $' + key + '=' + v;
  },
  syscmd: function (m) { // actions systeme limitees : redemarrage CNCjs, BBR, Pi (avec confirmation)
    const A = { restart_cncjs: 'sudo -n systemctl restart cncjs', restart_bbr: 'sudo -n systemctl restart laser-ui', reboot: 'sudo -n /usr/sbin/reboot' };
    const c = A[String(m.action || '')];
    if (!c) { state.message = 'Action non autorisee'; return; }
    if (busy() || state.workflow !== 'idle') { state.message = 'Action refusee: travail en cours'; return; }
    if (m.action === 'reboot' && m.confirm !== 'oui') { state.message = 'Confirmer le redemarrage'; return; }
    state.message = 'Action envoyee : ' + m.action;
    require('child_process').exec(c, function (e) { if (e) log('erreur action : ' + e.message); });
  },
  files: function (m, ws) { send(ws, { type: 'files', files: listFiles() }); },
  files2: function (m, ws) { // liste detaillee, plus recents en premier
    const list = listFiles().map(function (f) {
      let st = null; try { st = fs.statSync(path.join(cfg.gcodeDir, f)); } catch (e) {}
      return { name: f, size: st ? st.size : 0, mtime: st ? st.mtimeMs : 0 };
    }).sort(function (a, b) { return b.mtime - a.mtime; });
    send(ws, { type: 'files2', files: list });
  },
  peek: function (m, ws) { // apercu d'un fichier SANS le charger
    const name = path.basename(String(m.name || ''));
    if (!/\.(gcode|nc|gc|ngc|tap)$/i.test(name)) return;
    let text;
    try { text = fs.readFileSync(path.join(cfg.gcodeDir, name), 'utf8'); } catch (e) { state.message = 'Lecture impossible: ' + name; return; }
    const pv = buildPreview(text, 3000);
    send(ws, { type: 'peek', name: name, preview: { name: name, bbox: pv.bbox, paths: pv.paths, lines: pv.lines }, out: outOfArea(pv.bbox) });
  },
  load: function (m) {
    const name = path.basename(String(m.name || ''));
    if (!/\.(gcode|nc|gc|ngc|tap)$/i.test(name)) return;
    let text;
    try { text = fs.readFileSync(path.join(cfg.gcodeDir, name), 'utf8'); } catch (e) { state.message = 'Lecture impossible: ' + name; return; }
    if (state.workflow !== 'idle') { state.message = 'Chargement refuse: travail en cours'; return; }
    cmd('gcode:load', name, text, {}, function () {});
    setFile(name, text);
  }
};

// ---------------------------------------------------------------- serveur web + WebSocket
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/health', function (req, res) { res.json({ ok: true, link: state.link, activeState: state.activeState }); });
// ---------------------------------------------------------------- camera : flux de la webcam du Pi relaye par l'interface (meme adresse :3000)
const CAM_BASE = (cfg.camera && cfg.camera.base) || 'http://127.0.0.1:8080';
const CAM_PATHS = (cfg.camera && cfg.camera.path) ? [cfg.camera.path] : ['/?action=stream', '/stream', '/stream.mjpg', '/video', '/mjpeg', '/video_feed', '/'];
let camPath = null, camType = '', camChecked = 0;
function camProbe(i, done) {
  if (i >= CAM_PATHS.length) { camPath = null; return done && done(); }
  const rq = http.get(CAM_BASE + CAM_PATHS[i], { timeout: 3000 }, function (res) {
    const ct = String(res.headers['content-type'] || ''); res.destroy();
    if (res.statusCode === 200 && /multipart\/x-mixed-replace|image\/jpeg/i.test(ct)) { camPath = CAM_PATHS[i]; camType = ct; log('camera trouvee :', CAM_BASE + camPath); return done && done(); }
    camProbe(i + 1, done);
  });
  rq.on('timeout', function () { rq.destroy(); });
  rq.on('error', function () { camProbe(i + 1, done); });
}
function camEnsure(cb) { if (camPath || Date.now() - camChecked < 15000) return cb(); camChecked = Date.now(); camProbe(0, cb); }
setTimeout(function () { camEnsure(function () {}); }, 5000);
app.get('/api/camera', function (req, res) { camEnsure(function () { res.json({ ok: !!camPath, url: camPath ? '/camera.mjpg' : null, source: camPath ? CAM_BASE + camPath : null }); }); });
app.get('/camera.mjpg', function (req, res) {
  camEnsure(function () {
    if (!camPath) { res.status(503).end('camera introuvable'); return; }
    const up = http.get(CAM_BASE + camPath, function (ur) {
      res.writeHead(ur.statusCode, { 'Content-Type': ur.headers['content-type'] || 'multipart/x-mixed-replace', 'Cache-Control': 'no-store', 'Connection': 'close' });
      ur.pipe(res);
    });
    up.on('error', function () { camPath = null; if (!res.headersSent) res.status(502).end('camera injoignable'); else res.end(); });
    req.on('close', function () { up.destroy(); });
  });
});

const server = http.createServer(app);
const wss = new WebSocket.Server({ server: server, path: '/ws' });

function send(ws, obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function sendPreviewAll() {
  const msg = JSON.stringify({ type: 'preview', preview: preview });
  wss.clients.forEach(function (c) { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}
// Journal commun : commandes envoyees (>) et reponses de la carte (<), diffuse a toutes les interfaces
let consoleBuf = [];
function pushConsole(dir, text) {
  if (!text) return;
  const line = { t: Date.now(), dir: dir, text: text };
  consoleBuf.push(line); if (consoleBuf.length > 300) consoleBuf.shift();
  const msg = JSON.stringify({ type: 'console', line: line });
  wss.clients.forEach(function (c) { if (c.readyState === WebSocket.OPEN) c.send(msg); });
}
// Restauration des reglages GRBL apres redemarrage de la carte (sans mouvement, sans deblocage)
const GRBL_RESTORE = { 5: 1, 21: 1, 22: 1, 23: 3, 30: 1000, 32: 1, 100: 80, 101: 80, 130: 300, 131: 300 };
let lastStatus = '';
function restoreGrblSettings() {
  if (!socket || !socket.connected) return;
  if (busy() || state.workflow !== 'idle') { log('restauration des reglages annulee : travail en cours'); return; }
  const user = Object.assign({}, cfg.grblSettings || {});
  if (cfg.board && cfg.board.manualZero) { user[21] = 0; user[22] = 0; }
  const lines = Object.keys(GRBL_RESTORE).map(function (k) {
    return '$' + k + '=' + (user[k] !== undefined ? user[k] : GRBL_RESTORE[k]);
  });
  gcode(lines);
  setTimeout(function () { gcode(['$$']); }, 1000);
  state.message = 'Reglages GRBL restaures apres redemarrage';
  log('reglages GRBL restaures apres redemarrage');
}
let pending = null;
function broadcastSoon() {
  if (pending) return;
  pending = setTimeout(function () {
    pending = null;
    const msg = JSON.stringify({ type: 'state', state: state });
    wss.clients.forEach(function (c) { if (c.readyState === WebSocket.OPEN) c.send(msg); });
  }, 80);
}
wss.on('connection', function (ws) {
  send(ws, { type: 'state', state: state });
  if (preview) send(ws, { type: 'preview', preview: preview });
  send(ws, { type: 'console', lines: consoleBuf });
  ws.on('message', function (raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.type !== 'cmd' || !Object.prototype.hasOwnProperty.call(handlers, m.cmd)) return;
    try { handlers[m.cmd](m, ws); } catch (e) { log('erreur commande', m.cmd, e.message); }
    broadcastSoon();
  });
});
// efface le message affiche apres quelques secondes
setInterval(function () { if (state.message) { state.message = ''; broadcastSoon(); } }, 6000);

originPublish();
state.pointer.dx = cfg.pointer.dx; state.pointer.dy = cfg.pointer.dy; state.focus.height = cfg.focus.height;
// ---------------------------------------------------------------- fichiers recus du PC (LaserGRBL -> partage L:) : charges tout seuls
state.recv = { n: 0, name: '' };
const recvTimers = {};
function recvCheck(f, prevSize) {
  let st; try { st = fs.statSync(path.join(cfg.gcodeDir, f)); } catch (e) { return; }
  if (st.size !== prevSize) { setTimeout(function () { recvCheck(f, st.size); }, 1000); return; } // attend la fin de la copie
  if (!st.size) return;
  if (state.workflow !== 'idle') { state.message = 'Fichier recu : ' + f + ' (a charger apres le travail en cours)'; broadcastSoon(); return; }
  handlers.load({ name: f });
  state.recv = { n: state.recv.n + 1, name: f };
  state.message = 'Fichier recu du PC : ' + f + ' - pret a lancer';
  broadcastSoon();
}
try {
  fs.mkdirSync(cfg.gcodeDir, { recursive: true });
  fs.watch(cfg.gcodeDir, function (ev, f) {
    if (!f || !/\.(gcode|nc|gc|ngc|tap)$/i.test(f) || /^[_.~]/.test(f)) return;
    clearTimeout(recvTimers[f]);
    recvTimers[f] = setTimeout(function () { delete recvTimers[f]; recvCheck(f, -1); }, 1500);
  });
} catch (e) { log('surveillance du dossier gcode impossible :', e.message); }

server.listen(cfg.uiPort, cfg.listen, function () { log('interface laser: http://' + cfg.listen + ':' + cfg.uiPort); connectCnc(); });
process.on('SIGINT', function () { try { gcode('M5'); } catch (e) {} process.exit(0); });
process.on('SIGTERM', function () { try { gcode('M5'); } catch (e) {} process.exit(0); });
