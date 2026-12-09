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
const RANGES = { pen: { min: 0.5, max: 5, step: 0.5, fallback: 2 }, text: { min: 6, max: 48, step: 1, fallback: 12 } };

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
const hasNotes = notes => !!notes && Object.values(notes.pages ?? {}).some(page => page.strokes?.length || page.texts?.length || page.rooms?.length);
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
  try { files = await ctx.pickNativeFiles(projectId, ctx.planStart?.(projectId)); }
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
    notes: null, history: new Map(), status: '', changed: false, saveTimer: 0, penSeen: false, error: '',
    // Raum-Marken: Fotozähler je Raumname und aktueller «Raumname für nächste Aufnahme» (bei jedem Öffnen frisch).
    photoCount: ctx.roomPhotoCounter(plan.projectId), photosOf: remember(ctx.roomPhotos(plan.projectId)),
    currentRoom: ctx.currentRoomName(plan.projectId), movingRoom: null, noTextHinted: false };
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
      <div class="plan-group" role="group" aria-label="Werkzeug">${[['move', 'Verschieben'], ['pen', 'Stift'], ['text', 'Text'], ['room', 'Raum'], ['eraser', 'Radierer']].map(([key, label]) => toolStyle[key]
        ? `<button type="button" class="plan-tool" data-tool="${key}" ${pressed(v.tool, key)} aria-haspopup="dialog" aria-expanded="false">${label}<span class="plan-tool-dot" data-tool-dot style="background:${toolStyle[key].color}"></span></button>`
        : `<button type="button" class="plan-tool" data-tool="${key}" ${pressed(v.tool, key)}>${label}</button>`).join('')}</div>
      <div class="plan-group"><button type="button" class="plan-tool" data-photos-toggle aria-pressed="${showPhotos()}">Fotos</button></div>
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
      if (key !== 'room' && v.movingRoom) { v.movingRoom = null; setViewerStatus(''); }
      v.tool = key;
      markToolbar();
      if (key === 'room' && v.page) pageText(v, v.pageIndex).catch(() => {}); // Plantext im Hintergrund vorbereiten
    };
  });
  main.querySelector('[data-photos-toggle]').onclick = event => {
    const on = !showPhotos();
    try { localStorage.setItem(PHOTOS_KEY, on ? '1' : '0'); } catch { /* unkritisch */ }
    event.currentTarget.setAttribute('aria-pressed', String(on));
    drawNotes();
  };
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
  if (!Array.isArray(pages[index].rooms)) pages[index].rooms = []; // Raum-Marken (ältere Notizen haben keine)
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
      const diameter = Math.max(2, Math.min(24, style.size * 4.8));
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
  for (const room of page.rooms) drawRoom(c, room);
}

// ---------- Raum-Marken ----------
// Grösse in Bildschirm-Pixeln (zoomt nicht mit): Punkt mit Schildchen «Name · Fotos»; ohne Foto nur Umriss.
const ROOM_COLOR = '#2e7d32', ROOM_HIGHLIGHT = '#ef6c00', ROOM_FONT = '600 13px Helvetica, Arial, sans-serif';
const roomKey = name => String(name).trim().toLocaleLowerCase('de-CH');
function roomBox(c, room) {
  const [sx, sy] = toScreen(room.x, room.y), count = viewer.photoCount(room.name);
  c.font = ROOM_FONT;
  const label = `${room.name} · ${count}`, width = Math.ceil(c.measureText(label).width) + 14;
  return { sx, sy, count, label, lx: sx + 14, ly: sy - 12, lw: width, lh: 24 };
}
function drawRoom(c, room) {
  const box = roomBox(c, room), done = box.count > 0;
  if (viewer.currentRoom && roomKey(room.name) === roomKey(viewer.currentRoom)) {
    c.beginPath(); c.arc(box.sx, box.sy, 15, 0, Math.PI * 2);
    c.lineWidth = 4; c.strokeStyle = ROOM_HIGHLIGHT; c.stroke();
  }
  if (viewer.movingRoom === room) c.setLineDash([4, 3]);
  c.beginPath(); c.arc(box.sx, box.sy, 9, 0, Math.PI * 2);
  c.fillStyle = done ? ROOM_COLOR : '#ffffff'; c.fill();
  c.lineWidth = 3; c.strokeStyle = ROOM_COLOR; c.stroke();
  c.beginPath();
  if (c.roundRect) c.roundRect(box.lx, box.ly, box.lw, box.lh, 7); else c.rect(box.lx, box.ly, box.lw, box.lh);
  c.fillStyle = done ? ROOM_COLOR : 'rgba(255,255,255,.94)'; c.fill();
  c.lineWidth = 1.5; c.strokeStyle = ROOM_COLOR; c.stroke();
  c.setLineDash([]);
  c.fillStyle = done ? '#ffffff' : '#1d1b20'; c.textBaseline = 'middle';
  c.fillText(box.label, box.lx + 7, box.sy + 0.5);
  c.textBaseline = 'alphabetic';
  // Vorschaubild von Foto 1 rechts unterhalb der Marke (zoomunabhängig, asynchron geladen).
  const thumb = thumbBox(room);
  if (thumb) {
    const image = thumbImage(thumb.photo.id);
    if (image) {
      const scale = Math.max(thumb.w / image.naturalWidth, thumb.h / image.naturalHeight);
      const sw = thumb.w / scale, sh = thumb.h / scale;
      c.drawImage(image, (image.naturalWidth - sw) / 2, (image.naturalHeight - sh) / 2, sw, sh, thumb.x, thumb.y, thumb.w, thumb.h);
    } else { c.fillStyle = '#e7e0ec'; c.fillRect(thumb.x, thumb.y, thumb.w, thumb.h); }
    c.lineWidth = 1; c.strokeStyle = ROOM_COLOR; c.strokeRect(thumb.x + 0.5, thumb.y + 0.5, thumb.w - 1, thumb.h - 1);
  }
}

// ---------- Foto 1 an der Raum-Marke ----------
// Foto 1 = zeitlich erste Aufnahme des Raums (Zuordnung über den Raumnamen, ohne Papierkorb); nichts wird in der Marke gespeichert.
const PHOTOS_KEY = 'ausmass-plan-fotos';
const cmText = mm => String(mm / 10).replace('.', ',');
const VALUE_LABELS = [['widthMm', 'RB'], ['depthMm', 'RT'], ['heightMm', 'RH'], ['underlayMm', 'UB']];
// Eingetragene Werte eines Fotos (nur ausgefüllte; Längen in cm mit Dezimalkomma wie in der App).
function photoValues(photo) {
  const m = photo.m ?? {}, parts = [];
  for (const [key, label] of VALUE_LABELS) if (m[key] != null) parts.push(`${label} ${cmText(m[key])} cm`);
  if (m.coldWater?.trim()) parts.push(`KW ${m.coldWater.trim()}`);
  if (m.warmWater?.trim()) parts.push(`WW ${m.warmWater.trim()}`);
  const reference = [m.referenceLengthMm != null ? `${cmText(m.referenceLengthMm)} cm` : '', m.referenceDescription?.trim() ?? ''].filter(Boolean).join(' ');
  if (reference) parts.push(`Referenz ${reference}`);
  for (const [key, label] of [['f1Mm', 'F1'], ['f4Mm', 'F4'], ['f5Mm', 'F5']]) if (m[key] != null) parts.push(`${label} ${cmText(m[key])} cm`);
  return parts;
}
const photoStamp = iso => {
  if (!iso) return '';
  const d = new Date(iso), two = n => String(n).padStart(2, '0');
  return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
function showPhotos() { try { return localStorage.getItem(PHOTOS_KEY) !== '0'; } catch { return true; } }
function remember(lookup) {
  const known = new Map();
  return name => { const key = roomKey(name); if (!known.has(key)) known.set(key, lookup(name)); return known.get(key); };
}
function thumbBox(room) {
  if (!showPhotos()) return null;
  const photo = viewer.photosOf(room.name)[0];
  if (!photo) return null;
  const [sx, sy] = toScreen(room.x, room.y);
  return { photo, x: sx + 14, y: sy + 24, w: 96, h: 48 };
}
const thumbImages = new Map(); // Foto-Kennung → { image, ready }
function thumbImage(id) {
  let entry = thumbImages.get(id);
  if (!entry) {
    entry = { image: new Image(), ready: false };
    thumbImages.set(id, entry);
    ctx.thumbURL(id).then(url => {
      entry.image.onload = () => { entry.ready = true; if (viewer) drawNotes(); };
      entry.image.onerror = () => thumbImages.delete(id);
      entry.image.src = url;
    }).catch(() => thumbImages.delete(id));
  }
  return entry.ready ? entry.image : null;
}
function hitThumb(point) {
  if (!viewer?.notes || !showPhotos()) return null;
  for (const room of [...pageNotes().rooms].reverse()) {
    const box = thumbBox(room);
    if (box && point[0] >= box.x - 4 && point[0] <= box.x + box.w + 4 && point[1] >= box.y - 4 && point[1] <= box.y + box.h + 4) return room;
  }
  return null;
}
// Tipp auf das Vorschaubild: Foto 1 im 360°-Viewer; dessen «Zurück» führt wieder an dieselbe Planstelle.
function openRoomPhoto(room) {
  const photo = viewer?.photosOf(room.name)[0];
  if (photo) leaveViewer('photo', photo.id);
}
// Treffer: Kreis mit 22 px Radius um den Punkt oder das Schildchen, mindestens 44 px hoch.
function hitRoom(point) {
  const canvas = document.querySelector('[data-plan-notes]');
  if (!canvas || !viewer?.notes) return null;
  const c = canvas.getContext('2d');
  for (const room of [...pageNotes().rooms].reverse()) {
    const box = roomBox(c, room);
    if (Math.hypot(point[0] - box.sx, point[1] - box.sy) <= 22) return room;
    if (point[0] >= box.lx - 4 && point[0] <= box.lx + box.lw + 4 && Math.abs(point[1] - box.sy) <= 22) return room;
  }
  return null;
}

// Tipp auf eine Marke: Raumname in die Aufnahmeseite übernehmen und sofort dorthin wechseln.
function chooseRoom(room) {
  if (viewer) leaveViewer('capture', room.name);
}

function pageOfRoom(room) {
  for (const [key, page] of Object.entries(viewer.notes.pages)) if (page.rooms?.includes(room)) return Number(key);
  return null;
}
function findRoomByName(name) {
  for (const [key, page] of Object.entries(viewer.notes.pages)) {
    const item = (page.rooms ?? []).find(room => roomKey(room.name) === roomKey(name));
    if (item) return { item, page: Number(key) };
  }
  return null;
}

function moveRoomTo(room, [x, y]) {
  const v = viewer;
  v.movingRoom = null;
  setViewerStatus('');
  if (pageNotes().rooms.includes(room)) {
    const from = { x: room.x, y: room.y };
    Object.assign(room, { x, y });
    record({ kind: 'move', id: room.id, from, to: { x, y } });
    return;
  }
  const fromPage = pageOfRoom(room);
  if (fromPage == null) { drawNotes(); return; }
  const action = { kind: 'relocate', item: room, fromPage, toPage: v.pageIndex, fromIndex: pageNotes(fromPage).rooms.indexOf(room), from: { x: room.x, y: room.y }, to: { x, y } };
  apply(action, 'redo');
  record(action);
}

// Gesetzte Marke gilt sofort als gewählter Raum: Name in den Formularstand (nur dieses Feld), Ring an der Marke.
// Rückgängig entfernt nur die Marke; der Raumname auf der Aufnahmeseite bleibt stehen.
function selectRoom(name) {
  if (!viewer) return;
  viewer.currentRoom = name;
  ctx.chooseRoomName(list.projectId, name);
}

function placeRoom(name, x, y) {
  if (!viewer) return;
  const add = () => { const item = { id: ctx.uid(), x, y, name }; pageNotes().rooms.push(item); selectRoom(name); record({ kind: 'add', list: 'rooms', item }); };
  const existing = findRoomByName(name);
  if (!existing) { add(); return; }
  const dialog = ctx.appDialog('Marke schon vorhanden', `<p>Auf diesem Plan gibt es bereits eine Marke «${ctx.escape(existing.item.name)}».</p>`, [
    { label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Zusätzlich setzen', action: () => { dialog.close(); add(); } },
    { label: 'Verschieben', action: () => { dialog.close(); selectRoom(existing.item.name); moveRoomTo(existing.item, [x, y]); } }
  ]);
}

// Geschoss im Namen erkennen: ohne Gross-/Kleinschreibung, Punkt/Leerzeichen tolerant («1.OG», «1 OG», «1OG», «OG1»), nur als eigenes Wort.
function floorPattern(floor) {
  const compact = String(floor ?? '').toUpperCase().replace(/[\s.]/g, '');
  if (!compact) return null;
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), gap = '[\\s.]*';
  const spaced = word => [...word].map(escape).join(gap);
  const numbered = /^(\d+)(\D+)$/.exec(compact) || /^(\D+)(\d+)$/.exec(compact);
  let body;
  if (numbered) {
    const [number, word] = /^\d/.test(numbered[1]) ? [numbered[1], numbered[2]] : [numbered[2], numbered[1]];
    body = `${number}${gap}${spaced(word)}\\.?|${spaced(word)}${gap}${number}`;
  } else body = `${spaced(compact)}\\.?`;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'iu');
}
const withoutFloor = (text, pattern) => text.replace(pattern, ' ').replace(/\s+/g, ' ').trim().replace(/^[-–,:;/·]+\s*|\s*[-–,:;/·]+$/g, '').trim();

// Geschoss des Plans vor den Namen (Schreibweise wie am Plan); kein Doppel; steht es am Ende, nach vorn umstellen.
export function floorSuggestion(text, floor) {
  const level = String(floor ?? '').trim(), pattern = floorPattern(level);
  if (!pattern || !text) return { suggestion: text, unchanged: null };
  const match = pattern.exec(text);
  if (!match) return { suggestion: `${level} ${text}`, unchanged: null };
  const rest = withoutFloor(text, pattern);
  const atStart = !text.slice(0, match.index).trim(), atEnd = !text.slice(match.index + match[0].length).trim();
  if (atEnd && !atStart && rest) return { suggestion: `${level} ${rest}`, unchanged: text };
  return { suggestion: text, unchanged: null };
}

// Vorschlag und höchstens vier Alternativen aus Bezeichnung, Raumnummer(n) und Geschoss.
export function roomProposal(found, floor) {
  const level = String(floor ?? '').trim(), pattern = floorPattern(level);
  const join = (...parts) => parts.filter(Boolean).join(' ').slice(0, 200);
  if (!found.designation && !found.number) return { suggestion: '', alternatives: [] };
  // Geschoss zur Bezeichnung (dort wird auch umgestellt), die Raumnummer bleibt am Ende.
  const head = found.designation ? floorSuggestion(found.designation, level) : { suggestion: level, unchanged: null };
  const main = join(head.suggestion, found.number);
  const alternatives = [
    found.number && found.designation ? head.suggestion : '',
    pattern ? join(withoutFloor(found.designation, pattern), found.number) : '',
    ...found.others.map(number => join(head.suggestion, number)),
    head.unchanged ? join(head.unchanged, found.number) : ''
  ];
  return { suggestion: main, alternatives: [...new Set(alternatives)].filter(text => text && text !== main).slice(0, 4) };
}

// Tipp im Modus «Raum»: Plantext an der Stelle erkennen und den Dialog «Raum markieren» öffnen (bzw. eine Marke verschieben).
async function roomTap(point) {
  const v = viewer, p = toPage(...point);
  if (v.movingRoom) { moveRoomTo(v.movingRoom, p); return; }
  let found = { designation: '', number: '', others: [] };
  try { found = await findRoomText(v, p, 24 / v.s); } catch (error) { console.error(error); }
  if (viewer !== v) return;
  const floor = String(v.plan.floor ?? '').trim(), pattern = floorPattern(floor);
  const proposal = roomProposal(found, floor), alternatives = proposal.alternatives;
  const initial = proposal.suggestion || (floor ? `${floor} ` : '');
  const dialog = ctx.appDialog('Raum markieren', `<div class="android-field"><label for="room-mark-name">Raumname</label><input id="room-mark-name" maxlength="200" autocomplete="off" value="${ctx.escape(initial)}"></div>
    ${alternatives.length ? `<div class="room-alternatives">${alternatives.map((text, index) => `<button type="button" class="secondary-button" data-room-alt="${index}">${ctx.escape(text)}</button>`).join('')}</div>` : ''}
    ${proposal.suggestion ? '' : '<p class="help-text">Auf diesem Plan wurde an dieser Stelle kein Text erkannt.</p>'}`, []);
  const input = dialog.find('#room-mark-name');
  // Nur das Geschoss allein ist noch kein Raumname.
  const usable = () => { const name = input.value.trim(); return !!name && !(pattern && !withoutFloor(name, pattern)); };
  const sync = () => { dialog.find('[data-dialog-button="save"]').disabled = !usable(); };
  dialog.dialog.querySelectorAll('[data-room-alt]').forEach(button => { button.onclick = () => { input.value = alternatives[Number(button.dataset.roomAlt)]; sync(); }; });
  input.addEventListener('input', sync);
  dialog.setButtons([
    { label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Marke setzen', name: 'save', disabled: true, action: () => { if (!usable()) return; const name = input.value.trim().slice(0, 200); dialog.close(); placeRoom(name, p[0], p[1]); } }
  ]);
  sync();
  if (!proposal.suggestion) setTimeout(() => { input.focus(); const end = input.value.length; try { input.setSelectionRange(end, end); } catch { /* ältere Felder */ } }, 50);
}
// Langes Drücken bzw. Tipp im Modus «Raum»: Marke bearbeiten.
function editRoom(room) {
  const v = viewer;
  if (!v) return;
  const count = v.photoCount(room.name);
  const dialog = ctx.appDialog(`Raum «${room.name}»`, `<p>${count === 1 ? '1 Foto' : `${count} Fotos`} zu diesem Raum im Projekt.</p>`, []);
  dialog.setButtons([
    { label: 'Zur Aufnahme', action: () => { dialog.close(); chooseRoom(room); } },
    { label: 'Umbenennen', action: () => { dialog.close(); renameRoom(room); } },
    { label: 'Verschieben', action: () => {
      dialog.close();
      closePanel();
      v.movingRoom = room;
      v.tool = 'room';
      markToolbar();
      setViewerStatus(`Neuen Ort für «${room.name}» antippen oder die Marke ziehen.`);
      drawNotes();
    } },
    { label: 'Löschen', action: () => {
      dialog.close();
      const page = pageNotes(), index = page.rooms.indexOf(room);
      if (index < 0) return;
      page.rooms.splice(index, 1);
      record({ kind: 'remove', entries: [{ list: 'rooms', item: room, index }] });
    } },
    { label: 'Schliessen', action: () => dialog.close() }
  ]);
}

function renameRoom(room) {
  const v = viewer;
  const dialog = ctx.appDialog('Marke umbenennen', `<div class="android-field"><label for="room-rename">Raumname</label><input id="room-rename" maxlength="200" autocomplete="off" value="${ctx.escape(room.name)}"></div>
    <p class="help-text" data-room-nophotos hidden>Zu diesem Namen gehören im Projekt noch keine Fotos.</p>
    <p class="help-text">Umbenannt wird nur die Marke, nicht der Raum im Projekt.</p>`, []);
  const input = dialog.find('#room-rename');
  const sync = () => {
    const name = input.value.trim();
    dialog.find('[data-dialog-button="save"]').disabled = !name;
    dialog.find('[data-room-nophotos]').hidden = !name || v.photoCount(name) > 0;
  };
  input.addEventListener('input', sync);
  dialog.setButtons([
    { label: 'Abbrechen', action: () => dialog.close() },
    { label: 'Speichern', name: 'save', action: () => {
      const name = input.value.trim().slice(0, 200);
      if (!name || viewer !== v) return;
      dialog.close();
      if (name === room.name) return;
      const from = { name: room.name };
      const current = !!v.currentRoom && roomKey(v.currentRoom) === roomKey(room.name);
      room.name = name;
      if (current) selectRoom(name); // nur die Marke des aktuellen Raums zieht den neuen Namen nach
      record({ kind: 'edit', id: room.id, from, to: { name } });
    } }
  ]);
  sync();
}

// ---------- Plantext für Raumnamen ----------
// Je Seite einmal getTextContent laden (im Worker), lesbare Textstücke mit Lage und Richtung in Seitenkoordinaten
// in ein einfaches Raster einordnen; ein Tipp sucht nur in den Rasterzellen um den Finger.
const READABLE = /[\p{L}\p{N}]/u, UNREADABLE = /[\u0000-\u001f\u007f-\u009f�-]/u;
function pageText(v, index) {
  const store = cached?.doc === v.doc ? (cached.text ??= new Map()) : (v.textCache ??= new Map());
  if (!store.has(index)) {
    const job = (async () => {
      const page = index === v.pageIndex && v.page ? v.page : await v.doc.getPage(index + 1);
      const started = performance.now();
      const content = await page.getTextContent();
      const result = buildTextIndex(content.items, page.view);
      result.loadMs = performance.now() - started;
      return result;
    })();
    job.catch(() => store.delete(index));
    store.set(index, job);
  }
  return store.get(index);
}

function buildTextIndex(items, view) {
  const pieces = [];
  for (const item of items) {
    const str = typeof item.str === 'string' ? item.str.replace(/\s+/g, ' ').trim() : '';
    if (!str || !READABLE.test(str) || UNREADABLE.test(str) || !Array.isArray(item.transform)) continue;
    const [a, b, c, d, e, f] = item.transform;
    const length = Math.hypot(a, b);
    if (!(length > 0)) continue;
    const ux = a / length, uy = b / length;
    let nx = -uy, ny = ux;
    if (c * nx + d * ny < 0) { nx = -nx; ny = -ny; }
    const size = item.height > 0 ? item.height : Math.hypot(c, d);
    if (!(size > 0)) continue;
    const width = item.width > 0 ? item.width : str.length * size * 0.5;
    pieces.push({ str, ox: e, oy: f, ux, uy, nx, ny, size, width, angle: Math.atan2(uy, ux) });
  }
  const cell = Math.max(10, Math.max(Math.abs(view[2] - view[0]), Math.abs(view[3] - view[1])) / 64);
  const grid = new Map();
  pieces.forEach((piece, index) => {
    const xs = [], ys = [];
    for (const t of [0, piece.width]) for (const s of [-0.25 * piece.size, 0.95 * piece.size]) {
      xs.push(piece.ox + t * piece.ux + s * piece.nx);
      ys.push(piece.oy + t * piece.uy + s * piece.ny);
    }
    for (let ix = Math.floor(Math.min(...xs) / cell); ix <= Math.floor(Math.max(...xs) / cell); ix++) {
      for (let iy = Math.floor(Math.min(...ys) / cell); iy <= Math.floor(Math.max(...ys) / cell); iy++) {
        const key = `${ix},${iy}`;
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(index);
      }
    }
  });
  return { pieces, cell, grid };
}

function nearPieces(index, x, y, radius) {
  const found = new Set();
  for (let ix = Math.floor((x - radius) / index.cell); ix <= Math.floor((x + radius) / index.cell); ix++) {
    for (let iy = Math.floor((y - radius) / index.cell); iy <= Math.floor((y + radius) / index.cell); iy++) {
      for (const i of index.grid.get(`${ix},${iy}`) ?? []) found.add(index.pieces[i]);
    }
  }
  return found;
}

// Lage von q im Schriftsystem von p: t entlang der Zeile, s senkrecht dazu (nach «oben»).
const localOf = (p, x, y) => ({ t: (x - p.ox) * p.ux + (y - p.oy) * p.uy, s: (x - p.ox) * p.nx + (y - p.oy) * p.ny });
const pieceDistance = (p, x, y) => {
  const { t, s } = localOf(p, x, y);
  return Math.hypot(Math.max(0, -t, t - p.width), Math.max(0, -0.25 * p.size - s, s - 0.95 * p.size));
};
const sameStyle = (p, q) => {
  let turn = Math.abs(p.angle - q.angle) % (Math.PI * 2);
  if (turn > Math.PI) turn = Math.PI * 2 - turn;
  return turn < 0.05 && p.size / q.size < 1.25 && q.size / p.size < 1.25;
};

// Art eines Textstücks: Raumnummer («12.4.07», «0.215», «C003.08», «C203.05_2»), Namensteil (Buchstaben) oder
// Beiwerk (Koten «+3.15», Flächen «BF:6.20m²», Masszahlen «2.35», «14», Einheiten) – Beiwerk kommt nie in den Vorschlag.
const ROOM_NUMBER = /^(?:([A-Za-z]{1,3})(?=\d))?(\d+(?:\.\d+)+)(?:[_-][A-Za-z0-9]+)?$/;
const NOISE = /^[+\-−–±]|[:=%²³]|\d\s*(?:m2|m|cm|mm)(?![\p{L}])/iu, UNIT = /^(?:m|cm|mm|m2|bf|nf|hf|nnf|vf)$/i;
function isRoomNumber(text) {
  const match = ROOM_NUMBER.exec(String(text).replace(/\s+/g, ''));
  if (!match) return false;
  const groups = match[2].split('.');
  // Ohne Buchstaben: mindestens zwei Punkte oder drei Ziffern nach dem letzten Punkt (Masse wie «2.35» haben zwei).
  return !!match[1] || groups.length >= 3 || groups[groups.length - 1].length >= 3;
}
const pieceKind = piece => piece.kind ??= isRoomNumber(piece.str) ? 'number'
  : /\p{L}/u.test(piece.str) && !NOISE.test(piece.str) && !UNIT.test(piece.str.trim()) ? 'name' : 'noise';

// Alle Namensstücke derselben Zeile mit kleinem Abstand (ausgehend vom Stück seed).
function lineOf(index, seed) {
  const members = [seed];
  let left = 0, right = seed.width, grown = true;
  while (grown) {
    grown = false;
    const midT = (left + right) / 2;
    const cx = seed.ox + midT * seed.ux, cy = seed.oy + midT * seed.uy;
    for (const q of nearPieces(index, cx, cy, (right - left) / 2 + 3 * seed.size)) {
      if (members.includes(q) || pieceKind(q) !== 'name' || !sameStyle(seed, q)) continue;
      const { t, s } = localOf(seed, q.ox, q.oy);
      if (Math.abs(s) > 0.35 * seed.size) continue;
      const gap = Math.max(t - right, left - (t + q.width));
      if (gap > 1.2 * seed.size) continue;
      members.push(q);
      left = Math.min(left, t);
      right = Math.max(right, t + q.width);
      grown = true;
    }
  }
  const ordered = members.map(q => ({ q, t: localOf(seed, q.ox, q.oy).t })).sort((a, b) => a.t - b.t);
  let text = '', end = null;
  for (const { q, t } of ordered) {
    if (end !== null) text += t - end > 0.15 * seed.size ? ' ' : '';
    text += q.str;
    end = Math.max(end ?? -Infinity, t + q.width);
  }
  return { seed, members, left, right, text: text.replace(/\s+/g, ' ').trim() };
}

// Nächstgelegene Namenszeile gleicher Schrift direkt darüber (direction 1) bzw. darunter (-1), die sich mit der Zeile überlappt.
function neighbourLine(index, line, direction) {
  const seed = line.seed;
  let best = null, bestGap = Infinity;
  const midT = (line.left + line.right) / 2;
  const cx = seed.ox + midT * seed.ux + direction * 1.3 * seed.size * seed.nx, cy = seed.oy + midT * seed.uy + direction * 1.3 * seed.size * seed.ny;
  for (const q of nearPieces(index, cx, cy, (line.right - line.left) / 2 + 2 * seed.size)) {
    if (line.members.includes(q) || pieceKind(q) !== 'name' || !sameStyle(seed, q)) continue;
    const { t, s } = localOf(seed, q.ox, q.oy);
    const gap = s * direction;
    if (gap < 0.6 * seed.size || gap > 1.9 * seed.size) continue;
    if (t > line.right + seed.size || t + q.width < line.left - seed.size) continue;
    if (gap < bestGap) { best = q; bestGap = gap; }
  }
  return best ? lineOf(index, best) : null;
}

// Bezeichnung (ein- oder zweizeilig) ab einem Namensstück, mit Umriss im Schriftsystem des Stücks.
function designationOf(index, piece) {
  const line = lineOf(index, piece), above = neighbourLine(index, line, 1), below = neighbourLine(index, line, -1);
  const lines = [above, line, below].filter(Boolean), seed = line.seed;
  let tMin = Infinity, tMax = -Infinity, sMin = Infinity, sMax = -Infinity;
  for (const q of lines.flatMap(entry => entry.members)) {
    const { t, s } = localOf(seed, q.ox, q.oy);
    tMin = Math.min(tMin, t); tMax = Math.max(tMax, t + q.width);
    sMin = Math.min(sMin, s - 0.25 * q.size); sMax = Math.max(sMax, s + 0.95 * q.size);
  }
  return { seed, text: lines.map(entry => entry.text).join(' ').slice(0, 200), box: { tMin, tMax, sMin, sMax }, members: lines.flatMap(entry => entry.members) };
}

// Kandidaten der Art kind um einen Umriss, sortiert nach: gleiche Schrift, Lage (bevorzugte Reihenfolge), Abstand; höchstens 8 Schriftgrössen entfernt.
function nearbyOfKind(index, seed, box, kind, order, exclude = []) {
  const reach = 8 * seed.size;
  const midT = (box.tMin + box.tMax) / 2, midS = (box.sMin + box.sMax) / 2;
  const cx = seed.ox + midT * seed.ux + midS * seed.nx, cy = seed.oy + midT * seed.uy + midS * seed.ny;
  const found = [];
  for (const q of nearPieces(index, cx, cy, (box.tMax - box.tMin) / 2 + reach)) {
    if (exclude.includes(q) || pieceKind(q) !== kind) continue;
    const centre = localOf(seed, q.ox + q.ux * q.width / 2 + q.nx * q.size * 0.35, q.oy + q.uy * q.width / 2 + q.ny * q.size * 0.35);
    const place = centre.s < box.sMin ? 'below' : centre.s > box.sMax ? 'above' : 'side';
    const dx = Math.max(0, box.tMin - centre.t, centre.t - box.tMax);
    const dy = place === 'below' ? box.sMin - centre.s : place === 'above' ? centre.s - box.sMax : 0;
    const distance = Math.hypot(dx, dy);
    if (distance > reach) continue;
    found.push({ q, rank: [sameStyle(seed, q) ? 0 : 1, order.indexOf(place), distance] });
  }
  return found.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]).map(entry => entry.q);
}

// Raumname für den getippten Ort p (Seitenkoordinaten) mit Fingertoleranz tolerance (Seiteneinheiten):
// Bezeichnung + nächstgelegene Raumnummer (bevorzugt darunter); Tipp auf die Nummer sucht umgekehrt die Bezeichnung.
async function findRoomText(v, [x, y], tolerance) {
  const index = await pageText(v, v.pageIndex);
  const started = performance.now();
  let hit = null, best = Infinity;
  for (const piece of nearPieces(index, x, y, tolerance)) {
    if (pieceKind(piece) === 'noise') continue;
    const distance = pieceDistance(piece, x, y);
    if (distance <= tolerance && distance < best) { hit = piece; best = distance; }
  }
  const result = { designation: '', number: '', others: [], pieces: index.pieces.length, loadMs: index.loadMs };
  if (hit) {
    let designation = null, numbers;
    if (pieceKind(hit) === 'number') {
      const point = localOf(hit, hit.ox, hit.oy), box = { tMin: 0, tMax: hit.width, sMin: point.s - 0.25 * hit.size, sMax: 0.95 * hit.size };
      const label = nearbyOfKind(index, hit, box, 'name', ['above', 'side', 'below'])[0];
      if (label) designation = designationOf(index, label);
      numbers = [hit, ...(designation ? nearbyOfKind(index, designation.seed, designation.box, 'number', ['below', 'side', 'above'], [hit]) : [])];
    } else {
      designation = designationOf(index, hit);
      numbers = nearbyOfKind(index, designation.seed, designation.box, 'number', ['below', 'side', 'above']);
    }
    result.designation = designation?.text ?? '';
    const lowered = result.designation.toLowerCase().replace(/\s+/g, '');
    const texts = [...new Set(numbers.map(q => q.str.replace(/\s+/g, '')))].filter(text => !lowered.includes(text.toLowerCase()));
    result.number = texts[0] ?? '';
    result.others = texts.slice(1, 3);
  }
  result.searchMs = performance.now() - started;
  lastRoomSearch = result;
  return result;
}
let lastRoomSearch = null;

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
    const item = page.texts.find(entry => entry.id === action.id) ?? page.rooms.find(entry => entry.id === action.id);
    if (item) Object.assign(item, forward ? action.to : action.from);
  } else if (action.kind === 'relocate') {
    // Raum-Marke von einer anderen Seite hierher verschoben.
    const source = pageNotes(forward ? action.fromPage : action.toPage), target = pageNotes(forward ? action.toPage : action.fromPage);
    const index = source.rooms.findIndex(entry => entry.id === action.item.id);
    if (index >= 0) source.rooms.splice(index, 1);
    Object.assign(action.item, forward ? action.to : action.from);
    target.rooms.splice(forward ? target.rooms.length : Math.min(action.fromIndex, target.rooms.length), 0, action.item);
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
      if (gesture?.kind === 'room-drag') Object.assign(gesture.item, gesture.from);
      clearTimeout(gesture?.timer);
      startPinch();
      return;
    }
    const point = local(event);
    // Raum-Marke: Tipp wählt den Raum (jedes Werkzeug ausser Radierer), langes Drücken öffnet die Bearbeitung.
    const photoMark = v.tool !== 'eraser' && !v.movingRoom ? hitThumb(point) : null;
    if (photoMark) {
      gesture = { kind: 'room-press', photo: true, item: photoMark, start: point, startPage: toPage(...point), from: { x: photoMark.x, y: photoMark.y }, tx0: v.tx, ty0: v.ty, long: false };
      return;
    }
    const mark = v.tool !== 'eraser' ? hitRoom(point) : null;
    if (mark && (!v.movingRoom || v.movingRoom === mark)) {
      gesture = { kind: 'room-press', item: mark, start: point, startPage: toPage(...point), from: { x: mark.x, y: mark.y }, tx0: v.tx, ty0: v.ty, long: false };
      const press = gesture;
      press.timer = setTimeout(() => { if (gesture === press) { press.long = true; editRoom(mark); } }, 550);
      return;
    }
    const palm = v.penSeen && event.pointerType === 'touch';
    if (v.tool === 'move' || palm) { gesture = { kind: 'pan', start: point, tx0: v.tx, ty0: v.ty }; return; }
    if (v.tool === 'room') { gesture = { kind: 'room-tap', start: point, tx0: v.tx, ty0: v.ty }; return; }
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
    if ((gesture.kind === 'room-press' && !gesture.long) || gesture.kind === 'room-tap') {
      // Erst ab 8 px Bewegung ist es kein Tipp mehr: dann je nach Werkzeug ziehen, verschieben oder zeichnen.
      if (Math.hypot(point[0] - gesture.start[0], point[1] - gesture.start[1]) < 8) return;
      clearTimeout(gesture.timer);
      if (gesture.kind === 'room-press' && v.tool === 'room' && !gesture.photo) gesture.kind = 'room-drag';
      else if (gesture.kind === 'room-tap' || v.tool === 'move' || v.tool === 'room' || (v.penSeen && event.pointerType === 'touch')) gesture = { kind: 'pan', start: gesture.start, tx0: gesture.tx0, ty0: gesture.ty0 };
      else if (v.tool === 'pen') gesture = { kind: 'draw', stroke: { id: ctx.uid(), color: toolStyle.pen.color, width: strokeWidth(), points: [...toPage(...gesture.start)] }, last: gesture.start };
      else gesture = { kind: 'ignore' };
    }
    if (gesture.kind === 'room-drag') {
      const p = toPage(...point);
      gesture.item.x = gesture.from.x + p[0] - gesture.startPage[0];
      gesture.item.y = gesture.from.y + p[1] - gesture.startPage[1];
      drawNotes();
      return;
    }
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
    clearTimeout(done?.timer);
    if (!done || event.type === 'pointercancel') { if (done?.kind === 'room-drag') Object.assign(done.item, done.from); drawNotes(); return; }
    if (done.kind === 'room-press') {
      if (done.long) return;
      if (done.photo) openRoomPhoto(done.item);
      else if (v.movingRoom === done.item) { v.movingRoom = null; setViewerStatus(''); drawNotes(); }
      else if (v.tool === 'room') editRoom(done.item);
      else chooseRoom(done.item);
    } else if (done.kind === 'room-drag') {
      if (v.movingRoom === done.item) { v.movingRoom = null; setViewerStatus(''); }
      record({ kind: 'move', id: done.item.id, from: done.from, to: { x: done.item.x, y: done.item.y } });
    } else if (done.kind === 'room-tap') roomTap(done.start);
    else if (done.kind === 'draw') { pageNotes().strokes.push(done.stroke); record({ kind: 'add', list: 'strokes', item: done.stroke }); }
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
async function leaveViewer(target, roomName = null) {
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
  if (target === 'photo') { const planId = v.plan.id; ctx.openPhotoFromPlan(roomName, () => openViewer(planId)); }
  else if (target === 'capture' && roomName) ctx.openCaptureWithRoom(list.projectId, roomName);
  else if (target === 'capture') ctx.openCaptureFor(list.projectId);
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
// extras: photosOf (Raumname → Fotos), thumbnail/large (Foto-Kennung → JPEG-Bytes), annotatedPath (Ziel des PDFs).
export async function buildAnnotated(bytes, notes, extras = {}) {
  const lib = await pdfLib();
  let doc;
  try { doc = await lib.PDFDocument.load(bytes, { updateMetadata: false }); }
  catch (error) { throw Object.assign(new Error('Dieses PDF lässt sich nicht beschreiben (verschlüsselt oder beschädigt). Exportiert wird nur das Original.'), { cause: error }); }
  const helvetica = await doc.embedFont(lib.StandardFonts.Helvetica);
  const safe = text => [...text.replace(/\s+/g, ' ')].map(ch => { try { helvetica.encodeText(ch); return ch; } catch { return '?'; } }).join('');
  const pages = doc.getPages(), withPhotos = [];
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
    // Raum-Marken: Punkt und Name (ohne Fotozähler), Grösse nach Seitenformat, Name in der angezeigten Lage waagrecht.
    const { width, height } = target.getSize(), base = Math.max(width, height) / 1000;
    const ux = Math.cos(rotation * Math.PI / 180), uy = Math.sin(rotation * Math.PI / 180);
    for (const room of page.rooms ?? []) {
      const radius = 2.5 * base, size = 8 * base;
      target.drawCircle({ x: room.x, y: room.y, size: radius, color: toRgb(lib, ROOM_COLOR) });
      target.drawText(safe(room.name), { x: room.x + ux * 2 * radius + uy * 0.35 * size, y: room.y + uy * 2 * radius - ux * 0.35 * size,
        size, font: helvetica, color: toRgb(lib, ROOM_COLOR), rotate: lib.degrees(rotation) });
      const photo = extras.photosOf?.(room.name)?.[0];
      if (photo) withPhotos.push({ room, target, rotation, base, ux, uy, radius, size, photo });
    }
  }
  // Je Raum mit Foto 1: angehängte Seite mit Foto und Werten, kleines Bild mit Verknüpfung bei der Marke (nacheinander, speicherschonend).
  const rooms = new Map(); // je Raum EINE angehängte Seite, auch bei mehreren Marken desselben Raums
  for (const entry of withPhotos) { const key = roomKey(entry.room.name); if (!rooms.has(key)) rooms.set(key, []); rooms.get(key).push(entry); }
  for (const marks of rooms.values()) await addRoomPhoto(lib, doc, helvetica, safe, marks, extras);
  return doc.save();
}

// Relativer Pfad vom Ordner der Datei from zur Datei to (beide relativ zum Dokumente-Ordner, mit «/»).
function relativePath(from, to) {
  const a = from.split('/').slice(0, -1), b = to.split('/');
  let same = 0;
  while (same < a.length && same < b.length - 1 && a[same] === b[same]) same++;
  return [...Array(a.length - same).fill('..'), ...b.slice(same)].join('/');
}

function addLink(lib, doc, page, rect, entries) {
  const link = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], F: 4, ...entries });
  page.node.addAnnot(doc.context.register(link));
}

async function addRoomPhoto(lib, doc, font, safe, marks, extras) {
  const { room, target, photo } = marks[0];
  const green = toRgb(lib, ROOM_COLOR), blue = lib.rgb(0.08, 0.4, 0.75);
  const embed = async data => { try { return data ? await doc.embedJpg(data) : null; } catch (error) { console.error(error); return null; } };
  const load = async getter => { try { return getter ? await getter(photo.id) : null; } catch (error) { console.error(error); return null; } };
  const thumbnail = await embed(await load(extras.thumbnail));
  // Grosses Bild (ca. 4000 px); scheitert es, nimmt die Seite das kleine Vorschaubild – der Export bricht nie ab.
  const picture = (await embed(await load(extras.large))) ?? thumbnail;

  // Angehängte Seite (A4 quer): Titel, Foto 1 mit Datum/Datei, Werte, Rundumbild über die Breite, Verknüpfungen unten.
  const sheet = doc.addPage([842, 595]);
  sheet.drawText(safe(room.name), { x: 36, y: 552, size: 18, font, color: green });
  sheet.drawText(safe(['Foto 1', photoStamp(photo.capturedAt), photo.fileName].filter(Boolean).join(' · ')), { x: 36, y: 532, size: 10, font });
  let y = 516;
  const words = safe(photoValues(photo).join(' · ')).split(' ');
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, 10) > 770) { sheet.drawText(line, { x: 36, y, size: 10, font }); y -= 13; line = word; } else line = next;
  }
  if (line) { sheet.drawText(line, { x: 36, y, size: 10, font }); y -= 13; }
  if (picture) {
    const top = y - 6, maxWidth = 770, maxHeight = top - 60;
    const scale = Math.min(maxWidth / picture.width, maxHeight / picture.height);
    const w = picture.width * scale, h = picture.height * scale;
    sheet.drawImage(picture, { x: 36 + (maxWidth - w) / 2, y: top - h, width: w, height: h });
  }
  // «zurück zum Plan» (Pfeil als Vektor, Helvetica kennt «←» nicht) und «Originalfoto öffnen» (relativer Pfad im Exportordner).
  sheet.drawSvgPath('M 0 0 L 8 -5 L 8 5 Z', { x: 36, y: 34, color: blue });
  sheet.drawText('zurück zum Plan', { x: 50, y: 30, size: 11, font, color: blue });
  addLink(lib, doc, sheet, [30, 22, 50 + font.widthOfTextAtSize('zurück zum Plan', 11) + 6, 44], { Dest: [target.ref, 'Fit'] });
  if (photo.original && extras.annotatedPath) {
    const path = relativePath(extras.annotatedPath, photo.original), label = 'Originalfoto öffnen';
    sheet.drawText(label, { x: 300, y: 30, size: 11, font, color: blue });
    addLink(lib, doc, sheet, [294, 22, 300 + font.widthOfTextAtSize(label, 11) + 6, 44], {
      A: { S: 'Launch', F: { Type: 'Filespec', F: lib.PDFHexString.fromText(path), UF: lib.PDFHexString.fromText(path) }, NewWindow: true } });
  }

  // Kleines Bild rechts unterhalb jeder Marke (in der angezeigten Lage), Klick springt auf die angehängte Seite.
  for (const { room, target, rotation, base, ux, uy, radius, size } of thumbnail ? marks : []) {
    const w = 40 * base, h = w * thumbnail.height / thumbnail.width, k = 0.85 * size + h;
    const ox = room.x + ux * 2 * radius + uy * k, oy = room.y + uy * 2 * radius - ux * k;
    target.drawImage(thumbnail, { x: ox, y: oy, width: w, height: h, rotate: lib.degrees(rotation) });
    const corners = [[0, 0], [w, 0], [0, h], [w, h]].map(([a, b]) => [ox + ux * a - uy * b, oy + uy * a + ux * b]);
    const xs = corners.map(point => point[0]), ys = corners.map(point => point[1]);
    addLink(lib, doc, target, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], { Dest: [sheet.ref, 'Fit'] });
  }
}

// Fingerabdruck von Foto 1 und dessen Werten je Marke: ändert sich etwas, wird das notierte PDF neu geschrieben.
function markPhotosPrint(notes, photosOf) {
  const shown = [];
  for (const page of Object.values(notes.pages ?? {})) {
    for (const room of page.rooms ?? []) {
      const photo = photosOf(room.name)[0];
      if (photo) shown.push([room.name, photo.id, photo.fileName, photo.capturedAt, photo.original, photo.m]);
    }
  }
  if (!shown.length) return '';
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(shown)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 0x01000193) >>> 0; }
  return hash.toString(16);
}
const hasRooms = notes => Object.values(notes?.pages ?? {}).some(page => page.rooms?.length);

// Exportaufträge aller Pläne (für Gesamt-Export und ZIP): Original immer, notiert nur mit Notizen.
export async function planJobs() {
  const workspace = ctx.getWorkspace(), paths = ctx.planExportPaths(workspace), jobs = [];
  for (const plan of workspace.plans ?? []) {
    const place = paths.get(plan.id);
    if (!place) continue;
    jobs.push({ key: JSON.stringify(['plan', plan.id, place.original, plan.size]), path: place.original, name: place.fileName, bytes: () => ctx.getPlanData(plan.id) });
    const notes = await ctx.getNotes(plan.id);
    if (hasNotes(notes)) {
      const photosOf = remember(ctx.roomPhotos(plan.projectId)), print = markPhotosPrint(notes, photosOf);
      const extras = { photosOf, thumbnail: ctx.photoThumbnailBytes, large: ctx.photoExportJpeg, annotatedPath: place.annotated };
      jobs.push({ key: JSON.stringify(['plan-notes', plan.id, place.annotated, notes.updatedAt, ...(print ? [print] : [])]), path: place.annotated, name: place.annotatedName,
        marked: hasRooms(notes), planName: plan.name, bytes: async () => buildAnnotated(await ctx.getPlanData(plan.id), notes, extras) });
    }
  }
  return jobs;
}

// Nach Änderungen am Arbeitsbereich (Aufnahme, Messblatt, Papierkorb …): notierte PDFs mit Raum-Marken im Hintergrund
// neu schreiben, wenn sich Foto 1 oder dessen Werte geändert haben (nur mit der iPad-Hülle; Fehler wie bisher melden).
let refreshTimer = 0;
export function refreshMarkedPlans() {
  if (!ctx?.directExport) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(runRefresh, 1500);
}
async function runRefresh() {
  if (viewer || exporting || ctx.isBusy()) { refreshMarkedPlans(); return; }
  exporting = true;
  const written = [];
  try {
    const known = new Set(ctx.getWorkspace().exportHistory);
    const jobs = [];
    for (const job of await planJobs()) if (job.marked && !known.has(await ctx.exportKeyFor(job.key, job.path))) jobs.push(job);
    for (const job of jobs) {
      try { written.push(await ctx.writeBlobKeyed(job.path, new Blob([await job.bytes()], { type: 'application/pdf' }), job.key)); }
      catch (error) { console.error(error); ctx.notify(`Plan «${job.planName}»: ${error.message || 'Export fehlgeschlagen.'}`, true); }
    }
  } catch (error) { console.error(error); }
  finally { exporting = false; }
  if (written.length) await ctx.rememberExports(written).catch(error => console.error(error));
}

async function exportPlan(planId, { force = false } = {}) {
  const jobs = (await planJobs()).filter(job => JSON.parse(job.key)[1] === planId);
  const known = new Set(ctx.getWorkspace().exportHistory), written = [];
  let failure = '';
  for (const job of jobs) {
    if (!force && known.has(await ctx.exportKeyFor(job.key, job.path))) continue;
    try { written.push(await ctx.writeBlobKeyed(job.path, new Blob([await job.bytes()], { type: 'application/pdf' }), job.key)); }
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
export const roomSearchState = () => lastRoomSearch;
