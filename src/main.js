import { WebSerialTransport } from './grbl/serial.js';
import { GrblController } from './grbl/controller.js';
import { DEFAULT_BED, KEY_JOGS, clampJogStep, edgeDistance, inBed, keyFeed } from './grbl/jogging.js';

const machine = { bed: { ...DEFAULT_BED }, maxRate: 10000 };

const $ = (id) => document.getElementById(id);
$('version').textContent = window.__WEBGRBL_VERSION__ ?? 'dev';

// --- environment checks ---------------------------------------------------
const checks = [
  ['Secure context (HTTPS or localhost)', window.isSecureContext],
  ['Web Serial API available', WebSerialTransport.supported],
];
$('status').innerHTML = checks
  .map(([name, ok]) => `<li class="${ok ? 'ok' : 'bad'}">${ok ? '✔' : '✘'} ${name}</li>`)
  .join('');
if (!WebSerialTransport.supported) $('connect').disabled = true;

// --- console log ----------------------------------------------------------
const logEl = $('log');
const logLines = [];
function log(cls, text) {
  const stamp = new Date().toLocaleTimeString('en-GB');
  logLines.push(`${stamp} ${cls === 'tx' ? '>' : cls === 'err' ? '!' : '<'} ${text}`);
  const div = document.createElement('div');
  div.className = cls;
  div.textContent = (cls === 'tx' ? '> ' : '') + text;
  const stick = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 20;
  logEl.append(div);
  while (logEl.childElementCount > 2000) logEl.firstChild.remove();
  if (stick) logEl.scrollTop = logEl.scrollHeight;
}
$('clearlog').onclick = () => { logEl.textContent = ''; logLines.length = 0; };
$('savelog').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([logLines.join('\n') + '\n'], { type: 'text/plain' }));
  a.download = `webgrbl-log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
  a.click();
  URL.revokeObjectURL(a.href);
};

// --- connection -----------------------------------------------------------
let firstStatusLogged = false;
let transport = null;
let ctrl = null;

const needsConn = () => document.querySelectorAll('[data-jog],[data-q],#jogstop,#home,#unlock,#hold,#resume,#reset,#cmd,#send,#disconnect');
function setConnected(on) {
  needsConn().forEach((el) => (el.disabled = !on));
  $('connect').disabled = on || !WebSerialTransport.supported;
  $('baud').disabled = on;
  $('conninfo').textContent = on ? 'Connected' : 'Not connected';
  if (!on) {
    for (const id of ['state', 'px', 'py', 'pz']) $(id).textContent = '-';
  }
}

$('connect').onclick = async () => {
  try {
    transport = new WebSerialTransport({ baudRate: Number($('baud').value) });
    ctrl = new GrblController(transport);
    ctrl.on('line', ({ dir, text }) => log(dir, text));
    ctrl.on('alarm', () => {});
    ctrl.on('status', (s) => {
      $('state').textContent = s.state + (s.substate !== null ? `:${s.substate}` : '');
      $('state').className = s.state === 'Alarm' ? 'bad' : s.state === 'Idle' ? 'ok' : '';
      const fmt3 = (a) => (a ? a.map((v) => v.toFixed(3)).join(', ') : '-');
      $('mpos').textContent = fmt3(s.mpos);
      $('wco').textContent = fmt3(ctrl.wco);
      if (!firstStatusLogged) { firstStatusLogged = true; log('fw', `first status report: ${ctrl.lastRawStatus}`); }
      const p = s.wpos ?? [];
      ['px', 'py', 'pz'].forEach((id, i) => ($(id).textContent = p[i] !== undefined ? p[i].toFixed(3) : '-'));
    });
    transport.onClose = () => { held = null; ctrl?.stopPolling(); setConnected(false); log('err', 'Port closed'); };
    transport.onError = (e) => log('err', `Serial error: ${e.message}`);
    await transport.connect();
    setConnected(true);
    log('rx', `Opened port at ${transport.baudRate} baud`);
    ctrl.startPolling();
    // GRBL may not greet on open; poke it so we see status immediately.
    ctrl.requestStatus();
    // Learn the real bed size and speed limit from the controller.
    ctrl.readSettings().then((st) => {
      machine.bed = { x: st[130] || DEFAULT_BED.x, y: st[131] || DEFAULT_BED.y };
      machine.maxRate = st[110] || 10000;
      log('rx', `Bed ${machine.bed.x} × ${machine.bed.y} mm, max rate ${machine.maxRate} mm/min`);
    }).catch((e) => log('err', `Could not read settings: ${e.message}`));
  } catch (e) {
    log('err', `Connect failed: ${e.message}`);
    setConnected(false);
  }
};
$('disconnect').onclick = async () => { ctrl?.stopPolling(); await transport?.disconnect(); };

// --- commands --------------------------------------------------------------
async function send(cmd) {
  try { await ctrl.command(cmd); } catch (e) { log('err', e.message); }
}
$('send').onclick = () => { const v = $('cmd').value.trim(); if (v) { send(v); $('cmd').value = ''; } };
$('cmd').onkeydown = (e) => { if (e.key === 'Enter') $('send').click(); };
document.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => send(b.dataset.q)));

$('home').onclick = () => send('$H');
$('unlock').onclick = () => send('$X');
$('hold').onclick = () => ctrl.feedHold();
$('resume').onclick = () => ctrl.cycleStart();
$('reset').onclick = () => ctrl.softReset();

// --- jog -------------------------------------------------------------------
function outsideBedMessage(mpos) {
  return `Jog blocked: reported machine position (${mpos.map((v) => v.toFixed(3)).join(', ')}) is outside the expected 0–${machine.bed.x} × 0–${machine.bed.y} mm range, so bed limits can't be trusted. Type $J= commands in the console instead.`;
}
const feedSlow = () => Number($('feedslow').value) || 1000;
const feedRapid = () => Number($('feedrapid').value) || 8000;

document.querySelectorAll('[data-jog]').forEach((b) => {
  b.onclick = async () => {
    const [dx, dy] = b.dataset.jog.split(',').map(Number);
    const step = Number($('step').value);
    const mpos = ctrl.status?.mpos;
    if (!mpos) { log('err', 'Position not known yet'); return; }
    if (!inBed(mpos, machine.bed)) { log('err', outsideBedMessage(mpos)); return; }
    const move = clampJogStep(mpos, { x: dx * step, y: dy * step }, machine.bed);
    log('fw', `pad jog: MPos ${mpos.map((v) => v.toFixed(3)).join(', ')}, bed ${machine.bed.x}×${machine.bed.y}, wanted ${JSON.stringify({ x: dx * step, y: dy * step })}, allowed ${JSON.stringify(move)}`);
    if (!Object.keys(move).length) { log('err', 'Jog blocked: no room before the bed edge (see MPos above)'); return; }
    try { await ctrl.jog({ ...move, feed: keyFeed({ shift: true, slow: feedSlow(), rapid: feedRapid(), maxRate: machine.maxRate }) }); }
    catch (e) { log('err', e.message); }
  };
});
$('jogstop').onclick = () => ctrl.jogCancel();

// --- keyboard jog: hold an arrow to move, release to stop -------------------
let held = null; // key currently jogging

function startHoldJog(key, shift) {
  const { axis, sign } = KEY_JOGS[key];
  const s = ctrl.status;
  if (!s?.mpos) return log('err', 'Jog ignored: no position report from the machine yet');
  if (s.state !== 'Idle') {
    // not while running, holding, homing or in alarm
    return log('err', `Jog ignored: machine state is ${s.state}${s.state === 'Alarm' ? ' (press Unlock or Home)' : ''}`);
  }
  if (!inBed(s.mpos, machine.bed)) return log('err', outsideBedMessage(s.mpos));
  const dist = edgeDistance(s.mpos, axis, sign, machine.bed);
  log('fw', `key jog ${axis.toUpperCase()}${sign > 0 ? '+' : '-'}: MPos ${s.mpos.map((v) => v.toFixed(3)).join(', ')}, bed ${machine.bed.x}×${machine.bed.y}, room ${dist.toFixed(1)} mm`);
  if (dist < 0.05) return log('err', `Jog ignored: already at the ${axis.toUpperCase()}${sign > 0 ? '+' : '-'} bed edge`);
  const feed = keyFeed({ shift, slow: feedSlow(), rapid: feedRapid(), maxRate: machine.maxRate });
  held = key;
  try {
    ctrl.jog({ [axis]: sign * dist, feed }).catch((e) => log('err', e.message));
  } catch (e) {
    held = null;
    log('err', e.message);
  }
}
function stopHoldJog() {
  if (!held) return;
  held = null;
  ctrl.jogCancel();
}

const typingTarget = (t) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(t?.tagName);
window.addEventListener('keydown', (e) => {
  if (!ctrl || !(e.code in KEY_JOGS) || typingTarget(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  if (e.repeat || held || $('connect').disabled === false) return;
  startHoldJog(e.code, e.shiftKey);
});
window.addEventListener('keyup', (e) => { if (e.code === held) stopHoldJog(); });
// Safety: if focus leaves the page, a key-up may never arrive. Stop immediately.
window.addEventListener('blur', stopHoldJog);
document.addEventListener('visibilitychange', () => { if (document.hidden) stopHoldJog(); });
// Don't leave focus on form controls, where arrow keys would change the value instead of jogging.
$('step').onchange = (e) => e.target.blur();
['feedslow', 'feedrapid'].forEach((id) => ($(id).onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); }));
