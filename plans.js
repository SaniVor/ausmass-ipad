// PDF-Pläne je Projekt (iPad-Zusatz, Android hat das nicht): ablegen, nach Geschoss ordnen, ansehen,
// darauf notieren (Stift, Text, Radierer) und exportieren. Die Bibliotheken werden erst hier bei Bedarf geladen.
const PDFJS_URL = new URL('./lib/pdfjs-4.10.38/pdf.min.mjs', import.meta.url).href;
const WORKER_URL = new URL('./lib/pdfjs-4.10.38/pdf.worker.min.mjs', import.meta.url).href;
const PDFLIB_URL = new URL('./lib/pdf-lib-1.17.1/pdf-lib.esm.min.js', import.meta.url).href;
const MAX_BYTES = 60 * 1024 * 1024;
const FLOORS = ['UG', 'EG', '1. OG', '2. OG', '3. OG', '4. OG', 'DG'];
// Farbkreise im Fenster «Stift»/«Text» und Zusatzfarben hinter dem mehrfarbigen Kreis.
const COLORS = [['#000000', 'Schwarz'], ['#d32f2f', 'Rot'], ['#2e7d32', 'Grün'], ['#1565c0', 'Blau'], ['#7b1fa2', 'Violett']];
const MORE_COLORS = [['#ef6c00', 'Orange'], ['#f9a825', 'Gelb'], ['#d81b60', 'Magenta'], ['#00897b', 'Türkis'], ['#039be5', 'Hellblau'], ['#6d4c41', 'Braun'],
  ['#757575', 'Grau'], ['#b0bec5', 'Hellgrau'], ['#8e0000', 'Dunkelrot'], ['#1b5e20', 'Dunkelgrün'], ['#0d47a1', 'Dunkelblau'], ['#ffffff', 'Weiss']];
// Stärke bzw. Schriftgrösse in PDF-Punkten (wie im exportierten PDF). Bisherige Stufen: dünn/mittel/dick = 1/2/4 pt bzw. Text 8/12/18 pt.
const RANGES = { pen: { min: 0.5, max: 10, step: 0.5, fallback: 2 }, text: { min: 6, max: 48, step: 1, fallback: 12 } };

let ctx = null;
export function initPlans(context) { ctx = context; }

// ---------- Bibliotheken ----------

let pdfjsLoading = null, pdfWorker = null;
export let workerMode = null; // 'worker' (eigener Thread) oder 'main' (Rückfall auf den Hauptthread)

function pdfjs() {
  if (!pdfjsLoading) {
    pdfjsLoading = (async () => {
      const lib = await import(PDFJS_URL);
      lib.GlobalWorkerOptions.workerSrc = WORKER_URL;
      // pdf.js versucht einen Modul-Worker; scheitert er (z. B. unter ausmass://), läuft es auf dem Hauptthread.
      try {
        pdfWorker = new lib.PDFWorker({ name: 'ausmass-pdf' });
        await pdfWorker.promise;
        workerMode = pdfWorker._webWorker ? 'worker' : 'main';
      } catch (error) {
        console.warn('PDF-Worker nicht verfügbar, Hauptthread wird verwendet.', error);
        globalThis.pdfjsWorker = await import(WORKER_URL);
        pdfWorker = new lib.PDFWorker({ name: 'ausmass-pdf-main' });
        await pdfWorker.promise;
        workerMode = 'main';
      }
      return lib;
    })();
    pdfjsLoading.catch(() => { pdfjsLoading = null; });
  }
  return pdfjsLoading;
}

async function openDocument(bytes) {
  const lib = await pdfjs();
  // Kopie übergeben: pdf.js übernimmt den Speicher an den Worker.
  return lib.getDocument({ data: bytes.slice(), worker: pdfWorker, isEvalSupported: false, useSystemFonts: true, stopAtErrors: false }).promise;
}

const pdfLib = () => import(PDFLIB_URL);

// ---------- Geschoss ----------

export function suggestFloor(fileName) {
  const text = ` ${String(fileName).replace(/\.pdf$/i, '').toUpperCase()} `;
  const edge = '[^A-Z0-9ÄÖÜ]';
  let match = new RegExp(`${edge}(\\d)\\s?\\.?\\s?OG(?![A-Z])`).exec(text) || new RegExp(`${edge}OG\\s?\\.?\\s?(\\d)(?!\\d)`).exec(text);
  if (match) return `${match[1]}. OG`;
  if (new RegExp(`${edge}(\\d\\.?\\s?)?(UG|KG|KELLER)(?![A-Z])`).test(text)) return 'UG';
  if (new RegExp(`${edge}EG(?![A-Z])`).test(text) || /ERDGESCHOSS/.test(text)) return 'EG';
  if (new RegExp(`${edge}(DG|DACH|ATTIKA)(?![A-Z])`).test(text)) return 'DG';
  return '';
}

// Reihenfolge von unten nach oben: UG-Varianten, EG, 1. OG, 2. OG …, DG/Attika, danach übrige alphabetisch.
function floorRank(floor) {
  const text = String(floor).toUpperCase().replace(/[\s.]/g, '');
  if (!text) return [9, 0, ''];
  let match = /^(\d*)(UG|KG|KELLER)(\d*)$/.exec(text);
  if (match) return [0, -Number(match[1] || match[3] || 1), ''];
  if (/^(EG|ERDGESCHOSS)$/.test(text)) return [1, 0, ''];
  match = /^(\d+)OG$/.exec(text) || /^OG(\d+)$/.exec(text);
  if (match) return [2, Number(match[1]), ''];
  if (text === 'OG') return [2, 1, ''];
  if (/^(DG|DACHGESCHOSS|DACH|ATTIKA)$/.test(text)) return [3, 0, ''];
  return [4, 0, String(floor).toLocaleLowerCase('de-CH')];
}
const compareFloors = (a, b) => { const x = floorRank(a), y = floorRank(b); return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2], 'de-CH'); };

function floorDialog(title, fileName, current) {
  return new Promise(resolve => {
    let chosen = current, done = false;
    const finish = value => { if (done) return; done = true; resolve(value); };
    const custom = current && !FLOORS.includes(current) ? current : '';
    const dialog = ctx.appDialog(title, `<p>${ctx.escape(fileName)}</p><div class="plan-floors">${FLOORS.map(floor => `<button type="button" class="secondary-button" data-floor="${floor}" aria-pressed="${floor === current}">${floor}</button>`).join('')}</div>
      <div class="android-field"><label for="plan-floor-other">Anderes Geschoss</label><input id="plan-floor-other" maxlength="60" autocomplete="off" value="${ctx.escape(custom)}"></div>`, []);
    const input = dialog.find('#plan-floor-other');
    const mark = () => dialog.dialog.querySelectorAll('[data-floor]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.floor === chosen)));
    dialog.dialog.querySelectorAll('[data-floor]').forEach(button => { button.onclick = () => { chosen = button.dataset.floor; input.value = ''; mark(); }; });
    input.addEventListener('input', () => { chosen = input.value.trim(); mark(); });
    dialog.dialog.addEventListener('close', () => finish(null));
    dialog.setButtons([
      { label: 'Abbrechen', action: () => dialog.close() },
      { label: 'Übernehmen', action: () => { const value = chosen.trim(); finish(value); dialog.close(); } }
    ]);
  });
}

// ---------- Liste der Pläne ----------

let list = { projectId: null, parent: 'captures', status: '' };
let viewer = null;
export const plansOf = projectId => (ctx.getWorkspace().plans ?? []).filter(plan => plan.projectId === projectId);
const hasNotes = notes => !!notes && Object.values(notes.pages ?? {}).some(page => page.strokes?.length || page.texts?.length);
const dayDate = value => { const d = new Date(value), two = n => String(n).padStart(2, '0'); return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()}`; };

export function openPlans(projectId, parent) {
  keepProject(projectId);
  list = { projectId, parent, status: '' };
  viewer = null;
  ctx.showPage('plans');
}

export function renderPlansPage(main) {
  if (viewer) { renderViewer(main); return; }
  closePanel();
  const project = ctx.getWorkspace().projects.find(entry => entry.id === list.projectId);
  if (!project) { ctx.navigate('projects'); return; }
  const plans = plansOf(project.id);
  const groups = new Map();
  for (const plan of [...plans].sort((a, b) => compareFloors(a.floor, b.floor) || a.name.localeCompare(b.name, 'de-CH'))) {
    const key = plan.floor || 'Ohne Geschoss';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(plan);
  }
  const back = list.parent === 'projects' ? 'Projekte' : 'Aufnahmen';
  main.innerHTML = `<div class="android-title room-title-row"><div><h1>${ctx.escape(project.name)}</h1><p>Pläne (PDF)</p></div><button type="button" class="text-button" data-plans-back>${back}</button></div>
    <div class="editor-actions"><button type="button" class="primary-button" data-plans-add>PDF hinzufügen</button>${officeServer()
      ? '<button type="button" class="secondary-button" data-plans-server>Mit Büro-Server verbinden</button>'
      : '<button type="button" class="text-button" data-plans-server-setup>Büro-Server einrichten</button>'}</div>
    <p data-plans-status ${list.status ? '' : 'hidden'} style="white-space:pre-line">${ctx.escape(list.status)}</p>
    ${plans.length ? '' : '<p>Noch keine Pläne. Füge ein PDF aus «Dateien» hinzu.</p>'}
    ${[...groups].map(([floor, entries]) => `<h2 class="section-heading">${ctx.escape(floor)}</h2><div class="stack-actions">${entries.map(plan => `
      <div class="card plan-row" data-plan="${plan.id}"><div><strong>${ctx.escape(plan.name)}</strong><p class="help-text" style="margin:4px 0 0">${plan.pages} ${plan.pages === 1 ? 'Seite' : 'Seiten'} · ${dayDate(plan.addedAt)}<span data-plan-notes hidden> · mit Notizen</span></p></div>
      <div class="editor-actions"><button type="button" class="primary-button" data-plan-open>Öffnen</button><button type="button" class="text-button" data-plan-floor>Geschoss ändern</button><button type="button" class="text-button" data-plan-rename>Umbenennen</button><button type="button" class="text-button" data-plan-delete>Löschen</button></div></div>`).join('')}</div>`).join('')}`;
  main.querySelector('[data-plans-back]').onclick = () => ctx.navigate(list.parent);
  main.querySelector('[data-plans-add]').onclick = () => pickFiles(project.id);
  const server = main.querySelector('[data-plans-server]'), setup = main.querySelector('[data-plans-server-setup]');
  if (server) server.onclick = () => connectOfficeServer();
  if (setup) setup.onclick = () => ctx.navigate('settings');
  for (const plan of plans) {
    const row = main.querySelector(`[data-plan="${plan.id}"]`);
    row.querySelector('[data-plan-open]').onclick = () => openViewer(plan.id);
    row.querySelector('[data-plan-floor]').onclick = () => changeFloor(plan.id);
    row.querySelector('[data-plan-rename]').onclick = () => renamePlan(plan.id);
    row.querySelector('[data-plan-delete]').onclick = () => deletePlan(plan.id);
    ctx.getNotes(plan.id).then(notes => { if (hasNotes(notes) && row.isConnected) row.querySelector('[data-plan-notes]').hidden = false; }).catch(() => {});
  }
}

function setListStatus(text) {
  list.status = text;
  const line = document.querySelector('[data-plans-status]');
  if (line) { line.textContent = text; line.hidden = !text; }
}

// ---------- Büro-Server ----------
// Die App spricht den Server nicht selbst an: iPadOS bindet ihn in «Dateien» ein, danach erscheint er im Dateifenster.
// Die Adresse bleibt nur auf diesem Gerät (nicht in Sicherung oder Export).
const SERVER_KEY = 'ausmass-buero-server';
export function officeServer() {
  try { return localStorage.getItem(SERVER_KEY) || ''; } catch { return ''; }
}
export function saveOfficeServer(address) {
  try { if (address) localStorage.setItem(SERVER_KEY, address); else localStorage.removeItem(SERVER_KEY); } catch { /* unkritisch */ }
}
// smb://host[:port][/pfad]; «smb://» wird ergänzt, «\» wird zu «/». '' = leer (löschen), null = ungültig.
export function normalizeServer(input) {
  let text = String(input ?? '').trim().replace(/\\/g, '/');
  if (!text) return '';
  text = /^smb:/i.test(text) ? text.replace(/^smb:\/*/i, '') : text.replace(/^\/+/, '');
  text = text.replace(/\/+$/, '');
  const label = '[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?';
  const match = new RegExp(`^(${label}(?:\\.${label})*)(:\\d{1,5})?((?:/[^/\\u0000-\\u001f?#]+)*)$`).exec(text);
  if (!match || match[1].length > 253 || /\s/.test(match[1])) return null;
  return `smb://${match[1]}${match[2] ?? ''}${match[3]}`;
}
const decodePart = part => { try { return decodeURIComponent(part); } catch { return part; } };
const serverURL = address => {
  const [, host, path] = /^smb:\/\/([^/]+)(.*)$/.exec(address);
  return `smb://${host}${path.split('/').map(part => encodeURIComponent(decodePart(part))).join('/')}`;
};
// Fremde Adresse als Link öffnen: Die iPad-Hülle fängt die Navigation ab und übergibt sie an iPadOS.
function openExternal(url) {
  const link = document.createElement('a');
  link.href = url;
  link.rel = 'noopener';
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
}
async function copyAddress(dialog, address) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(address); return true; } } catch { /* Rückfall unten */ }
  const element = dialog.find('[data-server-address]');
  try {
    window.getSelection().selectAllChildren(element);
    return document.execCommand('copy');
  } catch { return false; }
  finally { window.getSelection()?.removeAllRanges(); }
}
export function connectOfficeServer() {
  const address = officeServer();
  if (!address) { ctx.navigate('settings'); return; }
  const dialog = ctx.appDialog('Büro-Server verbinden', `<p>So verbindest du den Server:</p>
    <ol class="server-steps"><li>App «Dateien» öffnen.</li><li>Oben «…» › «Mit Server verbinden» tippen.</li>
    <li>Adresse eingeben: <strong class="server-address" data-server-address></strong></li><li>Mit dem Windows-Benutzer anmelden.</li>
    <li>Zurück zur Ausmass-App: «PDF hinzufügen» › «Durchsuchen» › Server.</li></ol>
    <p class="help-text" data-copy-status hidden></p>`, []);
  dialog.find('[data-server-address]').textContent = address;
  const status = text => { const line = dialog.find('[data-copy-status]'); line.textContent = text; line.hidden = !text; };
  dialog.setButtons([
    { label: 'Adresse kopieren', action: () => copyAddress(dialog, address).then(ok => status(ok ? 'Adresse kopiert.' : 'Kopieren nicht möglich – bitte die Adresse von Hand eingeben.')) },
    { label: 'Dateien öffnen', action: () => openExternal(serverURL(address)) },
    { label: 'Schliessen', action: () => dialog.close() }
  ]);
  openExternal(serverURL(address));
}

// «PDF hinzufügen»: in der Hülle das native Dateifenster (mit Ordnern), sonst bzw. bei älterer Hülle <input type=file>.
async function pickFiles(projectId) {
  if (ctx.isBusy()) return;
  let files;
  try { files = await ctx.pickNativeFiles(projectId); }
  catch (error) { console.error(error); setListStatus(error.message || 'Das Dateifenster konnte nicht geöffnet werden.'); return; }
  if (files === null) { pickWithInput(projectId); return; }
  if (!files.length) return; // Abbruch im Dateifenster: still
  collectFiles(projectId, files);
}

function pickWithInput(projectId) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/pdf,.pdf';
  input.multiple = true;
  input.onchange = () => { if (input.files.length) collectFiles(projectId, [...input.files]); };
  input.click();
}

const sizeText = bytes => bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

// Alle gewählten Dateien prüfen und in EINER Sammelliste mit Geschoss je Datei anzeigen.
async function collectFiles(projectId, files) {
  const existing = plansOf(projectId), entries = [];
  for (const [index, file] of files.entries()) {
    setListStatus(files.length > 1 ? `${index + 1} von ${files.length} wird geprüft …` : `«${file.name}» wird geprüft …`);
    const entry = { name: file.name, size: file.size || 0, floor: suggestFloor(file.name), error: '', duplicate: false, take: true };
    entries.push(entry);
    if (!(file instanceof Blob)) { entry.error = file.error; continue; }
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { entry.error = 'kein PDF'; continue; }
    if (file.size > MAX_BYTES) { entry.error = 'grösser als 60 MB'; continue; }
    try {
      entry.bytes = new Uint8Array(await file.arrayBuffer());
      const doc = await openDocument(entry.bytes);
      entry.pages = doc.numPages;
      await doc.destroy();
    } catch (error) {
      entry.bytes = null;
      entry.error = error?.name === 'PasswordException' ? 'passwortgeschützt' : 'kein lesbares PDF';
      continue;
    }
    const baseName = file.name.replace(/\.pdf$/i, '');
    entry.duplicate = existing.some(plan => plan.name === baseName && plan.size === entry.size);
    entry.take = !entry.duplicate;
  }
  setListStatus('');
  collectionDialog(projectId, entries);
}

function collectionDialog(projectId, entries) {
  const options = floor => [...FLOORS, ''].map(value => `<option value="${ctx.escape(value)}" ${value === (FLOORS.includes(floor) ? floor : '') ? 'selected' : ''}>${value || 'Anderes Geschoss'}</option>`).join('');
  const rows = entries.map((entry, index) => `<div class="plan-pick" data-pick="${index}">
      <div class="plan-pick-head"><strong>${ctx.escape(entry.name)}</strong><span class="help-text">${entry.size ? sizeText(entry.size) : ''}${entry.pages ? ` · ${entry.pages} ${entry.pages === 1 ? 'Seite' : 'Seiten'}` : ''}</span></div>
      ${entry.error ? `<p class="error" style="margin:4px 0">Wird übersprungen: ${ctx.escape(entry.error)}</p>` : `
      ${entry.duplicate ? `<label class="assign-row"><input type="checkbox" data-pick-take ${entry.take ? 'checked' : ''}><span>bereits vorhanden – trotzdem erneut anlegen</span></label>` : ''}
      <div class="plan-pick-floor"><label for="pick-floor-${index}">Geschoss</label><select id="pick-floor-${index}" data-pick-floor>${options(entry.floor)}</select>
      <input data-pick-other maxlength="60" autocomplete="off" aria-label="Anderes Geschoss" placeholder="Anderes Geschoss" value="${FLOORS.includes(entry.floor) ? '' : ctx.escape(entry.floor)}" ${FLOORS.includes(entry.floor) ? 'hidden' : ''}></div>`}
    </div>`).join('');
  const dialog = ctx.appDialog(entries.length === 1 ? 'PDF hinzufügen' : `${entries.length} PDFs hinzufügen`, `<div class="plan-picks">${rows}</div>`, []);
  dialog.dialog.querySelectorAll('[data-pick]').forEach(row => {
    const entry = entries[Number(row.dataset.pick)];
    const select = row.querySelector('[data-pick-floor]'), other = row.querySelector('[data-pick-other]'), take = row.querySelector('[data-pick-take]');
    if (select) select.onchange = () => { other.hidden = select.value !== ''; entry.floor = select.value || other.value.trim(); };
    if (other) other.addEventListener('input', () => { entry.floor = other.value.trim(); });
    if (take) take.onchange = () => { entry.take = take.checked; update(); };
  });
  const chosen = () => entries.filter(entry => !entry.error && entry.take && entry.bytes);
  const update = () => { const button = dialog.find('[data-dialog-button="take"]'); if (button) button.disabled = !chosen().length; };
  dialog.setButtons([
    { label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Alle übernehmen', name: 'take', disabled: !chosen().length, action: () => { dialog.close(); saveCollected(projectId, chosen(), entries); } }
  ]);
}

// Alle übernommenen Pläne in einem Schreibvorgang speichern.
async function saveCollected(projectId, chosen, entries) {
  setListStatus(chosen.length > 1 ? `${chosen.length} Pläne werden gespeichert …` : 'Plan wird gespeichert …');
  try {
    await ctx.runAsync(async () => {
      const next = structuredClone(ctx.getWorkspace()), blobs = [];
      for (const entry of chosen) {
        const id = ctx.uid();
        next.plans.push({ id, projectId, name: entry.name.replace(/\.pdf$/i, '').slice(0, 200) || 'Plan', floor: entry.floor.trim(), pages: entry.pages, size: entry.bytes.length, addedAt: new Date().toISOString() });
        blobs.push({ id, data: entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.length) });
      }
      await ctx.saveWorkspace(next, { plans: blobs });
    });
    const skipped = entries.length - chosen.length;
    list.status = `${chosen.length === 1 ? '1 Plan' : `${chosen.length} Pläne`} hinzugefügt.${skipped ? ` ${skipped} übersprungen.` : ''}`;
  } catch (error) { console.error(error); list.status = 'Die Pläne konnten nicht gespeichert werden.'; }
  ctx.render();
}

function changeFloor(planId) {
  const plan = plansOf(list.projectId).find(entry => entry.id === planId);
  if (!plan || ctx.isBusy()) return;
  floorDialog('Geschoss ändern', plan.name, plan.floor).then(floor => {
    if (floor === null) return;
    ctx.runAsync(async () => {
      const next = structuredClone(ctx.getWorkspace());
      next.plans.find(entry => entry.id === planId).floor = floor;
      await ctx.saveWorkspace(next);
      list.status = '';
    }).then(() => ctx.render(), error => { console.error(error); setListStatus('Das Geschoss konnte nicht gespeichert werden.'); });
  });
}

function renamePlan(planId) {
  const plan = plansOf(list.projectId).find(entry => entry.id === planId);
  if (!plan || ctx.isBusy()) return;
  const dialog = ctx.appDialog('Umbenennen', `<div class="android-field"><label for="plan-name">Name</label><input id="plan-name" maxlength="200" autocomplete="off" value="${ctx.escape(plan.name)}"></div>`, []);
  const input = dialog.find('#plan-name');
  const save = () => ctx.runAsync(async () => {
    const next = structuredClone(ctx.getWorkspace());
    next.plans.find(entry => entry.id === planId).name = input.value.trim();
    await ctx.saveWorkspace(next);
    dialog.close();
  }).then(() => ctx.render(), error => { console.error(error); dialog.error('Der Name konnte nicht gespeichert werden.'); });
  dialog.setButtons([{ label: 'Abbrechen', action: () => dialog.close() }, { label: 'Speichern', name: 'save', disabled: !input.value.trim(), action: save }]);
  input.addEventListener('input', () => { dialog.find('[data-dialog-button="save"]').disabled = !input.value.trim(); });
}

function deletePlan(planId) {
  const plan = plansOf(list.projectId).find(entry => entry.id === planId);
  if (!plan || ctx.isBusy()) return;
  const dialog = ctx.appDialog('Plan löschen?', `<p>«${ctx.escape(plan.name)}» und die Notizen darauf werden aus der App gelöscht. Bereits exportierte Dateien bleiben erhalten.</p>`, [
    { label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Löschen', action: () => ctx.runAsync(async () => {
      const next = structuredClone(ctx.getWorkspace());
      next.plans = next.plans.filter(entry => entry.id !== planId);
      await ctx.saveWorkspace(next, { removePlans: [planId] });
      if (cached?.planId === planId) keepProject(null);
      dialog.close();
    }).then(() => ctx.render(), error => { console.error(error); dialog.error('Aktion konnte nicht abgeschlossen werden.'); }) }]);
}

// ---------- Plan-Ansicht mit Notieren ----------

// Zuletzt angesehener Plan je Projekt und Ansicht je Plan (Seite, Vergrösserung, Bildmitte) – klein, im Browser-Speicher.
const VIEW_KEY = 'ausmass-plan-ansicht';
function loadViews() {
  try { const value = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}'); return { last: value.last ?? {}, views: value.views ?? {} }; }
  catch { return { last: {}, views: {} }; }
}
function storeViews(update) {
  try { const value = loadViews(); update(value); localStorage.setItem(VIEW_KEY, JSON.stringify(value)); } catch { /* unkritisch */ }
}
function saveView() {
  const v = viewer;
  if (!v?.page || v.s == null || !v.fit) return;
  const [cx, cy] = toPage(v.stageW / 2, v.stageH / 2);
  storeViews(value => { value.views[v.plan.id] = { page: v.pageIndex, zoom: v.s / v.fit, cx, cy }; value.last[list.projectId] = v.plan.id; });
}

// Geöffnetes Dokument im Speicher halten, solange dasselbe Projekt offen ist (schneller Wechsel Plan ↔ Aufnahme).
let cached = null; // { planId, projectId, doc }
export function keepProject(projectId) {
  if (cached && cached.projectId !== projectId) { const doc = cached.doc; cached = null; doc.destroy().catch(() => {}); }
}

// «Plan» auf der Aufnahmeseite: zuletzt angesehener Plan in der letzten Ansicht; sonst bei genau einem Plan dieser, sonst die Liste.
export function openPlanQuick(projectId) {
  keepProject(projectId);
  const plans = plansOf(projectId), last = loadViews().last[projectId];
  list = { projectId, parent: 'captures', status: '' };
  const target = plans.find(plan => plan.id === last) ?? (plans.length === 1 ? plans[0] : null);
  if (target) openViewer(target.id); else { viewer = null; ctx.showPage('plans'); }
}

async function openViewer(planId) {
  const plan = plansOf(list.projectId).find(entry => entry.id === planId);
  if (!plan || ctx.isBusy()) return;
  viewer = { plan, doc: null, page: null, pageIndex: 0, pageCount: plan.pages, tool: 'move',
    notes: null, history: new Map(), status: '', changed: false, saveTimer: 0, penSeen: false, error: '' };
  const v = viewer;
  ctx.showPage('plans');
  try {
    v.notes = (await ctx.getNotes(planId)) ?? { id: planId, pages: {}, updatedAt: new Date().toISOString() };
    if (cached?.planId !== planId) {
      keepProject(null);
      cached = { planId, projectId: plan.projectId, doc: await openDocument(await ctx.getPlanData(planId)) };
    }
    if (viewer !== v) return;
    v.doc = cached.doc;
    v.pageCount = v.doc.numPages;
    const saved = loadViews().views[planId];
    storeViews(value => { value.last[plan.projectId] = planId; });
    await showPage(saved && saved.page < v.pageCount ? saved.page : 0, saved);
  } catch (error) {
    console.error(error);
    if (viewer === v) { v.error = error?.name === 'PasswordException' ? 'Dieses PDF ist passwortgeschützt.' : 'Der Plan konnte nicht geöffnet werden.'; ctx.render(); }
  }
}

function renderViewer(main) {
  closePanel();
  const v = viewer;
  const pressed = (a, b) => `aria-pressed="${a === b}"`;
  main.innerHTML = `<div class="plan-viewer">
    <div class="viewer-head"><div class="plan-switch"><button type="button" class="primary-button" data-plan-back>← Zurück</button><button type="button" class="primary-button" data-plan-capture>Aufnahme</button><button type="button" class="secondary-button" data-plan-list>${ctx.escape(v.plan.floor ? `${v.plan.floor} – ${v.plan.name}` : v.plan.name)}</button></div><div class="viewer-titles"><strong>${ctx.escape(v.plan.name)}</strong><small>${ctx.escape(v.plan.floor || 'Ohne Geschoss')}</small></div></div>
    <div class="plan-toolbar">
      <div class="plan-group" role="group" aria-label="Werkzeug">${[['move', 'Verschieben'], ['pen', 'Stift'], ['text', 'Text'], ['eraser', 'Radierer']].map(([key, label]) => toolStyle[key]
        ? `<button type="button" class="plan-tool" data-tool="${key}" ${pressed(v.tool, key)} aria-haspopup="dialog" aria-expanded="false">${label}<span class="plan-tool-dot" data-tool-dot style="background:${toolStyle[key].color}"></span></button>`
        : `<button type="button" class="plan-tool" data-tool="${key}" ${pressed(v.tool, key)}>${label}</button>`).join('')}</div>
      <div class="plan-group"><button type="button" class="plan-tool" data-undo>Rückgängig</button><button type="button" class="plan-tool" data-redo>Wiederholen</button></div>
      ${v.pageCount > 1 ? `<div class="plan-group"><button type="button" class="plan-tool" data-page-prev aria-label="Vorherige Seite">‹</button><span class="plan-page" data-page-label>Seite ${v.pageIndex + 1} / ${v.pageCount}</span><button type="button" class="plan-tool" data-page-next aria-label="Nächste Seite">›</button></div>` : ''}
      <button type="button" class="secondary-button" data-plan-export>Exportieren</button>
    </div>
    <p data-plan-status ${v.status ? '' : 'hidden'} style="white-space:pre-line">${ctx.escape(v.status)}</p>
    <p class="error" ${v.error ? '' : 'hidden'}>${ctx.escape(v.error)}</p>
    <div class="plan-stage" data-plan-stage><canvas class="plan-canvas" data-plan-pdf></canvas><canvas class="plan-canvas" data-plan-notes></canvas>${v.page || v.error ? '' : '<p class="plan-loading">Plan wird geladen …</p>'}</div></div>`;
  main.querySelector('[data-plan-back]').onclick = () => leaveViewer('list');
  main.querySelector('[data-plan-list]').onclick = () => leaveViewer('list');
  main.querySelector('[data-plan-capture]').onclick = () => leaveViewer('capture');
  // Stift/Text: erster Tipp wählt das Werkzeug, zweiter Tipp (oder Tipp auf den Farbpunkt) öffnet bzw. schliesst das Fenster.
  main.querySelectorAll('[data-tool]').forEach(button => {
    button.onclick = event => {
      const key = button.dataset.tool;
      if (toolStyle[key] && (v.tool === key || event.target.closest('[data-tool-dot]'))) {
        v.tool = key;
        markToolbar();
        if (panel?.tool === key) closePanel(); else openPanel(key, button);
        return;
      }
      closePanel();
      v.tool = key;
      markToolbar();
    };
  });
  main.querySelector('[data-undo]').onclick = () => undoRedo('undo');
  main.querySelector('[data-redo]').onclick = () => undoRedo('redo');
  const prev = main.querySelector('[data-page-prev]'), next = main.querySelector('[data-page-next]');
  if (prev) prev.onclick = () => { if (v.pageIndex > 0) showPage(v.pageIndex - 1); };
  if (next) next.onclick = () => { if (v.pageIndex < v.pageCount - 1) showPage(v.pageIndex + 1); };
  main.querySelector('[data-plan-export]').onclick = () => exportFromViewer();
  bindStage(main.querySelector('[data-plan-stage]'));
  markToolbar();
  if (v.page && v.s != null) { layoutStage(); v.rendered = null; viewChanged(0); }
}

addEventListener('resize', () => {
  if (!viewer?.page || viewer.s == null || !stageElement()) return;
  layoutStage();
  viewer.rendered = null;
  viewChanged(0);
});

function markToolbar() {
  const v = viewer;
  document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === v.tool)));
  document.querySelectorAll('[data-tool]').forEach(b => { const dot = b.querySelector('[data-tool-dot]'); if (dot) dot.style.background = toolStyle[b.dataset.tool].color; });
  const h = history();
  const undo = document.querySelector('[data-undo]'), redo = document.querySelector('[data-redo]');
  if (undo) undo.disabled = !h.undo.length;
  if (redo) redo.disabled = !h.redo.length;
  const stage = document.querySelector('[data-plan-stage]');
  if (stage) stage.dataset.tool = v.tool;
}

function setViewerStatus(text) {
  if (!viewer) return;
  viewer.status = text;
  const line = document.querySelector('[data-plan-status]');
  if (line) { line.textContent = text; line.hidden = !text; }
}

async function showPage(index, restore = null) {
  const v = viewer;
  await flushNotes();
  v.renderTask?.cancel();
  v.pageIndex = index;
  v.page = await v.doc.getPage(index + 1);
  v.viewport1 = v.page.getViewport({ scale: 1 });
  v.base = Math.max(v.viewport1.width, v.viewport1.height) / 1000;
  v.rendered = null;
  v.s = null;
  if (viewer !== v) return;
  ctx.render();
  fitPage();
  // Letzte Ansicht wiederherstellen: Vergrösserung relativ zur eingepassten Seite, Bildmitte in Seitenkoordinaten.
  if (restore && restore.page === index && Number.isFinite(restore.zoom) && Number.isFinite(restore.cx) && Number.isFinite(restore.cy)) {
    v.s = v.fit * Math.min(80, Math.max(0.5, restore.zoom));
    const [vx, vy] = v.viewport1.convertToViewportPoint(restore.cx, restore.cy);
    v.tx = v.stageW / 2 - vx * v.s;
    v.ty = v.stageH / 2 - vy * v.s;
    viewChanged(0);
  }
  showSnapshot(v);
}

// Beim Zurückkehren sofort das zuletzt gezeichnete Bild zeigen; neu gezeichnet wird nur, wenn sich die Ansicht unterscheidet.
function showSnapshot(v) {
  const snap = cached?.doc === v.doc ? cached.snapshot : null, canvas = document.querySelector('[data-plan-pdf]');
  if (!snap || !canvas || snap.pageIndex !== v.pageIndex || snap.canvas.width !== canvas.width || snap.canvas.height !== canvas.height) return;
  canvas.getContext('2d').drawImage(snap.canvas, 0, 0);
  v.rendered = snap.rendered;
  applyPdfTransform();
  const same = Math.abs(v.s / snap.rendered.s - 1) < 1e-6 && Math.abs(v.tx - snap.rendered.tx) < 0.5 && Math.abs(v.ty - snap.rendered.ty) < 0.5;
  if (same) clearTimeout(v.renderTimer);
}

const stageElement = () => document.querySelector('[data-plan-stage]');

function layoutStage() {
  const stage = stageElement();
  if (!stage) return null;
  const top = stage.getBoundingClientRect().top;
  stage.style.height = `${Math.max(320, Math.round(window.innerHeight - top - 12))}px`;
  const rect = stage.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
  for (const canvas of stage.querySelectorAll('canvas')) {
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    canvas.style.width = `${rect.width}px`; canvas.style.height = `${rect.height}px`;
  }
  if (viewer) { viewer.stageW = rect.width; viewer.stageH = rect.height; viewer.dpr = dpr; }
  return rect;
}

function fitPage() {
  const v = viewer, rect = layoutStage();
  if (!rect || !v.page) return;
  v.fit = Math.min(rect.width / v.viewport1.width, rect.height / v.viewport1.height) * 0.96;
  v.s = v.fit;
  v.tx = (rect.width - v.viewport1.width * v.s) / 2;
  v.ty = (rect.height - v.viewport1.height * v.s) / 2;
  viewChanged(0);
}

// Seitenkoordinaten (PDF-Benutzerraum, ungedreht) ↔ Bildschirm; Drehung und CropBox übernimmt der pdf.js-Viewport.
function toScreen(x, y) { const v = viewer, [vx, vy] = v.viewport1.convertToViewportPoint(x, y); return [vx * v.s + v.tx, vy * v.s + v.ty]; }
function toPage(sx, sy) { const v = viewer; return v.viewport1.convertToPdfPoint((sx - v.tx) / v.s, (sy - v.ty) / v.s); }

function viewChanged(delay = 140) {
  applyPdfTransform();
  drawNotes();
  scheduleRender(delay);
  clearTimeout(viewer.viewTimer);
  viewer.viewTimer = setTimeout(saveView, 400);
}

function applyPdfTransform() {
  const v = viewer, canvas = document.querySelector('[data-plan-pdf]');
  if (!canvas) return;
  if (!v.rendered) { canvas.style.transform = 'none'; return; }
  const k = v.s / v.rendered.s;
  canvas.style.transform = `translate(${v.tx - v.rendered.tx * k}px, ${v.ty - v.rendered.ty * k}px) scale(${k})`;
}

function scheduleRender(delay) {
  clearTimeout(viewer.renderTimer);
  viewer.renderTimer = setTimeout(renderPdf, delay);
}

// Nur der sichtbare Ausschnitt in Bildschirmauflösung: die Zeichenfläche bleibt bildschirmgross, auch bei starkem Zoom.
async function renderPdf() {
  const v = viewer, canvas = document.querySelector('[data-plan-pdf]');
  if (!v?.page || v.s == null || !canvas) return;
  v.renderTask?.cancel();
  const target = { s: v.s, tx: v.tx, ty: v.ty }, dpr = v.dpr || 1;
  const buffer = document.createElement('canvas');
  buffer.width = canvas.width; buffer.height = canvas.height;
  const context = buffer.getContext('2d');
  const viewport = v.page.getViewport({ scale: target.s * dpr });
  const task = v.page.render({ canvasContext: context, viewport, transform: [1, 0, 0, 1, target.tx * dpr, target.ty * dpr], background: '#ffffff' });
  v.renderTask = task;
  try { await task.promise; } catch (error) { if (error?.name !== 'RenderingCancelledException') console.error(error); return; }
  finally { if (v.renderTask === task) v.renderTask = null; }
  if (viewer !== v || !canvas.isConnected) return;
  // Fläche ausserhalb des Plans grau.
  const x = target.tx * dpr, y = target.ty * dpr, w = v.viewport1.width * target.s * dpr, h = v.viewport1.height * target.s * dpr;
  context.fillStyle = '#ddd8de';
  context.fillRect(0, 0, buffer.width, Math.max(0, y));
  context.fillRect(0, y + h, buffer.width, buffer.height);
  context.fillRect(0, y, Math.max(0, x), h);
  context.fillRect(x + w, y, buffer.width, h);
  const visible = canvas.getContext('2d');
  visible.clearRect(0, 0, canvas.width, canvas.height);
  visible.drawImage(buffer, 0, 0);
  buffer.width = buffer.height = 1;
  v.rendered = target;
  applyPdfTransform();
  document.querySelector('.plan-loading')?.remove();
}

// ---------- Notizen ----------

function pageNotes(index = viewer.pageIndex) {
  const pages = viewer.notes.pages;
  if (!pages[index]) pages[index] = { strokes: [], texts: [] };
  return pages[index];
}
function history(index = viewer?.pageIndex ?? 0) {
  if (!viewer) return { undo: [], redo: [] };
  if (!viewer.history.has(index)) viewer.history.set(index, { undo: [], redo: [] });
  return viewer.history.get(index);
}
// ---------- Fenster «Stift» / «Text»: Farbe und Stärke bzw. Grösse je Werkzeug (lokal gemerkt) ----------

const STYLE_KEY = 'ausmass-plan-werkzeug';
const hexColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : null;
const snapSize = (value, range) => Math.min(range.max, Math.max(range.min, Math.round(value / range.step) * range.step));
function loadStyle() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STYLE_KEY) || 'null'); } catch { saved = null; }
  const style = tool => {
    const size = Number(saved?.[tool]?.size);
    return { color: hexColor(saved?.[tool]?.color) ?? '#d32f2f', size: Number.isFinite(size) ? snapSize(size, RANGES[tool]) : RANGES[tool].fallback };
  };
  return { pen: style('pen'), text: style('text') };
}
function storeStyle() {
  try { localStorage.setItem(STYLE_KEY, JSON.stringify(toolStyle)); } catch { /* unkritisch */ }
}
let toolStyle = loadStyle();
const ptText = value => `${String(value).replace('.', ',')} pt`;

let panel = null; // { tool, element, anchor, more, listeners }
function closePanel() {
  if (!panel) return;
  const { element, anchor, outside, place } = panel;
  panel = null;
  element.remove();
  anchor.setAttribute('aria-expanded', 'false');
  removeEventListener('pointerdown', outside, true);
  removeEventListener('resize', place);
  removeEventListener('scroll', place, true);
}

function openPanel(tool, anchor) {
  closePanel();
  const element = document.createElement('div');
  element.className = 'plan-panel';
  element.setAttribute('role', 'dialog');
  const title = tool === 'pen' ? 'Stift' : 'Text';
  element.setAttribute('aria-label', title);
  const isBasic = color => COLORS.some(([value]) => value === color);
  const swatch = ([color, label], attr = 'data-swatch') => `<button type="button" class="plan-swatch" ${attr}="${color}" aria-label="${label}" title="${label}"><span style="background:${color}"></span></button>`;
  element.innerHTML = `<div class="plan-panel-title">${title}</div>
    <div class="plan-panel-label">Farbe</div>
    <div class="plan-swatches">${COLORS.map(entry => swatch(entry)).join('')}<button type="button" class="plan-swatch" data-swatch-more aria-label="Eigene Farbe" title="Eigene Farbe" aria-expanded="false"><span class="plan-swatch-rainbow"><i data-custom-dot></i></span></button></div>
    <div class="plan-more" data-more hidden><div class="plan-swatches">${MORE_COLORS.map(entry => swatch(entry)).join('')}</div>
      <label class="plan-custom"><input type="color" data-custom-color><span>Eigene Farbe wählen …</span></label></div>
    <div class="plan-panel-label">${tool === 'pen' ? 'Stärke' : 'Grösse'}</div>
    <div class="plan-size"><span class="plan-size-preview" data-size-preview></span>
      <div class="plan-slider" data-slider role="slider" tabindex="0" aria-label="${tool === 'pen' ? 'Stärke' : 'Grösse'}" aria-valuemin="${RANGES[tool].min}" aria-valuemax="${RANGES[tool].max}">
        <div class="plan-slider-track"><div class="plan-slider-fill" data-slider-fill></div></div><div class="plan-slider-thumb" data-slider-thumb></div></div>
      <span class="plan-size-value" data-size-value></span></div>`;
  document.body.append(element);
  const style = toolStyle[tool], range = RANGES[tool];
  const find = selector => element.querySelector(selector);

  const update = () => {
    element.querySelectorAll('[data-swatch]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.swatch === style.color)));
    const more = find('[data-swatch-more]');
    more.setAttribute('aria-pressed', String(!isBasic(style.color)));
    more.setAttribute('aria-expanded', String(panel?.more ?? false));
    find('[data-custom-dot]').style.background = isBasic(style.color) ? 'transparent' : style.color;
    find('[data-more]').hidden = !panel?.more;
    find('[data-custom-color]').value = style.color;
    const share = (style.size - range.min) / (range.max - range.min);
    find('[data-slider-fill]').style.width = `${share * 100}%`;
    find('[data-slider-thumb]').style.left = `calc(14px + (100% - 28px) * ${share})`;
    const slider = find('[data-slider]');
    slider.setAttribute('aria-valuenow', String(style.size));
    slider.setAttribute('aria-valuetext', ptText(style.size));
    find('[data-size-value]').textContent = ptText(style.size);
    const preview = find('[data-size-preview]');
    if (tool === 'pen') {
      const diameter = Math.max(2, Math.min(24, style.size * 2.4));
      preview.textContent = '';
      preview.style.cssText = `width:${diameter}px;min-width:${diameter}px;height:${diameter}px;margin:0 ${(24 - diameter) / 2}px;border-radius:50%;background:${style.color}`;
    } else {
      preview.textContent = 'Aa';
      preview.style.cssText = `color:${style.color};font-size:${Math.round(10 + (style.size - range.min) / (range.max - range.min) * 22)}px`;
    }
    markToolbar();
  };
  const setColor = color => { const value = hexColor(color); if (!value) return; style.color = value; storeStyle(); update(); };
  const setSize = value => { const next = snapSize(value, range); if (next === style.size) return; style.size = next; storeStyle(); update(); };

  element.querySelectorAll('[data-swatch]').forEach(button => { button.onclick = () => setColor(button.dataset.swatch); });
  find('[data-swatch-more]').onclick = () => { panel.more = !panel.more; update(); place(); };
  find('[data-custom-color]').addEventListener('input', event => setColor(event.target.value));
  find('[data-custom-color]').addEventListener('change', event => setColor(event.target.value));

  // Eigener Regler mit Zeigerereignissen: Tipp auf die Bahn springt, Ziehen mit Finger oder Stift, grosser Griff.
  const slider = find('[data-slider]');
  let dragging = null;
  const fromX = clientX => {
    const rect = slider.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (clientX - rect.left - 14) / Math.max(1, rect.width - 28)));
    setSize(range.min + share * (range.max - range.min));
  };
  slider.addEventListener('pointerdown', event => {
    event.preventDefault();
    dragging = event.pointerId;
    try { slider.setPointerCapture(event.pointerId); } catch { /* ohne Erfassung weiter */ }
    fromX(event.clientX);
  });
  slider.addEventListener('pointermove', event => { if (dragging === event.pointerId) fromX(event.clientX); });
  const stop = event => { if (dragging === event.pointerId) dragging = null; };
  slider.addEventListener('pointerup', stop);
  slider.addEventListener('pointercancel', stop);
  slider.addEventListener('keydown', event => {
    const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 };
    if (event.key in steps) { event.preventDefault(); setSize(style.size + steps[event.key] * range.step); }
    else if (event.key === 'Home') { event.preventDefault(); setSize(range.min); }
    else if (event.key === 'End') { event.preventDefault(); setSize(range.max); }
  });

  // Unter dem Werkzeug-Knopf, immer ganz im Bild (Hoch- und Querformat).
  const place = () => {
    if (!panel) return;
    if (!anchor.isConnected) { closePanel(); return; }
    const margin = 8, rect = anchor.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 2 * margin);
    element.style.width = `${width}px`;
    element.style.left = `${Math.round(Math.min(Math.max(margin, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - margin))}px`;
    const top = Math.round(rect.bottom + 8);
    element.style.top = `${top}px`;
    element.style.maxHeight = `${Math.max(200, window.innerHeight - top - margin)}px`;
  };
  // Tipp ausserhalb (auch der Beginn eines Strichs) schliesst das Fenster; der Tipp selbst wirkt normal weiter.
  const outside = event => { if (panel && !element.contains(event.target) && !anchor.contains(event.target)) closePanel(); };
  panel = { tool, element, anchor, more: !isBasic(style.color), outside, place };
  anchor.setAttribute('aria-expanded', 'true');
  addEventListener('pointerdown', outside, true);
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
  update();
  place();
}

const strokeWidth = () => toolStyle.pen.size;
const textSize = () => toolStyle.text.size;
const font = px => `${px}px Helvetica, Arial, sans-serif`;

function drawNotes(extra = null) {
  const v = viewer, canvas = document.querySelector('[data-plan-notes]');
  if (!v?.page || v.s == null || !canvas || !v.notes) return;
  const c = canvas.getContext('2d'), dpr = v.dpr || 1;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, canvas.width, canvas.height);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const page = pageNotes();
  for (const stroke of extra ? [...page.strokes, extra] : page.strokes) drawStroke(c, stroke);
  for (const text of page.texts) {
    const [sx, sy] = toScreen(text.x, text.y);
    c.font = font(text.size * v.s);
    c.fillStyle = text.color;
    c.textBaseline = 'alphabetic';
    c.fillText(text.text, sx, sy);
  }
}

function drawStroke(c, stroke) {
  const pts = [];
  for (let i = 0; i < stroke.points.length; i += 2) pts.push(toScreen(stroke.points[i], stroke.points[i + 1]));
  c.strokeStyle = stroke.color;
  c.lineWidth = Math.max(0.75, stroke.width * viewer.s);
  c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(pts[0][0], pts[0][1]);
  if (pts.length === 1) c.lineTo(pts[0][0] + 0.01, pts[0][1]);
  // Weiche Linie: quadratische Kurven durch die Mittelpunkte.
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    c.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  if (pts.length > 1) c.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  c.stroke();
}

function changed() {
  const v = viewer;
  v.notes.updatedAt = new Date().toISOString();
  v.changed = true;
  v.unsaved = true;
  clearTimeout(v.saveTimer);
  v.saveTimer = setTimeout(flushNotes, 800);
  markToolbar();
  drawNotes();
}

async function flushNotes() {
  const v = viewer;
  if (!v?.notes) return;
  clearTimeout(v.saveTimer);
  if (!v.unsaved) return;
  v.unsaved = false;
  try { await ctx.putNotes(structuredClone(v.notes)); }
  catch (error) { console.error(error); v.unsaved = true; setViewerStatus('Die Notizen konnten nicht gespeichert werden.'); }
}

function record(action) {
  const h = history();
  h.undo.push(action);
  h.redo.length = 0;
  changed();
}

function apply(action, direction) {
  const page = pageNotes();
  const forward = direction === 'redo';
  if (action.kind === 'add') {
    const list = page[action.list];
    if (forward) list.push(action.item); else list.splice(list.findIndex(item => item.id === action.item.id), 1);
  } else if (action.kind === 'remove') {
    if (forward) for (const entry of action.entries) { const list = page[entry.list]; list.splice(list.findIndex(item => item.id === entry.item.id), 1); }
    else for (const entry of [...action.entries].reverse()) page[entry.list].splice(Math.min(entry.index, page[entry.list].length), 0, entry.item);
  } else if (action.kind === 'move' || action.kind === 'edit') {
    const item = page.texts.find(entry => entry.id === action.id);
    if (item) Object.assign(item, forward ? action.to : action.from);
  }
}

function undoRedo(direction) {
  const h = history(), from = direction === 'undo' ? h.undo : h.redo, to = direction === 'undo' ? h.redo : h.undo;
  const action = from.pop();
  if (!action) return;
  apply(action, direction);
  to.push(action);
  changed();
}

// ---------- Gesten ----------

function bindStage(stage) {
  const v = viewer, pointers = new Map();
  let gesture = null;
  const local = event => { const rect = stage.getBoundingClientRect(); return [event.clientX - rect.left, event.clientY - rect.top]; };
  const startPinch = () => {
    const [a, b] = [...pointers.values()];
    gesture = { kind: 'pinch', d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], s0: v.s, tx0: v.tx, ty0: v.ty };
  };
  const zoomAt = (s, [mx, my], base) => {
    const max = Math.max(v.fit * 80, 40), min = v.fit * 0.5;
    const ns = Math.min(max, Math.max(min, s));
    v.tx = mx - (base[0] - base.tx) * (ns / base.s);
    v.ty = my - (base[1] - base.ty) * (ns / base.s);
    v.s = ns;
  };
  stage.addEventListener('pointerdown', event => {
    if (!v.page || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    try { stage.setPointerCapture(event.pointerId); } catch { /* best effort */ }
    if (event.pointerType === 'pen') v.penSeen = true;
    pointers.set(event.pointerId, local(event));
    if (pointers.size >= 2) {
      if (gesture?.kind === 'draw') drawNotes();
      if (gesture?.kind === 'text-drag' && gesture.moved) Object.assign(gesture.item, gesture.from);
      if (gesture?.kind === 'erase' && gesture.entries.length) finishErase(gesture);
      startPinch();
      return;
    }
    const point = local(event);
    const palm = v.penSeen && event.pointerType === 'touch';
    if (v.tool === 'move' || palm) { gesture = { kind: 'pan', start: point, tx0: v.tx, ty0: v.ty }; return; }
    if (v.tool === 'pen') {
      gesture = { kind: 'draw', stroke: { id: ctx.uid(), color: toolStyle.pen.color, width: strokeWidth(), points: [...toPage(...point)] }, last: point };
      drawNotes(gesture.stroke);
    } else if (v.tool === 'eraser') {
      gesture = { kind: 'erase', entries: [] };
      eraseAt(point, gesture);
    } else if (v.tool === 'text') {
      const hit = hitText(point);
      gesture = hit ? { kind: 'text-drag', item: hit, from: { x: hit.x, y: hit.y }, start: point, startPage: toPage(...point), moved: false } : { kind: 'text-tap', start: point };
    }
  });
  stage.addEventListener('pointermove', event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, local(event));
    const point = local(event);
    if (!gesture) return;
    if (gesture.kind === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const base = Object.assign([...gesture.m0], { s: gesture.s0, tx: gesture.tx0, ty: gesture.ty0 });
      zoomAt(gesture.s0 * d / gesture.d0, m, base);
      viewChanged();
    } else if (gesture.kind === 'pan') {
      v.tx = gesture.tx0 + point[0] - gesture.start[0];
      v.ty = gesture.ty0 + point[1] - gesture.start[1];
      viewChanged();
    } else if (gesture.kind === 'draw') {
      // Zwischenpunkte (auch zusammengefasste Ereignisse) für eine flüssige Linie.
      const events = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
      for (const sample of events.length ? events : [event]) {
        const p = local(sample);
        if (Math.hypot(p[0] - gesture.last[0], p[1] - gesture.last[1]) < 1.5) continue;
        gesture.stroke.points.push(...toPage(...p));
        gesture.last = p;
      }
      drawNotes(gesture.stroke);
    } else if (gesture.kind === 'erase') {
      eraseAt(point, gesture);
    } else if (gesture.kind === 'text-drag') {
      if (!gesture.moved && Math.hypot(point[0] - gesture.start[0], point[1] - gesture.start[1]) < 6) return;
      gesture.moved = true;
      const p = toPage(...point);
      gesture.item.x = gesture.from.x + p[0] - gesture.startPage[0];
      gesture.item.y = gesture.from.y + p[1] - gesture.startPage[1];
      drawNotes();
    }
  });
  const end = event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    const done = gesture;
    if (done?.kind === 'pinch') {
      // Nach dem Zoomen mit dem verbleibenden Finger nur noch verschieben (keine versehentliche Linie).
      if (pointers.size === 1) { const p = [...pointers.values()][0]; gesture = { kind: 'pan', start: p, tx0: v.tx, ty0: v.ty }; }
      else gesture = null;
      return;
    }
    if (pointers.size) return;
    gesture = null;
    if (!done || event.type === 'pointercancel') { drawNotes(); return; }
    if (done.kind === 'draw') { pageNotes().strokes.push(done.stroke); record({ kind: 'add', list: 'strokes', item: done.stroke }); }
    else if (done.kind === 'erase') finishErase(done);
    else if (done.kind === 'text-drag') {
      if (done.moved) record({ kind: 'move', id: done.item.id, from: done.from, to: { x: done.item.x, y: done.item.y } });
      else editText(done.item);
    } else if (done.kind === 'text-tap') {
      const p = toPage(...done.start);
      newText(p[0], p[1]);
    }
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  stage.addEventListener('wheel', event => {
    if (!v.page) return;
    event.preventDefault();
    const point = local(event);
    zoomAt(v.s * Math.exp(-event.deltaY * 0.0015), point, Object.assign([...point], { s: v.s, tx: v.tx, ty: v.ty }));
    viewChanged();
  }, { passive: false });
}

function eraseAt(point, gesture) {
  const page = pageNotes(), radius = 10;
  for (const list of ['strokes', 'texts']) {
    for (let index = page[list].length - 1; index >= 0; index--) {
      const item = page[list][index];
      const hit = list === 'strokes' ? hitStroke(item, point, radius) : hitText(point, item);
      if (!hit) continue;
      gesture.entries.push({ list, item, index });
      page[list].splice(index, 1);
    }
  }
  drawNotes();
}

function finishErase(gesture) {
  if (gesture.entries.length) record({ kind: 'remove', entries: gesture.entries });
}

function hitStroke(stroke, [px, py], radius) {
  const tolerance = Math.max(radius, stroke.width * viewer.s / 2 + 6);
  let previous = null;
  for (let i = 0; i < stroke.points.length; i += 2) {
    const p = toScreen(stroke.points[i], stroke.points[i + 1]);
    const a = previous ?? p, dx = p[0] - a[0], dy = p[1] - a[1], length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / length)) : 0;
    if (Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy)) <= tolerance) return true;
    previous = p;
  }
  return false;
}

function hitText(point, only = null) {
  const canvas = document.querySelector('[data-plan-notes]'), c = canvas.getContext('2d');
  const texts = only ? [only] : [...pageNotes().texts].reverse();
  for (const text of texts) {
    const [sx, sy] = toScreen(text.x, text.y), size = text.size * viewer.s;
    c.font = font(size);
    const width = c.measureText(text.text).width;
    if (point[0] >= sx - 6 && point[0] <= sx + width + 6 && point[1] >= sy - size - 6 && point[1] <= sy + size * 0.3 + 6) return text;
  }
  return null;
}

function textDialog(title, value, onSave, onDelete = null) {
  const dialog = ctx.appDialog(title, `<div class="android-field"><label for="plan-text">Text</label><input id="plan-text" maxlength="500" autocomplete="off" value="${ctx.escape(value)}"></div>`, []);
  const input = dialog.find('#plan-text');
  const buttons = [{ label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Setzen', name: 'save', disabled: !value.trim(), action: () => { const text = input.value.trim(); if (!text) return; dialog.close(); onSave(text); } }];
  if (onDelete) buttons.unshift({ label: 'Löschen', action: () => { dialog.close(); onDelete(); } });
  dialog.setButtons(buttons);
  input.addEventListener('input', () => { dialog.find('[data-dialog-button="save"]').disabled = !input.value.trim(); });
  setTimeout(() => input.focus(), 50);
}

function newText(x, y) {
  textDialog('Text setzen', '', text => {
    const item = { id: ctx.uid(), x, y, text, color: toolStyle.text.color, size: textSize() };
    pageNotes().texts.push(item);
    record({ kind: 'add', list: 'texts', item });
  });
}

function editText(item) {
  textDialog('Text ändern', item.text, text => {
    const from = { text: item.text };
    item.text = text;
    record({ kind: 'edit', id: item.id, from, to: { text } });
  }, () => {
    const page = pageNotes(), index = page.texts.findIndex(entry => entry.id === item.id);
    if (index < 0) return;
    page.texts.splice(index, 1);
    record({ kind: 'remove', entries: [{ list: 'texts', item, index }] });
  });
}

// Plan-Ansicht verlassen: zur Liste oder mit einem Tipp zur Aufnahmeseite. Notizen werden vorher sicher gespeichert,
// das Dokument bleibt für den schnellen Rückweg im Speicher, der automatische Export läuft danach im Hintergrund.
async function leaveViewer(target) {
  const v = viewer;
  if (!v || v.leaving) return;
  v.leaving = true;
  closePanel();
  clearTimeout(v.renderTimer);
  clearTimeout(v.viewTimer);
  v.renderTask?.cancel();
  saveView();
  const pdfCanvas = document.querySelector('[data-plan-pdf]');
  if (cached?.doc === v.doc && v.rendered && pdfCanvas?.width) cached.snapshot = { canvas: pdfCanvas, pageIndex: v.pageIndex, rendered: v.rendered };
  await flushNotes();
  if (viewer === v) viewer = null;
  if (target === 'capture') ctx.openCaptureFor(list.projectId);
  else { ctx.render(); window.scrollTo(0, 0); }
  // Nach Änderungen automatisch exportieren (nur mit der iPad-Hülle, wie bei den Fotos); Fehler später melden.
  if (v.changed && ctx.directExport) pendingExports.set(v.plan.id, v.plan.name);
  scheduleExports();
}

// Hintergrund-Export erst, wenn die Plan-Ansicht eine Weile zu ist: so bremst er den schnellen Hin- und Herwechsel nicht.
const pendingExports = new Map(); // planId → Name
let exportTimer = 0, exporting = false;
function scheduleExports() {
  clearTimeout(exportTimer);
  if (pendingExports.size && !viewer) exportTimer = setTimeout(runExports, 2500);
}
async function runExports() {
  if (viewer || exporting) { scheduleExports(); return; }
  exporting = true;
  try {
    for (const [planId, name] of [...pendingExports]) {
      if (viewer) break;
      pendingExports.delete(planId);
      if (!(ctx.getWorkspace().plans ?? []).some(plan => plan.id === planId)) continue;
      try {
        const { failure } = await exportPlan(planId);
        if (failure) ctx.notify(`Plan «${name}»: ${failure}`, true);
      } catch (error) { console.error(error); ctx.notify(`Plan «${name}» konnte nicht exportiert werden.`, true); }
    }
  } finally { exporting = false; scheduleExports(); }
}

addEventListener('pagehide', () => { saveView(); if (viewer?.notes) ctx.putNotes(structuredClone(viewer.notes)).catch(() => {}); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && viewer?.notes) flushNotes(); });

// ---------- Export ----------

const toRgb = (lib, hex) => lib.rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255);

// Notiertes PDF: Original laden, Striche und Texte als Vektor-Inhalt auf die Seiten zeichnen (der Plan wird nicht gerastert).
export async function buildAnnotated(bytes, notes) {
  const lib = await pdfLib();
  let doc;
  try { doc = await lib.PDFDocument.load(bytes, { updateMetadata: false }); }
  catch (error) { throw Object.assign(new Error('Dieses PDF lässt sich nicht beschreiben (verschlüsselt oder beschädigt). Exportiert wird nur das Original.'), { cause: error }); }
  const helvetica = await doc.embedFont(lib.StandardFonts.Helvetica);
  const safe = text => [...text.replace(/\s+/g, ' ')].map(ch => { try { helvetica.encodeText(ch); return ch; } catch { return '?'; } }).join('');
  const pages = doc.getPages();
  for (const [key, page] of Object.entries(notes.pages ?? {})) {
    const target = pages[Number(key)];
    if (!target) continue;
    const rotation = target.getRotation().angle;
    for (const stroke of page.strokes ?? []) {
      const p = stroke.points;
      let path = `M ${p[0]} ${-p[1]}`;
      for (let i = 2; i < p.length; i += 2) path += ` L ${p[i]} ${-p[i + 1]}`;
      if (p.length === 2) path += ` L ${p[0] + 0.01} ${-p[1]}`;
      target.drawSvgPath(path, { x: 0, y: 0, borderColor: toRgb(lib, stroke.color), borderWidth: stroke.width, borderLineCap: lib.LineCapStyle.Round });
    }
    for (const text of page.texts ?? []) {
      // Text in der angezeigten Lage waagrecht: um die Seitendrehung mitdrehen.
      target.drawText(safe(text.text), { x: text.x, y: text.y, size: text.size, font: helvetica, color: toRgb(lib, text.color), rotate: lib.degrees(rotation) });
    }
  }
  return doc.save();
}

// Exportaufträge aller Pläne (für Gesamt-Export und ZIP): Original immer, notiert nur mit Notizen.
export async function planJobs() {
  const workspace = ctx.getWorkspace(), paths = ctx.planExportPaths(workspace), jobs = [];
  for (const plan of workspace.plans ?? []) {
    const place = paths.get(plan.id);
    if (!place) continue;
    jobs.push({ key: JSON.stringify(['plan', plan.id, place.original, plan.size]), path: place.original, name: place.fileName, bytes: () => ctx.getPlanData(plan.id) });
    const notes = await ctx.getNotes(plan.id);
    if (hasNotes(notes)) {
      jobs.push({ key: JSON.stringify(['plan-notes', plan.id, place.annotated, notes.updatedAt]), path: place.annotated, name: place.annotatedName,
        bytes: async () => buildAnnotated(await ctx.getPlanData(plan.id), notes) });
    }
  }
  return jobs;
}

async function exportPlan(planId, { force = false } = {}) {
  const jobs = (await planJobs()).filter(job => JSON.parse(job.key)[1] === planId);
  const known = new Set(ctx.getWorkspace().exportHistory), written = [];
  let failure = '';
  for (const job of jobs) {
    if (!force && known.has(job.key)) continue;
    try { await ctx.writeBlob(job.path, new Blob([await job.bytes()], { type: 'application/pdf' })); written.push(job.key); }
    catch (error) { console.error(error); failure = error.message || 'Export fehlgeschlagen.'; }
  }
  if (written.length) await ctx.rememberExports(written);
  return { failure, jobs };
}

async function exportFromViewer() {
  const v = viewer;
  if (!v || ctx.isBusy()) return;
  await flushNotes();
  setViewerStatus('Plan wird exportiert …');
  try {
    if (ctx.directExport) {
      const { failure } = await exportPlan(v.plan.id, { force: true });
      setViewerStatus(failure ? `Original exportiert. ${failure}` : 'Plan exportiert ✓');
    } else {
      const files = [], jobs = (await planJobs()).filter(job => JSON.parse(job.key)[1] === v.plan.id);
      let failure = '';
      for (const job of jobs) {
        try { files.push(new File([await job.bytes()], job.name, { type: 'application/pdf' })); }
        catch (error) { failure = error.message; }
      }
      await ctx.shareFiles(files);
      setViewerStatus(failure ? `Original exportiert. ${failure}` : 'Plan exportiert ✓');
    }
  } catch (error) {
    setViewerStatus(error?.name === 'AbortError' ? 'Export abgebrochen' : 'Plan-Export fehlgeschlagen. Bitte erneut versuchen.');
  }
}

// Für Tests und Diagnose.
export const planViewerState = () => viewer;
