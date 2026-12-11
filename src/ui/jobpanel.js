import { MODES, loadOps, saveOps, newOp, suggestLayers, opWarnings } from '../job/operations.js';
import { generateJob } from '../job/gcode.js';
import { unionBox } from '../canvas/scene.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtTime = (sec) => {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
};
const swatch = (layer) => (/^#[0-9a-f]{6}$/i.test(layer) ? layer : '#888');

export function createJobPanel({ $, scene, view, machine, getMachine, getCtrl, log }) {
  let ops = loadOps();
  let startedAt = 0;
  let job = null, jobError = null, running = false, connected = false, timer = null, lastKey = null;

  const layersInScene = () => [...new Set(scene.objects.filter((o) => o.kind === 'vector').flatMap((o) => o.paths.map((p) => p.layer)))];
  const limits = () => ({ maxRate: machine.maxRate, sMax: machine.sMax });

  // --- operation cards -------------------------------------------------------
  function renderOps() {
    const layers = layersInScene();
    $('ops').innerHTML = ops.map((op) => {
      const names = [...new Set([...layers, ...(op.layer && !layers.includes(op.layer) ? [op.layer] : [])])];
      const layerOptions = ['<option value="">(none)</option>', ...names.map((l) => `<option value="${esc(l)}"${l === op.layer ? ' selected' : ''}>${esc(l)}${layers.includes(l) ? '' : ' (not in scene)'}</option>`)].join('');
      const modeOptions = Object.entries(MODES).map(([k, v]) => `<option value="${k}"${k === op.mode ? ' selected' : ''}>${v}</option>`).join('');
      return `<div class="opcard${op.enabled ? '' : ' off'}" data-id="${op.id}">
        <div class="ophead">
          <input type="checkbox" class="op-enabled" title="Include in job"${op.enabled ? ' checked' : ''}>
          <input class="op-name" value="${esc(op.name)}">
          <select class="op-mode">${modeOptions}</select>
          <button class="op-del" title="Remove operation">✕</button>
        </div>
        <div class="oprow">
          <label>Layer <select class="op-layer">${layerOptions}</select></label>
          <span class="swatch" style="background:${swatch(op.layer)}"></span>
          <label>Power S <input type="number" class="op-power" min="0" max="${machine.sMax}" step="10" value="${op.power}"></label><span class="dim pct"></span>
          <label>Speed <input type="number" class="op-speed" min="1" step="100" value="${op.speed}"> mm/min</label><span class="dim feedinfo"></span>
          <label>Passes <input type="number" class="op-passes" min="1" step="1" value="${op.passes}"></label>
          ${op.mode === 'fill' ? `<label>Line interval <input type="number" class="op-interval" min="0.02" step="0.01" value="${op.interval}"> mm</label>` : ''}
        </div>
        <div class="opwarn"></div>
      </div>`;
    }).join('');
    document.querySelectorAll('#ops .opcard').forEach((card) => updateCardInfo(card, ops.find((o) => o.id == card.dataset.id)));
  }

  function updateCardInfo(card, op) {
    card.querySelector('.pct').textContent = `${Math.round((op.power / machine.sMax) * 100)}%`;
    card.querySelector('.feedinfo').textContent = `${(op.speed / 60).toFixed(1)} mm/s`;
    card.querySelector('.opwarn').innerHTML = opWarnings(op, limits()).map((w) => `<div>⚠ ${esc(w)}</div>`).join('');
    card.classList.toggle('off', !op.enabled);
    card.querySelector('.swatch').style.background = swatch(op.layer);
  }

  $('ops').addEventListener('input', onEdit);
  $('ops').addEventListener('change', onEdit);
  function onEdit(e) {
    const card = e.target.closest('.opcard');
    if (!card) return;
    const op = ops.find((o) => o.id == card.dataset.id);
    const t = e.target, c = t.classList;
    if (c.contains('op-enabled')) op.enabled = t.checked;
    else if (c.contains('op-name')) op.name = t.value;
    else if (c.contains('op-layer')) op.layer = t.value || null;
    else if (c.contains('op-power')) op.power = Number(t.value);
    else if (c.contains('op-speed')) op.speed = Number(t.value);
    else if (c.contains('op-passes')) op.passes = Math.max(1, Math.round(Number(t.value)) || 1);
    else if (c.contains('op-interval')) op.interval = Number(t.value);
    else if (c.contains('op-mode') && e.type === 'change') { op.mode = t.value; renderOps(); }
    else return;
    updateCardInfo(card, op);
    saveOps(ops);
    schedule();
  }
  $('ops').addEventListener('click', (e) => {
    if (!e.target.classList.contains('op-del')) return;
    const id = e.target.closest('.opcard').dataset.id;
    ops = ops.filter((o) => o.id != id);
    saveOps(ops); renderOps(); schedule();
  });
  $('addop').onclick = () => { ops.push(newOp({ name: 'Operation', mode: 'cut', power: 1000, speed: 6000 })); saveOps(ops); renderOps(); schedule(); };

  // --- job generation ----------------------------------------------------------
  function schedule() {
    view.job = null;
    view.invalidate();
    clearTimeout(timer);
    timer = setTimeout(refresh, 120);
  }

  function refresh() {
    const { bed, origin } = getMachine();
    job = null; jobError = null;
    try {
      job = generateJob({ objects: scene.objects, ops, bed, origin, maxRate: machine.maxRate, sMax: machine.sMax, accel: machine.accel });
      if (!job.stats.ops.length) job = null;
    } catch (e) { jobError = e.message; }
    view.job = job && $('showpath').checked ? job.preview : null;
    view.invalidate();
    renderSummary();
    updateButtons();
  }

  function renderSummary() {
    const el = $('jobsummary');
    const parts = [];
    if (jobError) parts.push(`<div class="bad">✘ ${esc(jobError)}</div>`);
    else if (!job) parts.push('<div class="dim">No job yet: import a design and assign its colour layers to operations above.</div>');
    else {
      parts.push(`<div><b>${job.stats.lineCount}</b> lines · estimated <b>${fmtTime(job.stats.estSeconds)}</b> · ${job.stats.ops.map((o) => `${esc(o.name)} ${fmtTime(o.seconds)}`).join(' → ')}</div>`);
      for (const w of job.warnings) parts.push(`<div class="warn">⚠ ${esc(w)}</div>`);
    }
    if (scene.objects.some((o) => o.kind === 'image')) parts.push('<div class="dim">Images are not part of the job yet (raster engraving is next).</div>');
    el.innerHTML = parts.join('');
  }

  function setProgress(frac, text) {
    $('jobprogress').value = frac;
    $('jobpct').textContent = text;
  }
  function setRunning(on) {
    running = on;
    document.body.classList.toggle('running', on);
    view.locked = on;
    updateButtons();
  }

  function updateButtons() {
    $('runjob').disabled = !(connected && job && !running);
    $('abortjob').disabled = !running;
    $('frame').disabled = !(connected && !running && scene.objects.length);
    $('setzero').disabled = !(connected && !running);
    $('dlgcode').disabled = !job;
  }

  // --- actions --------------------------------------------------------------------
  const status = (text, cls = 'dim') => { const el = $('jobstatus'); el.textContent = text; el.className = cls; };

  $('showpath').onchange = refresh;
  $('dlgcode').onclick = () => {
    if (!job) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([job.lines.join('\n') + '\n'], { type: 'text/plain' }));
    a.download = `webgrbl-job-${new Date().toISOString().replace(/[:.]/g, '-')}.gcode`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  async function frame() {
    const ctrl = getCtrl();
    if (!ctrl || ctrl.status?.state !== 'Idle') return status(`Frame needs the machine Idle (state: ${ctrl?.status?.state ?? 'unknown'})`, 'bad');
    const box = unionBox(scene.objects);
    const { bed, origin } = getMachine();
    const tol = 0.01;
    if (box.x0 < origin[0] - tol || box.y0 < origin[1] - tol || box.x1 > origin[0] + bed.x + tol || box.y1 > origin[1] + bed.y + tol) return status('Frame cancelled: something is outside the bed', 'bad');
    const feed = Math.min(6000, machine.maxRate);
    status(`Framing ${(box.x1 - box.x0).toFixed(1)} × ${(box.y1 - box.y0).toFixed(1)} mm (laser off)…`);
    try {
      for (const [x, y] of [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1], [box.x0, box.y0]]) await ctrl.jog({ x, y, absolute: true, feed });
      status('Framing queued: the head traces the outline with the laser off');
    } catch (e) { status(`Frame failed: ${e.message}`, 'bad'); }
  }
  $('frame').onclick = frame;

  $('setzero').onclick = async () => {
    const ctrl = getCtrl();
    if (!ctrl || ctrl.status?.state !== 'Idle') return status('Set zero needs the machine Idle', 'bad');
    try {
      await ctrl.command('G10 L20 P1 X0 Y0');
      ctrl.requestStatus(); setTimeout(() => ctrl.requestStatus(), 300);
      status('Work zero set at the current head position');
    } catch (e) { status(`Set zero failed: ${e.message}`, 'bad'); }
  };

  $('runjob').onclick = () => {
    const ctrl = getCtrl();
    const problems = [];
    if (!ctrl) problems.push('Not connected');
    else if (ctrl.status?.state !== 'Idle') problems.push(`Machine state is ${ctrl.status?.state ?? 'unknown'}; it must be Idle`);
    if (machine.laserMode !== 1) problems.push('Laser mode ($32) is not enabled or not known');
    if (!job) problems.push(jobError ?? 'There is nothing to run');
    if (problems.length) return status(`Can't run: ${problems.join('; ')}`, 'bad');
    const pts = job.preview.burn.flatMap((b) => b.pts);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const msg = `Run this job?\n\n${job.stats.lineCount} lines, about ${fmtTime(job.stats.estSeconds)}\nArea: X ${Math.min(...xs).toFixed(1)}…${Math.max(...xs).toFixed(1)}, Y ${Math.min(...ys).toFixed(1)}…${Math.max(...ys).toFixed(1)} mm\n${job.stats.ops.map((o) => `• ${o.name}: ${o.mode}`).join('\n')}\n\nThe laser will fire. Check: material in place, focus set, air assist on, eye protection, and stay with the machine.`;
    if (!confirm(msg)) return;
    startedAt = Date.now();
    setProgress(0, '0%');
    $('jobprogress').hidden = false;
    setRunning(true);
    status('Running…');
    try { ctrl.run(job.lines); } catch (e) { setRunning(false); status(`Could not start: ${e.message}`, 'bad'); }
  };

  $('abortjob').onclick = () => {
    const ctrl = getCtrl();
    ctrl?.softReset();
    setRunning(false);
    status('Aborted: laser stopped. The machine may need unlocking or homing before the next move.', 'bad');
  };

  // --- wiring ---------------------------------------------------------------------
  function syncLayers() {
    const layers = layersInScene();
    const key = layers.join('|');
    if (key === lastKey) return;
    lastKey = key;
    ops = suggestLayers(layers, ops);
    saveOps(ops);
    renderOps();
  }
  scene.onChange(() => { syncLayers(); schedule(); });
  renderOps();
  refresh();

  return {
    refresh,
    renderOps,
    setConnected(on) { connected = on; if (!on && running) setRunning(false); updateButtons(); },
    get running() { return running; },
    attach(ctrl) {
      ctrl.on('progress', ({ acked, total }) => {
        const f = acked / total, el = (Date.now() - startedAt) / 1000;
        const left = f > 0.02 ? el * (1 - f) / f : job?.stats.estSeconds * (1 - f);
        setProgress(f, `${Math.round(f * 100)}%`);
        status(`Running… line ${acked} of ${total} · ${fmtTime(el)} elapsed · about ${fmtTime(left)} left`);
      });
      ctrl.on('done', () => { setRunning(false); setProgress(1, '100%'); status(`Job finished in ${fmtTime((Date.now() - startedAt) / 1000)}`, 'ok'); });
      ctrl.on('streamError', (e) => {
        ctrl.feedHold(); // stop motion and laser; the controller still has buffered lines
        status(`Stopped on controller error at line ${e.index + 1}: ${e.message}. Held: press Resume to continue or Abort/Reset to cancel.`, 'bad');
      });
      ctrl.on('alarm', () => { if (running) { setRunning(false); status('Job stopped by a controller alarm', 'bad'); } });
      ctrl.on('reset', () => { if (running) { setRunning(false); status('Controller reset during the job', 'bad'); } });
    },
  };
}
