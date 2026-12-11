import { WebSerialTransport } from './grbl/serial.js';
import { GrblController } from './grbl/controller.js';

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
      const p = s.wpos ?? [];
      ['px', 'py', 'pz'].forEach((id, i) => ($(id).textContent = p[i] !== undefined ? p[i].toFixed(3) : '-'));
    });
    transport.onClose = () => { ctrl?.stopPolling(); setConnected(false); log('err', 'Port closed'); };
    transport.onError = (e) => log('err', `Serial error: ${e.message}`);
    await transport.connect();
    setConnected(true);
    log('rx', `Opened port at ${transport.baudRate} baud`);
    ctrl.startPolling();
    // GRBL may not greet on open; poke it so we see status immediately.
    ctrl.requestStatus();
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
document.querySelectorAll('[data-jog]').forEach((b) => {
  b.onclick = async () => {
    const [dx, dy] = b.dataset.jog.split(',').map(Number);
    const step = Number($('step').value);
    const feed = Number($('jogfeed').value) || 1000;
    const move = {};
    if (dx) move.x = dx * step;
    if (dy) move.y = dy * step;
    try { await ctrl.jog({ ...move, feed }); } catch (e) { log('err', e.message); }
  };
});
$('jogstop').onclick = () => ctrl.jogCancel();
