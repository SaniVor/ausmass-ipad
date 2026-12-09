import { emptyWorkspace, uid, name, asCentimetres, newRoom, roomIn, validateBackup, cleanMeasurement, emptyMeasurement, hasCameraValues, hasMeasurementValues, planExport, exportPlace,
  measurementJson, cameraJson, secondaryName, MEASUREMENT_LENGTHS, NEUTRAL_DRAFT, planExportPaths, BUILD, DIAGNOSE_FOLDER, projectFolderNames, projectTitle } from './core.js';
import { openDatabase, loadWorkspace, writeWorkspace as storeWorkspace, getPhoto, getPlanData, getNotes, putNotes, getExportPreview, putExportPreview } from './db.js';
import { initPlans, openPlans, openPlanQuick, keepProject, renderPlansPage, planJobs, refreshMarkedPlans, officeServer, saveOfficeServer, normalizeServer, connectOfficeServer } from './plans.js';
import { makeZip, readZip } from './zip.js';
import { mountViewer } from './photo-viewer.js';
import { detachedId, trashId, isUserProject, systemProject, sameName, locatePhoto, assignPhotosByName, movePhotoToLegacyName, pruneDetached, forgetPhoto } from './organisation.js';
import { renderAndroidScreen, CAPTURE_LABELS, galleryCountText, galleryEmptyText } from './android-screens.js';
import { cameraStatus, takePicture, releasePhoto, directExport, pickNativeFiles, serverFolders, webShell } from './theta.js';
import { folderSupport, subfolder, normalizeSubfolder, saveSubfolder, subfolderText, rootState, projectTarget, makeRouter, targetKey, deliver, invalidateTargets, STANDARD,
  directory, directoryStats, refreshDirectory, refreshDirectoryIfDue, searchDirectory, matchProject, splitObject, normalize } from './server-export.js';

const $ = selector => document.querySelector(selector);
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const number = value => value == null ? '—' : new Intl.NumberFormat('de-CH').format(value);
const bytes = size => size < 1e6 ? `${Math.ceil(size / 1000)} KB` : `${(size / 1e6).toFixed(1)} MB`;
const date = value => new Intl.DateTimeFormat('de-CH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
let db, workspace = emptyWorkspace(), projectId, roomId, nameMode, dirty = false, busy = false;
let page = 'dashboard', editing = false;
let projectBeingEdited;
let theta = { state: 'unchecked' };
const selection = new Set();
// Galerie, Viewer und Projekte wie Android (GalleryScreen.kt, PhotoDetailScreen, ProjectsScreen.kt).
let gallery = { trash: false, query: '', projectId: null, parent: 'dashboard', selecting: false, chosen: new Set() };
let projectsView = { selecting: false, chosen: new Set(), status: '' };
let viewer = null, viewerHandle = null, photoStatus = '', exportBusy = false;
// Messblatt eines Fotos (Android MeasurementEditorScreen); liegt über Viewer bzw. Messungen-Liste.
let sheet = null;
// THETA-Status, Export und Einstellungen wie Android (eigene Statuszeilen, Zurück-Ziel des Exports).
let thetaStatus = '', exportStatus = '', exportParent = 'dashboard', offlineStatus = 'Offline wird vorbereitet …';
const VERSION = '2.6.9 (iPad)';
const thumbs = new Map();
const userProjects = () => workspace.projects.filter(isUserProject);
const cameraFields = ['f1Mm','f4Mm','f5Mm'];
// Aufnahmeseite wie Android v2.6.9: Zustand überlebt render(), damit Eingaben, Status und Sitzungsfotos bleiben.
const CAPTURE_KEYS = ['widthMm','depthMm','heightMm','underlayMm','coldWater','warmWater','referenceLengthMm','referenceDescription',...cameraFields];
const CAPTURE_TEXT = new Set(['coldWater','warmWater','referenceDescription']);
const CAPTURE_READY = 'Bereit für neue THETA-Aufnahme';
const blankCaptureFields = () => Array(CAPTURE_KEYS.length).fill('');
let capture = { projectId: null, legacyName: null, parent: 'dashboard', roomName: '', fields: blankCaptureFields(), more: false, status: CAPTURE_READY };
const sessionPhotoIds = [], captureCardStatus = new Map(), captureEditing = new Map();
const photoNames = new Map();
let photoURLs = [], backupURL, noticeTimer, waitingWorker, loadingPhotos = 0;
const currentProject = () => workspace.projects.find(project => project.id === projectId);
const currentRoom = () => roomIn(workspace, roomId);

function report(error, element) {
  console.error(error);
  let message = error?.name === 'QuotaExceededError'
    ? 'Nicht genügend Gerätespeicher. Bitte eine Sicherung erstellen und Speicher freigeben. Die bisherigen Daten bleiben erhalten.'
    : error?.message || 'Die Aktion konnte nicht abgeschlossen werden.';
  if (element) $(element).textContent = message;
  else notify(message, true);
}

function notify(message, error = false) {
  clearTimeout(noticeTimer);
  $('#notice').textContent = message;
  $('#notice').classList.toggle('error-notice', error);
  $('#notice').hidden = false;
  noticeTimer = setTimeout(() => { $('#notice').hidden = true; }, error ? 12000 : 5000);
}

async function run(action, errorElement) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button, input, select, textarea')].map(el => [el, el.disabled]);
  for (const [el] of controls) el.disabled = true;
  $('#main').setAttribute('aria-busy', 'true');
  try { await action(); }
  catch (error) { report(error, errorElement); }
  finally {
    busy = false;
    for (const [el, disabled] of controls) if (el.isConnected) el.disabled = disabled;
    $('#main').setAttribute('aria-busy', 'false');
  }
}

function leaveEditor() {
  return !dirty || confirm('Nicht gespeicherte Änderungen verwerfen?');
}

// Vollbildseiten wie Android (AppScreen.kt); jede Seite führt mit dem Link oben rechts zurück.
function navigate(next) {
  if (busy || !leaveEditor()) return;
  if (next === 'all-photos') { openGallery('dashboard', null); return; }
  if (next === 'projects' && page !== 'projects') projectsView = { selecting: false, chosen: new Set(), status: '' };
  if (next === 'theta' && page !== 'theta') thetaStatus = '';
  if (next === 'export' && page !== 'export') { exportStatus = ''; exportParent = 'dashboard'; }
  dirty=false; editing=false; selection.clear(); viewer = null; sheet = null; page=next; render(); window.scrollTo(0,0);
}

// PDF-Pläne (iPad-Zusatz): eigene Seite 'plans' mit Liste und Plan-Ansicht, siehe plans.js.
function runAsync(action) {
  return new Promise((resolve, reject) => {
    if (busy) { reject(new Error('Bitte warten, eine andere Aktion läuft noch.')); return; }
    run(async () => { try { resolve(await action()); } catch (error) { reject(error); } });
  });
}

async function shareFiles(files) {
  if (!files.length) return;
  if (navigator.canShare?.({ files })) { await navigator.share({ files }); return; }
  for (const file of files) download(file, file.name);
}

initPlans({
  escape, appDialog, uid, directExport, shareFiles, planExportPaths, runAsync,
  getWorkspace: () => workspace,
  saveWorkspace: async (next, extra = {}) => { workspace = await writeWorkspace(db, next, [], false, [], extra); },
  getPlanData: id => getPlanData(db, id), getNotes: id => getNotes(db, id), putNotes: notes => putNotes(db, notes),
  isBusy: () => busy, render: () => render(), navigate: next => navigate(next),
  showPage: next => { viewer = null; sheet = null; page = next; render(); window.scrollTo(0, 0); },
  writeBlob: (path, blob) => writeBlob(path, blob), rememberExports: keys => rememberExportsWhenIdle(keys),
  // «PDF hinzufügen» öffnet im Objektordner «Elemente/Ausführungspläne» des zugeordneten Kundenordners.
  planStart: id => { const path = userProjects().find(project => project.id === id)?.serverPath; return folderSupported && path ? { startKey: 'root', startPath: `${path.customer}/${path.object}/Elemente/Ausführungspläne` } : null; },
  // Exportverlauf je Ziel (Kundenordner oder Standardort): Schlüssel für den aktuellen Zielort bzw. nach dem Schreiben.
  exportKeyFor: async (key, path) => targetKey(key, (await currentRouter()).resolve(path)),
  writeBlobKeyed: async (path, blob, key) => targetKey(key, await writeBlob(path, blob)),
  pickNativeFiles, notify,
  // Ein Tipp zurück zur Aufnahmeseite: derselbe Formularstand (auch ungespeicherte Eingaben) bleibt erhalten.
  openCaptureFor: id => {
    if (capture.projectId === id) { viewer = null; sheet = null; page = 'captures'; render(); window.scrollTo(0, 0); }
    else openCapture(id, { parent: 'projects' });
  },
  // Raum-Marken: Tipp übernimmt nur den Raumnamen in den Formularstand und öffnet die Aufnahmeseite.
  openCaptureWithRoom: (id, name) => {
    if (capture.projectId !== id) { resetCapture(id, { parent: 'projects' }); dirty = false; editing = false; selection.clear(); }
    chooseRoomName(id, name);
    viewer = null; sheet = null; page = 'captures'; render(); window.scrollTo(0, 0);
  },
  // Gesetzte Marke: Raumname sofort in den Formularstand übernehmen, ohne die Plan-Ansicht zu verlassen.
  chooseRoomName: (id, name) => {
    if (capture.projectId !== id) resetCapture(id, { parent: 'projects' });
    chooseRoomName(id, name);
  },
  // Fotos je Raumname im Projekt (gleiche Namensregel wie beim Aufnehmen), ohne Papierkorb.
  roomPhotoCounter: id => {
    const project = userProjects().find(entry => entry.id === id), trashed = trashedSet();
    return name => {
      const room = project?.rooms.find(entry => sameName(entry.name, name));
      return room ? room.photoIds.filter(photo => !trashed.has(photo)).length : 0;
    };
  },
  currentRoomName: id => capture.projectId === id ? capture.roomName.trim() : '',
  // Fotos je Raumname im Projekt, zeitlich aufsteigend (das erste ist «Foto 1»), ohne Papierkorb.
  roomPhotos: id => {
    const project = userProjects().find(entry => entry.id === id), trashed = trashedSet();
    return name => {
      const room = project?.rooms.find(entry => sameName(entry.name, name));
      if (!room) return [];
      return room.photoIds.filter(photo => !trashed.has(photo)).map(photo => ({ id: photo, fileName: indexEntry(photo).name || '',
        capturedAt: indexEntry(photo).capturedAt ?? null, m: workspace.photoMeasurements[photo] ?? null, original: exportPlace(workspace, photo)?.original ?? '' }))
        .sort((a, b) => String(a.capturedAt ?? '').localeCompare(String(b.capturedAt ?? '')));
    };
  },
  thumbURL: id => thumbURL(id),
  photoThumbnailBytes: async id => { const photo = await getPhoto(db, id); return photo.thumbnail ? new Uint8Array(await photo.thumbnail.arrayBuffer()) : null; },
  photoExportJpeg: id => photoExportJpeg(id),
  // 360°-Viewer aus der Plan-Ansicht: «← Zurück» führt über back wieder in den Plan.
  openPhotoFromPlan: (id, back) => { viewer = { photoId: id, back }; sheet = null; page = 'captures'; render(); window.scrollTo(0, 0); }
});

// Jede Änderung am Arbeitsbereich kann Foto 1 oder Werte an Raum-Marken ändern: notierte Pläne im Hintergrund prüfen.
async function writeWorkspace(...args) {
  const result = await storeWorkspace(...args);
  refreshMarkedPlans();
  return result;
}

// Foto für das notierte PDF auf ca. 4000 px Breite verkleinern (einmal, dann im Bilddatensatz zwischengespeichert).
// Speicherschonend: wenn möglich direkt beim Dekodieren verkleinern; Fehler → null (dann nimmt das PDF das Vorschaubild).
const EXPORT_WIDTH = 4000;
async function photoExportJpeg(id) {
  try {
    const cached = await getExportPreview(db, id);
    if (cached) return cached;
  } catch { /* neu rechnen */ }
  let bitmap = null, canvas = null;
  try {
    const photo = await getPhoto(db, id);
    try { bitmap = await createImageBitmap(photo.data, { resizeWidth: EXPORT_WIDTH, resizeQuality: 'high' }); }
    catch { bitmap = await createImageBitmap(photo.data); }
    const scale = Math.min(1, EXPORT_WIDTH / bitmap.width);
    canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close(); bitmap = null;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    putExportPreview(db, id, bytes).catch(error => console.error(error));
    return bytes;
  } catch (error) { console.error(error); return null; }
  finally { bitmap?.close(); if (canvas) canvas.width = canvas.height = 0; }
}

// Über Raum-Marken gewählte Raumnamen je Projekt (nur für diese Sitzung).
const chosenRooms = new Map();
function chooseRoomName(id, name) {
  capture.roomName = name;
  capture.status = `Raum «${name}» gewählt.`;
  if (id) chosenRooms.set(id, name);
}
// Exportverlauf aus Hintergrund-Exporten erst schreiben, wenn keine andere Aktion den Arbeitsbereich ändert.
async function rememberExportsWhenIdle(keys) {
  while (busy) await new Promise(resolve => setTimeout(resolve, 250));
  busy = true;
  try { await rememberExports(keys); } finally { busy = false; }
}

function render() {
  viewerHandle?.dispose(); viewerHandle = null;
  photoURLs.forEach(URL.revokeObjectURL); photoURLs=[];
  if (page === 'plans') { ++loadingPhotos; renderPlansPage($('#main')); return; }
  const token=++loadingPhotos, room=currentRoom();
  const views = buildViews(room);
  const entries = page === 'captures' && !views.viewer && !views.sheet ? captureEntries() : [];
  renderAndroidScreen({main:$('#main'),workspace,project:currentProject(),room,page,editing,photoNames,theta,capture,captureEntries:entries,views,callbacks:{
    navigate,
    newCapture: () => openCapture(null),
    thetaCheck,
    create:openName,
    openProject,
    renameProject: id => { projectBeingEdited = id; openName('rename-project'); },
    importPhotos: () => importPhotos(null),
    backup: openBackup,
    help: () => $('#help-dialog').showModal(),
    export: exportIncremental
  }});
  if (views.sheet) { bindSheet(); return; }
  if (views.viewer) { bindViewer(views.viewer); return; }
  if (page === 'captures') { bindCapture(entries, token); showFolderHint(); }
  if (page === 'all-photos') bindGallery(views.gallery, token);
  if (page === 'projects') { bindProjects(); showFolderHint(); }
  if (page === 'measurements') $('#main').querySelectorAll('[data-sheet-photo]').forEach(button => { button.onclick = () => openSheet(button.dataset.sheetPhoto); });
  if (page === 'export') { const back = $('#main [data-export-back]'); if (back) back.onclick = () => navigate(exportParent); fillExportTargets(); }
  if (page === 'settings') {
    const update = $('#main [data-update-app]'); if (update) update.onclick = updateApp;
    bindServerSettings();
    bindFolderSettings();
    bindWebUpdate();
    const toggle = $('#main [data-diagnose-toggle]');
    if (toggle) toggle.onclick = () => {
      const on = toggle.getAttribute('aria-pressed') !== 'true';
      setDiagnose(on);
      toggle.setAttribute('aria-pressed', String(on));
      toggle.textContent = on ? 'Diagnoseprotokoll schreiben: ein' : 'Diagnoseprotokoll schreiben: aus';
      $('#main [data-diagnose-place]').hidden = !on;
    };
  }
}

// ---------- Kundenordner auf dem Büro-Server (Hülle ab Fassung 29; Kunde und Objekt ab Fassung 30) ----------

let folderSupported = false;
folderSupport().then(ok => {
  folderSupported = ok;
  // Kundenliste im Hintergrund: beim ersten Mal, danach höchstens täglich (nur wenn der Hauptordner erreichbar ist).
  if (ok) setTimeout(() => refreshDirectoryIfDue({ shouldStop: () => busy }).catch(error => console.error(error)), 3000);
});
const folderKey = name => String(name).trim().replace(/\s+/g, ' ').toLocaleLowerCase('de-CH');
const pendingText = count => count === 1 ? '1 Datei steht noch aus.' : `${count} Dateien stehen noch aus.`;
const directoryText = stats => stats ? `${stats.customers} Kunden, ${stats.objects} Objekte · Stand ${date(stats.at)}` : 'Noch keine Kundenliste eingelesen.';

// Kleiner Auswahl-Dialog (zwei Knöpfe) als Promise.
function choose(title, text, yes, no) {
  return new Promise(resolve => {
    let answer = null;
    const dialog = appDialog(title, `<p>${escape(text)}</p>`, [
      { label: no, action: context => { answer = false; context.close(); } },
      { label: yes, action: context => { answer = true; context.close(); } }]);
    dialog.dialog.addEventListener('close', () => resolve(answer));
  });
}
async function folderNames(key) {
  try { return (await serverFolders.list(key)).names ?? []; } catch { return []; }
}

// Einstellungen: Hauptordner der Kunden, Kundenliste, Unterordner, Stand des Exports.
function bindFolderSettings() {
  const status = $('#main [data-root-status]');
  if (!status) return;
  const clear = $('#main [data-root-clear]'), pending = $('#main [data-folder-pending]'), listLine = $('#main [data-directory]');
  const refresh = async () => {
    invalidateTargets();
    const root = await rootState();
    if (!status.isConnected) return;
    status.textContent = !root?.set ? 'Hauptordner der Kunden: nicht gewählt – Export an den Standardort auf dem iPad.'
      : `Hauptordner der Kunden: ${root.name} · ${root.reachable ? 'erreichbar' : 'nicht erreichbar'}`;
    clear.hidden = !root?.set;
    listLine.textContent = directoryText(directoryStats(directory()));
    const { total } = await outstanding();
    if (pending.isConnected) pending.textContent = total ? pendingText(total) : 'Alle Dateien sind exportiert.';
  };
  refresh().catch(error => console.error(error));
  $('#main [data-root-pick]').onclick = () => pickRoot().then(refresh).catch(error => report(error));
  clear.onclick = async () => {
    try { await serverFolders.clear('root'); forgetRouter(); await refresh(); } catch (error) { report(error); }
  };
  $('#main [data-directory-refresh]').onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    listLine.textContent = 'Kundenliste wird eingelesen …';
    try {
      const root = await rootState();
      if (!root?.reachable) throw new Error('Der Hauptordner der Kunden ist nicht erreichbar.');
      const result = await refreshDirectory();
      listLine.textContent = directoryText(result);
      forgetRouter();
      catchUp(true);
    } catch (error) { listLine.textContent = error.message || 'Die Kundenliste konnte nicht eingelesen werden.'; }
    finally { button.disabled = false; }
  };
  // Unterordner: gilt fest («Elemente › Ausmass»), ändern nur auf Wunsch.
  const change = $('#main [data-sub-change]'), box = $('#main [data-sub-box]'), input = $('#folder-sub'), error = $('#main [data-sub-error]'), shown = $('#main [data-sub-value]');
  change.onclick = () => { box.hidden = !box.hidden; };
  $('#main [data-sub-save]').onclick = () => {
    const value = normalizeSubfolder(input.value);
    if (value === null) { error.textContent = 'Ungültiger Unterordner. Beispiel: Elemente\\Ausmass'; error.hidden = false; return; }
    saveSubfolder(value);
    forgetRouter();
    input.value = subfolderText(value);
    shown.textContent = value ? subfolderText(value) : '(direkt im Objektordner)';
    error.hidden = true;
    box.hidden = true;
    refresh().catch(problem => console.error(problem));
  };
}

// Hauptordner wählen und prüfen, ob die Ebene stimmt (nicht ein Objekt- oder Kundenordner).
async function pickRoot() {
  const answer = await serverFolders.pick('root');
  if (answer?.cancelled) return;
  const inside = await folderNames('root');
  const wrongLevel = inside.some(name => folderKey(name) === 'elemente') || ['ausmass', 'elemente'].includes(folderKey(answer.name));
  if (wrongLevel) {
    const keep = await choose('Hauptordner prüfen', `«${answer.name}» sieht nicht wie der Hauptordner der Kunden aus (er enthält «Elemente» bzw. heisst so). Gemeint ist der oberste Ordner, in dem die Ordner der Kunden liegen.`, 'Trotzdem verwenden', 'Anderen Ordner wählen');
    if (keep === false) return pickRoot();
    if (keep === null) return;
  }
  forgetRouter();
  refreshDirectory().then(() => { forgetRouter(); catchUp(true); }).catch(error => console.error(error));
}

// Ausweg: Objektordner von Hand wählen (Lesezeichen project.<id>), mit Prüfung auf «Elemente».
async function pickProjectFolder(id) {
  try {
    const answer = await serverFolders.pick(`project.${id}`);
    if (answer?.cancelled) return;
    const inside = await folderNames(`project.${id}`);
    if (!inside.some(name => folderKey(name) === 'elemente')) {
      const keep = await choose('Ordner prüfen', `«${answer.name}» sieht nicht nach einem Objektordner aus (kein Ordner «Elemente» darin).`, 'Trotzdem', 'Anders wählen');
      if (keep === false) return pickProjectFolder(id);
      if (keep === null) { await serverFolders.clear(`project.${id}`); return; }
    }
    forgetRouter();
    notify(`Ordner «${answer.name}» verknüpft.`);
    if (!busy) render();
    catchUp(true);
  } catch (error) { report(error); }
}

// Projekt-Menü: Kunde/Objekt zuordnen, Ordner von Hand wählen bzw. lösen.
async function addFolderOptions(dialog, id) {
  const options = dialog.find('.dialog-options'), project = userProjects().find(entry => entry.id === id);
  const assign = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: 'Kunde und Objekt zuordnen' });
  assign.onclick = () => { dialog.close(); openProjectDialog('assign', id); };
  options.append(assign);
  if (!folderSupported) return;
  const linked = await serverFolders.info(`project.${id}`).catch(() => null);
  if (!options?.isConnected) return;
  const line = document.createElement('p');
  line.className = 'help-text';
  line.textContent = linked?.set ? `Ordner von Hand: ${linked.name}${linked.reachable ? '' : ' (nicht erreichbar)'}`
    : project?.serverPath ? `Kundenordner: ${project.serverPath.customer} › ${project.serverPath.object}` : 'Kein Kundenordner zugeordnet';
  const manual = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: 'Ordner von Hand wählen' });
  manual.onclick = () => { dialog.close(); pickProjectFolder(id); };
  options.append(line, manual);
  if (linked?.set) {
    const release = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: 'Verknüpfung lösen' });
    release.onclick = async () => { dialog.close(); try { await serverFolders.clear(`project.${id}`); forgetRouter(); notify('Verknüpfung gelöst.'); if (!busy) render(); } catch (error) { report(error); } };
    options.append(release);
  }
}

// «Neues Projekt», «Projekt bearbeiten», «Kunde und Objekt zuordnen»: Kunde, Strasse und Nummer, PLZ, Ort
// mit Vorschlägen aus der Kundenliste; ein Vorschlag füllt alle Felder und merkt die genaue Zuordnung.
function openProjectDialog(mode, id = null) {
  if (!db || busy || !leaveEditor()) return;
  const project = id ? userProjects().find(entry => entry.id === id) : null;
  if (id && !project) return;
  const values = { customer: project?.customer ?? '', street: project?.street ?? '', zip: project?.zip ?? '', city: project?.city ?? '' };
  let chosen = project?.serverPath ?? null, typed = false;
  const fallbackQuery = mode === 'assign' && !project?.customer ? project?.name ?? '' : '';
  const title = mode === 'create' ? 'Neues Projekt' : mode === 'assign' ? 'Kunde und Objekt zuordnen' : 'Projekt bearbeiten';
  const field = (key, label, extra = '') => `<div class="android-field"><label for="project-${key}">${label}</label><input id="project-${key}" data-project-field="${key}" maxlength="${key === 'zip' ? 10 : 100}" autocomplete="off" ${extra} value="${escape(values[key])}"></div>`;
  const dialog = appDialog(title, `${field('customer', 'Kunde')}${field('street', 'Strasse und Nummer')}
    <div class="project-place">${field('zip', 'PLZ', 'inputmode="numeric"')}${field('city', 'Ort')}</div>
    <p class="help-text" data-project-chosen></p>
    ${folderSupported && directory() ? '<div class="project-suggestions" data-suggestions></div>' : ''}`, []);
  const list = dialog.find('[data-suggestions]'), chosenLine = dialog.find('[data-project-chosen]');
  const showChosen = () => { chosenLine.textContent = chosen ? `Kundenordner: ${chosen.customer} › ${chosen.object}` : ''; };
  const update = () => {
    dialog.find('[data-dialog-button="save"]').disabled = !projectTitle(values);
    showChosen();
    if (!list) return;
    const query = typed || !fallbackQuery ? Object.values(values).join(' ') : fallbackQuery;
    const hits = query.trim() ? searchDirectory(query, 30) : [];
    list.innerHTML = hits.map((hit, index) => `<button type="button" class="text-button project-suggestion" data-suggestion="${index}">${escape(hit.customer)} › ${escape(hit.object)}</button>`).join('');
    list.querySelectorAll('[data-suggestion]').forEach(button => {
      button.onclick = () => {
        const hit = hits[Number(button.dataset.suggestion)];
        Object.assign(values, { customer: hit.customer, ...splitObject(hit.object) });
        for (const key of Object.keys(values)) dialog.find(`#project-${key}`).value = values[key];
        chosen = { customer: hit.customer, object: hit.object };
        update();
      };
    });
  };
  dialog.dialog.querySelectorAll('[data-project-field]').forEach(input => input.addEventListener('input', () => {
    values[input.dataset.projectField] = input.value;
    typed = true;
    chosen = null; // von Hand geändert: Zuordnung wird beim Export neu gesucht
    update();
  }));
  dialog.setButtons([
    { label: 'Abbrechen', action: context => context.close() },
    { label: mode === 'create' ? 'Anlegen' : 'Speichern', name: 'save', className: 'text-button', action: () => saveProjectDialog(dialog, mode, id, values, chosen) }]);
  update();
}

function saveProjectDialog(dialog, mode, id, values, chosen) {
  run(async () => {
    const fields = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
    const title = name(projectTitle(fields));
    const key = title.toLocaleLowerCase('de-CH');
    if (userProjects().some(project => project.id !== id && project.name.toLocaleLowerCase('de-CH') === key)) { dialog.error('Dieses Projekt gibt es bereits.'); return; }
    const next = structuredClone(workspace);
    let created = null, target;
    if (mode === 'create') { created = uid(); target = { id: created, name: title, rooms: [] }; next.projects.push(target); }
    else target = next.projects.find(project => project.id === id);
    target.name = title;
    for (const [field, value] of Object.entries(fields)) { if (value) target[field] = value; else delete target[field]; }
    if (chosen) target.serverPath = { ...chosen }; else delete target.serverPath;
    workspace = await writeWorkspace(db, next);
    forgetRouter();
    dialog.close();
    const parent = page === 'projects' ? 'projects' : 'dashboard';
    editing = false; dirty = false;
    // Wie Android: nach «Anlegen» sofort die Aufnahmeseite des neuen Projekts.
    if (created) { resetCapture(created, { parent }); viewer = null; sheet = null; page = 'captures'; }
    render();
  });
}

// Projekte mit Kunde und Adresse, aber ohne Zuordnung: bei genau einem passenden Objekt automatisch zuordnen.
const DISMISS_KEY = 'ausmass-zuordnung-keiner';
const dismissed = () => { try { return JSON.parse(localStorage.getItem(DISMISS_KEY) || '{}'); } catch { return {}; } };
const addressKey = project => normalize(projectTitle(project));
// owned: Aufruf innerhalb von run() (der Arbeitsbereich ist bereits für uns reserviert).
async function autoAssign({ owned = false } = {}) {
  if (!directory() || (!owned && busy)) return;
  const found = userProjects().filter(project => !project.serverPath && project.customer && project.street).map(project => [project.id, matchProject(project).exact]).filter(([, exact]) => exact);
  if (!found.length) return;
  if (!owned) busy = true;
  try {
    const next = structuredClone(workspace);
    for (const [id, exact] of found) { const project = next.projects.find(entry => entry.id === id); if (project && !project.serverPath) project.serverPath = exact; }
    workspace = await writeWorkspace(db, next);
  } finally { if (!owned) busy = false; }
  forgetRouter();
}

// Zeile «Ziel: …» und ggf. «Kundenordner bestätigen» (Aufnahmeseite und Export-Seite).
async function targetBlock(project, counts) {
  const box = document.createElement('div');
  box.className = 'help-text folder-target';
  const target = await projectTarget(project).catch(() => STANDARD);
  const count = counts?.get(project.id) ?? 0;
  const where = target.kind !== 'standard' ? target.label
    : project.serverPath ? `iPad (Kundenordner ${project.serverPath.customer} › ${project.serverPath.object} nicht erreichbar)` : 'iPad (kein Kundenordner zugeordnet)';
  box.append(Object.assign(document.createElement('p'), { textContent: `Ziel: ${where}${count ? ' · ' + (count === 1 ? '1 Datei steht aus' : `${count} Dateien stehen aus`) : ''}` }));
  if (!project.serverPath && project.customer && !target.key && dismissed()[project.id] !== addressKey(project)) {
    const { similar } = matchProject(project);
    if (similar.length) {
      const confirm = document.createElement('p');
      confirm.append('Kundenordner bestätigen: ');
      for (const entry of similar) {
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: `${entry.customer} › ${entry.object}` });
        button.onclick = () => assignServerPath(project.id, entry);
        confirm.append(button);
      }
      const none = Object.assign(document.createElement('button'), { type: 'button', className: 'text-button', textContent: 'Keiner davon' });
      none.onclick = () => {
        const map = dismissed(); map[project.id] = addressKey(project);
        try { localStorage.setItem(DISMISS_KEY, JSON.stringify(map)); } catch { /* unkritisch */ }
        confirm.remove();
      };
      confirm.append(none);
      box.append(confirm);
    }
  }
  return box;
}
function assignServerPath(id, path) {
  run(async () => {
    const next = structuredClone(workspace);
    next.projects.find(project => project.id === id).serverPath = { customer: path.customer, object: path.object };
    workspace = await writeWorkspace(db, next);
    forgetRouter();
    notify(`Kundenordner «${path.customer} › ${path.object}» zugeordnet.`);
    catchUp(true);
  }).then(render);
}

// Aufnahmeseite: Zielzeile unter dem Titel (wird ohne Neuzeichnen eingefügt).
async function showFolderHint() {
  if (!folderSupported || page !== 'captures') return;
  const project = captureProject();
  if (!project) return;
  for (let i = 0; busy && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 100)); // z. B. nach «Anlegen» (render in run)
  await autoAssign().catch(error => console.error(error));
  const current = captureProject() ?? project; // nach einer automatischen Zuordnung der neue Stand
  const { counts } = await outstanding().catch(() => ({ counts: new Map() }));
  const block = await targetBlock(current, counts);
  const anchor = $('#main .android-title');
  if (anchor?.isConnected && page === 'captures' && captureProject()?.id === project.id) { $('#main .folder-target')?.remove(); anchor.after(block); }
}

// Export-Seite: Ziel je Projekt und was dort noch aussteht.
async function fillExportTargets() {
  const box = $('#main [data-export-targets]');
  if (!box) return;
  try {
    for (let i = 0; busy && i < 50; i++) await new Promise(resolve => setTimeout(resolve, 100));
    await autoAssign();
    const { counts } = await outstanding();
    const blocks = [];
    for (const project of userProjects()) {
      if (!project.rooms.some(room => room.photoIds.length) && !counts.get(project.id)) continue;
      const block = await targetBlock(project, counts);
      block.firstChild.textContent = `${project.name}: ${block.firstChild.textContent}`;
      blocks.push(block);
    }
    if (counts.get(null)) blocks.push(Object.assign(document.createElement('p'), { textContent: `Ohne Projekt: ${STANDARD.label} · ${pendingText(counts.get(null))}` }));
    if (box.isConnected) box.replaceChildren(...blocks);
  } catch (error) { console.error(error); }
}

// Solange die App sichtbar ist und etwas aussteht, jede Minute prüfen, ob der Kundenordner erreichbar geworden ist.
const TRANSFER_CHECK_MS = 60000;
setInterval(async () => {
  if (!folderSupported || busy || catchingUp || document.visibilityState !== 'visible' || !db) return;
  try { const { total } = await outstanding(); if (total) catchUp(true); } catch (error) { console.error(error); }
}, TRANSFER_CHECK_MS);
// ---------- Selbst-Aktualisierung der Web-Schicht (Hülle ab Fassung 30) ----------
// Die Hülle lädt geänderte Dateien nativ von der fest hinterlegten Adresse und prüft sie; die Web-Seite meldet beim
// Start mit «webReady», dass sie läuft (sonst fällt die Hülle auf die vorherige Fassung zurück).
const UPDATE_SOURCE = 'https://sanivor.github.io/ausmass-ipad/update.json';
let webSupported = false;
const updateAvailable = () => { try { const build = localStorage.getItem('ausmass-update-verfuegbar'); return build && build !== BUILD ? build : ''; } catch { return ''; } };
function confirmWebLayer() {
  if (!webShell) return;
  webShell.ready(BUILD).then(answer => {
    webSupported = true;
    if (answer?.notice) notify(answer.notice, true);
    if (page === 'settings' && !busy) render();
    setTimeout(checkForUpdate, 10000);
  }).catch(() => { webSupported = false; });
}
// Höchstens einmal täglich still prüfen, ob eine neuere Fassung bereitliegt (ohne Internet bzw. im Kamera-WLAN: nichts).
async function checkForUpdate() {
  if (!webSupported || !navigator.onLine) return;
  try {
    const last = Number(localStorage.getItem('ausmass-update-pruefung') || 0);
    if (Date.now() - last < 24 * 3600 * 1000) return;
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), 8000);
    const response = await fetch(UPDATE_SOURCE, { cache: 'no-store', signal: abort.signal }).finally(() => clearTimeout(timer));
    if (!response.ok) return;
    const { build } = await response.json();
    localStorage.setItem('ausmass-update-pruefung', String(Date.now()));
    if (typeof build !== 'string' || !build || build === BUILD) { localStorage.removeItem('ausmass-update-verfuegbar'); return; }
    localStorage.setItem('ausmass-update-verfuegbar', build);
    if (localStorage.getItem('ausmass-update-gemeldet') !== build) {
      localStorage.setItem('ausmass-update-gemeldet', build);
      notify('Neue Fassung verfügbar – unter Einstellungen laden.');
    }
  } catch { /* offline oder Kamera-WLAN: still */ }
}
function bindWebUpdate() {
  const button = $('#main [data-web-update]');
  if (!button) return;
  const reset = $('#main [data-web-reset]'), status = $('#main [data-web-status]');
  const show = text => { status.textContent = text; status.hidden = !text; };
  webShell.info().then(info => { if (reset.isConnected) reset.hidden = !!info?.builtIn; }).catch(() => {});
  button.onclick = () => {
    if (busy) return;
    show('Neue Fassung wird geladen …');
    run(async () => {
      try {
        const answer = await webShell.update();
        if (answer?.current || !answer?.changed) { show('Diese Fassung ist aktuell.'); localStorage.removeItem('ausmass-update-verfuegbar'); return; }
        show(`Fassung ${answer.build} geladen – App wird neu gestartet.`);
        await prepareRestart();
        setTimeout(() => location.reload(), 1200);
      } catch (error) { show(error?.message || 'Die neue Fassung konnte nicht geladen werden.'); }
    });
  };
  reset.onclick = () => {
    if (busy) return;
    run(async () => {
      try { await webShell.reset(); show('Die eingebaute Fassung wird verwendet – App wird neu gestartet.'); await prepareRestart(); setTimeout(() => location.reload(), 1200); }
      catch (error) { show(error?.message || 'Das hat nicht geklappt.'); }
    });
  };
}
// Vor dem Neuladen: Formularstand der Aufnahmeseite für diese Sitzung merken (Notizen sichert plans.js beim Verlassen der Seite).
async function prepareRestart() {
  try {
    if (capture.projectId) sessionStorage.setItem('ausmass-neustart', JSON.stringify({ projectId: capture.projectId, roomName: capture.roomName, fields: capture.fields }));
  } catch { /* unkritisch */ }
}
function restoreAfterUpdate(id) {
  try {
    const saved = JSON.parse(sessionStorage.getItem('ausmass-neustart') || 'null');
    if (!saved || saved.projectId !== id) return;
    sessionStorage.removeItem('ausmass-neustart');
    chosenRooms.set(id, saved.roomName);
    pendingFields.set(id, saved.fields);
  } catch { /* unkritisch */ }
}
const pendingFields = new Map();
const takePendingFields = id => { const fields = pendingFields.get(id); pendingFields.delete(id); return fields; };
// Büro-Server-Adresse: nur beim Tippen auf «Speichern» prüfen und ablegen (kein Neuzeichnen beim Tippen).
function bindServerSettings() {
  const input = $('#server-address'), error = $('#main [data-server-error]'), status = $('#main [data-server-status]'), connect = $('#main [data-server-connect]');
  if (!input) return;
  $('#main [data-server-save]').onclick = () => {
    const address = normalizeServer(input.value);
    if (address === null) {
      error.textContent = 'Ungültige Adresse. Beispiel: smb://servername/freigabe';
      error.hidden = false; status.hidden = true;
      return;
    }
    saveOfficeServer(address);
    input.value = address;
    error.hidden = true;
    status.textContent = address ? 'Adresse gespeichert.' : 'Adresse entfernt.';
    status.hidden = false;
    connect.hidden = !address;
  };
  connect.onclick = () => connectOfficeServer();
}

// ---------- Fotos: Lage, Papierkorb, Vorschau ----------

const trashedSet = () => new Set(workspace.trashedPhotoIds);
const indexEntry = id => workspace.photoIndex[id] ?? { name: null, capturedAt: null };
const photoDate = id => { const value = indexEntry(id).capturedAt; return value ? androidDate(value) : ''; };

// Alle Fotos neueste zuerst (Android: nach Änderungsdatum absteigend); ohne bekanntes Datum ans Ende.
function photoEntries({ trash = false, projectId: scope = null } = {}) {
  const trashed = trashedSet(), list = [];
  let order = 0;
  for (const project of workspace.projects) {
    if (scope && project.id !== scope) continue;
    for (const room of project.rooms) for (const id of room.photoIds) {
      if (trashed.has(id) !== trash) continue;
      list.push({ id, project, room, order: order++, time: Date.parse(indexEntry(id).capturedAt ?? '') });
    }
  }
  return list.sort((a, b) => (Number.isFinite(b.time) ? b.time : -Infinity) - (Number.isFinite(a.time) ? a.time : -Infinity) || b.order - a.order);
}

const tileItem = (entry, chosen = false) => ({ id: entry.id, roomName: entry.room.name, fileName: indexEntry(entry.id).name || '', date: photoDate(entry.id), chosen });

function thumbURL(id) {
  if (!thumbs.has(id)) {
    const loading = getPhoto(db, id).then(photo => {
      rememberIndex(id, photo);
      return URL.createObjectURL(photo.thumbnail || photo.data);
    });
    loading.catch(() => thumbs.delete(id));
    thumbs.set(id, loading);
  }
  return thumbs.get(id);
}

function forgetThumb(id) {
  const loading = thumbs.get(id);
  thumbs.delete(id);
  loading?.then(url => URL.revokeObjectURL(url)).catch(() => {});
}

// Fehlende Kurzangaben (ältere Fotos) beim ersten Laden der Vorschau nachtragen.
const pendingIndex = new Map();
let indexTimer = 0;
function rememberIndex(id, photo) {
  const entry = workspace.photoIndex[id];
  if (!entry || (entry.name && entry.capturedAt) || (entry.name && !photo.capturedAt)) return;
  pendingIndex.set(id, { name: entry.name || photo.name, capturedAt: entry.capturedAt || photo.capturedAt || null });
  clearTimeout(indexTimer);
  indexTimer = setTimeout(flushIndex, 1500);
}
async function flushIndex() {
  if (!pendingIndex.size) return;
  if (busy || dirty) { indexTimer = setTimeout(flushIndex, 3000); return; }
  busy = true;
  try {
    const next = structuredClone(workspace);
    for (const [id, entry] of pendingIndex) if (next.photoIndex[id]) next.photoIndex[id] = entry;
    pendingIndex.clear();
    workspace = await writeWorkspace(db, next);
  } catch (error) { console.error(error); }
  finally { busy = false; }
}

async function fillTiles(container, items, token) {
  for (const item of items) {
    const tile = container.querySelector(`[data-gallery-item="${item.id}"]`);
    const img = tile?.querySelector('[data-thumb]');
    if (!img) continue;
    try {
      const url = await thumbURL(item.id);
      if (token !== loadingPhotos) return;
      img.src = url;
    } catch (error) {
      if (token !== loadingPhotos) return;
      img.replaceWith(Object.assign(document.createElement('span'), { className: 'gallery-placeholder', textContent: '360° öffnen' }));
    }
  }
}

function setPhotoStatus(text) {
  photoStatus = text;
  document.querySelectorAll('[data-photo-status]').forEach(element => { element.textContent = text; element.hidden = !text; });
}

// Kachel-Aktionen (Galerie und Raumseite).
function bindTiles(container, items, token, { trash = false, selecting = false, onToggle } = {}) {
  for (const item of items) {
    const tile = container.querySelector(`[data-gallery-item="${item.id}"]`);
    if (!tile) continue;
    tile.querySelector('[data-gallery-open]').onclick = () => selecting ? onToggle(item, tile) : openViewer(item.id);
    const edit = tile.querySelector('[data-gallery-edit]');
    if (edit) edit.onclick = () => trash ? restorePhoto(item.id) : editPhoto(item.id);
    const remove = tile.querySelector('[data-gallery-delete]');
    if (remove) remove.onclick = () => askDelete(item.id);
    const exporter = tile.querySelector('[data-gallery-export]');
    if (exporter) {
      exporter.addEventListener('pointerdown', () => prefetchPhoto(item.id));
      exporter.onclick = () => exportSingle(item.id);
    }
  }
  fillTiles(container, items, token);
}

// ---------- Galerie (Android GalleryScreen.kt) ----------

function openGallery(parent, scopeProjectId) {
  if (busy || !leaveEditor()) return;
  gallery = { trash: false, query: '', projectId: scopeProjectId, parent, selecting: false, chosen: new Set() };
  photoStatus = '';
  dirty = false; editing = false; viewer = null; sheet = null;
  page = 'all-photos';
  render();
  window.scrollTo(0, 0);
}

function galleryItems() {
  return photoEntries({ trash: gallery.trash, projectId: gallery.projectId }).map(entry => tileItem(entry, gallery.chosen.has(entry.id)));
}

function matchesQuery(item, query) {
  const text = query.trim().toLocaleLowerCase('de-CH');
  return !text || item.roomName.toLocaleLowerCase('de-CH').includes(text) || item.fileName.toLocaleLowerCase('de-CH').includes(text);
}

function bindGallery(view, token) {
  const main = $('#main');
  main.querySelector('[data-gallery-back]').onclick = () => {
    if (gallery.selecting) { gallery.selecting = false; gallery.chosen.clear(); render(); return; }
    if (gallery.trash) { gallery = { ...gallery, trash: false, query: '' }; photoStatus = ''; render(); return; }
    navigate(gallery.parent);
  };
  const trashButton = main.querySelector('[data-gallery-trash]');
  if (trashButton) trashButton.onclick = () => { gallery = { ...gallery, trash: true, query: '', selecting: false, chosen: new Set() }; photoStatus = ''; render(); };
  const select = main.querySelector('[data-gallery-select]');
  if (select) select.onclick = () => { gallery.selecting = true; gallery.chosen.clear(); render(); };
  const importer = main.querySelector('[data-gallery-import]');
  if (importer) importer.onclick = () => importPhotos(gallery.projectId);
  const move = main.querySelector('[data-move-selected]');
  if (move) move.onclick = () => assignDialog({ preselected: [...gallery.chosen] });
  const cancel = main.querySelector('[data-move-cancel]');
  if (cancel) cancel.onclick = () => { gallery.selecting = false; gallery.chosen.clear(); render(); };
  // Suche filtert die vorhandenen Kacheln, ohne die Seite neu zu zeichnen (Fokus und Tastatur bleiben).
  const search = main.querySelector('#gallery-search');
  search.addEventListener('input', () => {
    gallery.query = search.value;
    let visible = 0;
    for (const item of view.items) {
      const shown = matchesQuery(item, gallery.query);
      main.querySelector(`[data-gallery-item="${item.id}"]`).hidden = !shown;
      if (shown) visible++;
    }
    main.querySelector('[data-gallery-count]').textContent = galleryCountText(visible, view.items.length, gallery.query);
    const empty = main.querySelector('[data-gallery-empty]');
    empty.textContent = galleryEmptyText(view.items.length, gallery.trash);
    empty.hidden = visible > 0;
  });
  const toggle = (item, tile) => {
    if (gallery.chosen.has(item.id)) gallery.chosen.delete(item.id); else gallery.chosen.add(item.id);
    const chosen = gallery.chosen.has(item.id);
    tile.querySelector('[data-gallery-open]').setAttribute('aria-pressed', String(chosen));
    tile.querySelector('.gallery-check').textContent = chosen ? '☑' : '☐';
    main.querySelector('[data-move-count]').textContent = `${gallery.chosen.size} ausgewählt`;
    main.querySelector('[data-move-selected]').disabled = !gallery.chosen.size;
  };
  bindTiles(main, view.items, token, { trash: gallery.trash, selecting: gallery.selecting, onToggle: toggle });
}

// ---------- 360°-Viewer als Seite (Android PhotoDetailScreen) ----------

function openViewer(id) {
  if (busy) return;
  viewer = { photoId: id };
  render();
  window.scrollTo(0, 0);
}

function closeViewer() {
  const back = viewer?.back;
  viewer = null;
  if (back) { back(); return; } // aus der Plan-Ansicht geöffnet: zurück an dieselbe Planstelle
  render();
}

let prefetched = null;
function prefetchPhoto(id) {
  if (prefetched?.id !== id) prefetched = { id, loading: getPhoto(db, id) };
  prefetched.loading.catch(() => { prefetched = null; });
  return prefetched.loading;
}

// Einzelbild exportieren: über das Teilen-Menü (Android: Speicherort wählen).
async function exportSingle(id) {
  if (exportBusy || busy) return;
  exportBusy = true;
  document.querySelectorAll('[data-gallery-export],[data-viewer-export]').forEach(button => { button.disabled = true; });
  setPhotoStatus('Speicherort für das Originalbild wählen …');
  try {
    const photo = await prefetchPhoto(id);
    const file = new File([photo.data], photo.name, { type: photo.type });
    try {
      if (!navigator.canShare?.({ files: [file] })) throw Object.assign(new Error('Teilen nicht verfügbar'), { name: 'NotSupportedError' });
      await navigator.share({ files: [file] });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      download(file, photo.name);
    }
    setPhotoStatus('Bild exportiert ✓');
  } catch (error) {
    setPhotoStatus(error?.name === 'AbortError' ? 'Export abgebrochen' : 'Bildexport fehlgeschlagen. Bitte erneut versuchen.');
  } finally {
    exportBusy = false;
    document.querySelectorAll('[data-gallery-export],[data-viewer-export]').forEach(button => { button.disabled = false; });
  }
}

function bindViewer(view) {
  const main = $('#main'), id = viewer.photoId;
  main.querySelector('[data-viewer-back]').onclick = closeViewer;
  main.querySelector('[data-viewer-measure]').onclick = () => openSheet(id);
  const exporter = main.querySelector('[data-viewer-export]');
  exporter.addEventListener('pointerdown', () => prefetchPhoto(id));
  exporter.onclick = () => exportSingle(id);
  main.querySelector('[data-viewer-edit]').onclick = () => view.trashed ? restorePhoto(id) : editPhoto(id);
  main.querySelector('[data-viewer-delete]').onclick = () => askDelete(id);
  const stage = main.querySelector('[data-viewer-stage]'), error = main.querySelector('[data-viewer-error]');
  const token = loadingPhotos;
  prefetchPhoto(id).then(photo => {
    if (token !== loadingPhotos || !viewer) return;
    rememberIndex(id, photo);
    viewerHandle = mountViewer(stage, photo, problem => { error.textContent = problem.message; error.hidden = false; });
  }).catch(problem => { if (token === loadingPhotos) { error.textContent = problem.message; error.hidden = false; } });
}

// ---------- Seitenmodelle ----------

function buildViews(room) {
  if (sheet) {
    const view = sheetView();
    if (view) return { sheet: view };
    sheet = null;
  }
  if (page === 'measurements') return { measurements: { rows: measurementRows() } };
  if (viewer) {
    const found = locatePhoto(workspace, viewer.photoId);
    if (!found) viewer = null;
    else return { viewer: { roomName: found.room.name, date: photoDate(viewer.photoId), trashed: trashedSet().has(viewer.photoId), status: photoStatus, exportBusy } };
  }
  if (page === 'all-photos') {
    const items = galleryItems();
    return { gallery: { trash: gallery.trash, selecting: gallery.selecting, chosenCount: gallery.chosen.size, query: gallery.query,
      items, visible: items.filter(item => matchesQuery(item, gallery.query)).length, status: photoStatus, exportBusy } };
  }
  if (page === 'dashboard') return { dashboard: dashboardSummary() };
  if (page === 'theta') return { theta: { status: thetaStatus, camera: theta.state === 'connected' ? theta.camera : null, native: !!directExport } };
  if (page === 'export') return { exportPage: { status: exportStatus, direct: !!directExport, folders: folderSupported, backLabel: exportParent === 'captures' ? 'Aufnahmen' : exportParent === 'projects' ? 'Projekte' : 'Dashboard' } };
  if (page === 'settings') return { settings: { version: VERSION, build: BUILD, native: !!directExport, diagnose: diagnoseWanted(), web: webSupported ? { available: updateAvailable() } : null, offline: offlineStatus, update: !!waitingWorker, server: officeServer(), folders: folderSupported ? { sub: subfolderText(subfolder()), subLabel: subfolder().split('/').filter(Boolean).join(' › ') || 'Objektordner', directory: directoryText(directoryStats(directory())) } : null } };
  if (page === 'projects') {
    const trashed = trashedSet(), detached = workspace.projects.find(project => project.id === detachedId);
    const names = [...new Set((detached?.rooms ?? []).filter(entry => entry.photoIds.some(id => !trashed.has(id))).map(entry => entry.name))]
      .sort((a, b) => a.localeCompare(b, 'de-CH', { sensitivity: 'base' }));
    for (const chosen of [...projectsView.chosen]) if (!names.includes(chosen)) projectsView.chosen.delete(chosen);
    return { projects: { projects: userProjects(), legacyNames: names, selecting: projectsView.selecting, chosen: projectsView.chosen, status: projectsView.status } };
  }
  return {};
}

// Android loadDashboardSummary: Räume = Projekträume + Raumnamen ohne Projekt (ohne «Ohne Raumname»),
// Aufnahmen ohne Papierkorb, letzte Aufnahme nach Zeit.
function dashboardSummary() {
  const active = photoEntries({});
  const legacy = new Set(active.filter(entry => entry.project.id === detachedId).map(entry => entry.room.name).filter(roomName => roomName.trim() && roomName !== 'Ohne Raumname'));
  const rooms = legacy.size + userProjects().reduce((sum, project) => sum + project.rooms.length, 0);
  const latest = active.find(entry => Number.isFinite(entry.time));
  return { rooms, photos: active.length, latest: latest ? androidDate(new Date(latest.time).toISOString()) : '' };
}

// ---------- App-eigene Dialoge (Android AlertDialog) ----------

function appDialog(title, bodyHTML, buttons = []) {
  const dialog = document.createElement('dialog');
  dialog.className = 'app-dialog';
  dialog.innerHTML = '<div class="dialog-heading"><h2></h2></div><div class="app-dialog-body"></div><p class="error" data-dialog-error role="alert" hidden></p><div class="dialog-actions"></div>';
  dialog.querySelector('h2').textContent = title;
  const context = {
    dialog,
    find: selector => dialog.querySelector(selector),
    close: () => { if (dialog.open) dialog.close(); },
    error(text) { const element = dialog.querySelector('[data-dialog-error]'); element.textContent = text; element.hidden = !text; },
    setBody(html) { dialog.querySelector('.app-dialog-body').innerHTML = html; },
    setButtons(list) {
      const row = dialog.querySelector('.dialog-actions');
      row.replaceChildren(...list.map(entry => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = entry.className || 'text-button';
        button.textContent = entry.label;
        button.disabled = !!entry.disabled;
        if (entry.name) button.dataset.dialogButton = entry.name;
        button.onclick = () => entry.action(context);
        return button;
      }));
    }
  };
  context.setBody(bodyHTML);
  context.setButtons(buttons);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return context;
}

const closeButton = label => ({ label, action: context => context.close() });

// «Foto bearbeiten» wie Android: Raumnamen bearbeiten, In Projekt verschieben, Aus Projekt entfernen.
function editPhoto(id) {
  if (busy) return;
  const found = locatePhoto(workspace, id);
  if (!found) return;
  const inProject = found.project.id !== detachedId;
  const dialog = appDialog('Foto bearbeiten', `<div class="dialog-options"><button type="button" class="text-button" data-option="rename">Raumnamen bearbeiten</button><button type="button" class="text-button" data-option="move">In Projekt verschieben</button>${inProject ? '<button type="button" class="text-button" data-option="detach">Aus Projekt entfernen</button>' : ''}</div>`, [closeButton('Schliessen')]);
  dialog.find('[data-option="rename"]').onclick = () => { dialog.close(); renameDialog(id); };
  dialog.find('[data-option="move"]').onclick = () => { dialog.close(); assignDialog({ preselected: [id] }); };
  const detach = dialog.find('[data-option="detach"]');
  if (detach) detach.onclick = () => run(async () => {
    try {
      const next = structuredClone(workspace), current = locatePhoto(next, id);
      movePhotoToLegacyName(next, id, current.room.name);
      workspace = await writeWorkspace(db, next);
      dialog.close();
    } catch (error) { console.error(error); setPhotoStatus('Projektzuordnung konnte nicht entfernt werden.'); }
  }).then(render);
}

// Android saveRoomName: Projektraum umbenennen; ohne Projekt betrifft es nur dieses Foto (leer = «Ohne Raumname»).
async function savePhotoRoomName(id, value) {
  const next = structuredClone(workspace), found = locatePhoto(next, id);
  if (!found) return false;
  const roomName = String(value).trim();
  if (found.project.id === detachedId) {
    const legacyName = roomName || 'Ohne Raumname';
    if (legacyName.length > 200) return false;
    movePhotoToLegacyName(next, id, legacyName);
  } else {
    if (!roomName || roomName.length > 200 || found.project.rooms.some(room => room.id !== found.room.id && sameName(room.name, roomName))) return false;
    found.room.name = roomName;
    found.room.updatedAt = new Date().toISOString();
  }
  workspace = await writeWorkspace(db, next);
  return true;
}

function renameDialog(id) {
  const found = locatePhoto(workspace, id);
  if (!found) return;
  const dialog = appDialog('Raumname bearbeiten', `<div class="android-field"><label for="dialog-room-name">Raumname</label><input id="dialog-room-name" maxlength="100" autocomplete="off" value="${escape(found.room.name)}"></div>`, []);
  const input = dialog.find('#dialog-room-name');
  const save = () => run(async () => {
    let saved = false;
    try { saved = await savePhotoRoomName(id, input.value); } catch (error) { console.error(error); }
    if (saved) dialog.close();
    else dialog.error('Name konnte nicht gespeichert werden. Prüfe, ob er bereits vergeben ist.');
  }).then(render);
  dialog.setButtons([closeButton('Abbrechen'), { label: 'Speichern', name: 'save', disabled: !input.value.trim(), action: save }]);
  input.addEventListener('input', () => { dialog.find('[data-dialog-button="save"]').disabled = !input.value.trim(); dialog.error(''); });
}

// Android AssignPhotosDialog: «In Projekt verschieben» (vorgewählte Fotos) bzw. «Fotos hinzufügen» (Auswahl im Dialog).
function assignDialog({ preselected = null, presetProjectId = null }) {
  if (busy) return;
  let chosenProject = presetProjectId, query = '';
  const chosen = new Set();
  const available = photoEntries({}).filter(entry => isUserProject(entry.project) || entry.project.id === detachedId).map(entry => tileItem(entry));
  const dialog = appDialog(preselected ? 'In Projekt verschieben' : 'Fotos hinzufügen', '', []);
  const selected = () => preselected ?? [...chosen];
  const update = () => {
    const button = dialog.find('[data-dialog-button="assign"]');
    if (button) button.disabled = !selected().length;
    const count = dialog.find('[data-assign-count]');
    if (count) count.textContent = `${chosen.size} ausgewählt`;
  };
  const draw = () => {
    const project = userProjects().find(entry => entry.id === chosenProject);
    dialog.error('');
    if (!project) {
      const projects = userProjects();
      dialog.setBody(`${projects.length ? '' : '<p>Lege zuerst ein Projekt an.</p>'}<div class="dialog-list">${projects.map(entry => `<button type="button" class="secondary-button" data-choose-project="${entry.id}">${escape(entry.name)}</button>`).join('')}</div>`);
      dialog.dialog.querySelectorAll('[data-choose-project]').forEach(button => { button.onclick = () => { chosenProject = button.dataset.chooseProject; draw(); }; });
      dialog.setButtons([closeButton('Abbrechen')]);
      return;
    }
    const count = preselected?.length ?? 0;
    const list = preselected ? '' : `<div class="android-field"><label for="assign-search">Raum oder Dateiname suchen</label><input id="assign-search" maxlength="200" autocomplete="off" value="${escape(query)}"></div><p data-assign-count>${chosen.size} ausgewählt</p>
      <div class="dialog-list">${available.map(item => `<label class="assign-row" data-assign-row="${item.id}" ${matchesQuery(item, query) ? '' : 'hidden'}><input type="checkbox" data-assign="${item.id}" ${chosen.has(item.id) ? 'checked' : ''}><span><span>${escape(item.roomName)}</span><small>${escape(item.fileName)}</small></span></label>`).join('')}</div>
      <p data-assign-none ${available.some(item => matchesQuery(item, query)) ? 'hidden' : ''}>Keine Aufnahmen gefunden.</p>`;
    dialog.setBody(`<p><strong>${escape(project.name)}</strong></p>${preselected && count ? `<p>${count === 1 ? '1 Foto ausgewählt' : `${count} Fotos ausgewählt`}</p>` : ''}<p>Die vorhandenen Raumnamen und Messdaten werden übernommen.</p>${presetProjectId ? '' : '<button type="button" class="text-button" data-switch-project>Projekt wechseln</button>'}${list}${preselected && !count ? '<p>Keine Aufnahmen gefunden.</p>' : ''}`);
    const switcher = dialog.find('[data-switch-project]');
    if (switcher) switcher.onclick = () => { chosenProject = null; draw(); };
    const search = dialog.find('#assign-search');
    if (search) search.addEventListener('input', () => {
      query = search.value;
      let any = false;
      for (const item of available) {
        const shown = matchesQuery(item, query);
        dialog.find(`[data-assign-row="${item.id}"]`).hidden = !shown;
        any = any || shown;
      }
      dialog.find('[data-assign-none]').hidden = any;
    });
    dialog.dialog.querySelectorAll('[data-assign]').forEach(box => { box.onchange = () => { if (box.checked) chosen.add(box.dataset.assign); else chosen.delete(box.dataset.assign); dialog.error(''); update(); }; });
    dialog.setButtons([closeButton('Abbrechen'), { label: 'In Projekt übernehmen', name: 'assign', className: 'text-button', disabled: !selected().length, action: () => assign(project) }]);
  };
  const assign = project => run(async () => {
    const ids = selected();
    try {
      const next = structuredClone(workspace), trashed = new Set(next.trashedPhotoIds);
      if (!ids.length || ids.some(id => trashed.has(id) || !locatePhoto(next, id))) throw new Error('Auswahl ungültig');
      assignPhotosByName(next, ids, project.id);
      workspace = await writeWorkspace(db, next);
      const message = `${ids.length === 1 ? '1 Foto' : `${ids.length} Fotos`} nach «${project.name}» verschoben.`;
      if (page === 'projects' && !viewer) projectsView.status = message; else setPhotoStatus(message);
      gallery.selecting = false; gallery.chosen.clear();
      projectsView.selecting = false; projectsView.chosen.clear();
      dialog.close();
    } catch (error) { console.error(error); dialog.error('Zuordnung konnte nicht gespeichert werden.'); }
  }).then(render);
  draw();
}

// Schutz wie Android protectedPhotoPaths: Fotos mit gespeicherten Messdaten oder in einer Messserie.
async function isProtected(id) {
  return isLinked(id);
}
const isLinked = id => !!workspace.photoMeasurements[id] || Object.values(workspace.photoMeasurements).some(m => m.secondaryPhotoId === id);

// ---------- Messungen und Messblatt je Foto (Android MainActivity: MEASUREMENTS, MeasurementEditorScreen) ----------

// Android: je (Projektraum bzw. Raumname ohne Projekt) das Foto mit den jüngsten Messdaten; Papierkorb nur, wenn verknüpft.
function measurementRows() {
  const trashed = trashedSet(), groups = new Map();
  for (const entry of photoEntries({}).concat(photoEntries({ trash: true }))) {
    if (trashed.has(entry.id) && !isLinked(entry.id)) continue;
    const legacy = entry.project.id === detachedId;
    const key = legacy ? 'legacy:' + entry.room.name : entry.room.id;
    const time = Date.parse(workspace.photoMeasurements[entry.id]?.updatedAt ?? '') || 0;
    const current = groups.get(key);
    if (!current || time > current.time) groups.set(key, { photoId: entry.id, time, label: legacy ? entry.room.name : `${entry.project.name} · ${entry.room.name}` });
  }
  const key = row => row.label.toLowerCase();
  return [...groups.values()].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
}

const SHEET_KEYS = ['referenceLengthMm', 'referenceDescription', 'widthMm', 'depthMm', 'heightMm', 'underlayMm', 'coldWater', 'warmWater', 'f1Mm', 'f4Mm', 'f5Mm'];
const sheetForm = m => ({ ...Object.fromEntries(SHEET_KEYS.map(key => [key, MEASUREMENT_LENGTHS.includes(key) ? asCentimetres(m[key]) : String(m[key] ?? '')])), secondaryPhotoId: m.secondaryPhotoId });

function openSheet(photoId) {
  if (busy || !locatePhoto(workspace, photoId)) return;
  const saved = workspace.photoMeasurements[photoId] ?? emptyMeasurement();
  sheet = { photoId, editing: !saved.updatedAt, form: sheetForm(saved), status: '' };
  render();
  window.scrollTo(0, 0);
}

// Android: andere Fotos desselben Projektraums bzw. (ohne Projekt) mit gleichem Raumnamen, nicht im Papierkorb; dazu die gewählte Aufnahme 2.
function sheetCandidates(found) {
  const trashed = trashedSet(), legacy = found.project.id === detachedId;
  return photoEntries({}).filter(entry => entry.id !== sheet.photoId && (entry.id === sheet.form.secondaryPhotoId
    || (!trashed.has(entry.id) && (legacy ? entry.project.id === detachedId && entry.room.name === found.room.name : entry.room.id === found.room.id))));
}

// Android parseCmToMm: Komma oder Punkt, gerundet auf mm; Unlesbares bleibt leer.
function lenientMm(text) {
  const value = Number(String(text).trim().replace(',', '.'));
  if (!String(text).trim() || !Number.isFinite(value)) return null;
  const mm = Math.round(value * 10);
  return mm >= 0 && mm <= 2147483647 ? mm : null;
}

function calibrationText(form) {
  if (!form.secondaryPhotoId) return 'Noch nicht bereit: zweite THETA-Aufnahme fehlt.';
  if (lenientMm(form.referenceLengthMm) == null) return 'Noch nicht bereit: bekannte Referenzlänge fehlt.';
  return 'Bereit für Geometrie-Berechnung ✓';
}

function sheetView() {
  const found = locatePhoto(workspace, sheet.photoId);
  if (!found) return null;
  const saved = workspace.photoMeasurements[sheet.photoId] ?? emptyMeasurement();
  const savedForm = sheetForm(saved);
  const name = id => indexEntry(id).name || 'Aufnahme';
  return { roomName: found.room.name, fileName: name(sheet.photoId), editing: sheet.editing, hasSaved: !!saved.updatedAt,
    saved: savedForm, secondaryName: saved.secondaryPhotoId ? name(saved.secondaryPhotoId) : '', form: sheet.form, status: sheet.status,
    candidates: sheetCandidates(found).map(entry => ({ id: entry.id, name: name(entry.id), chosen: entry.id === sheet.form.secondaryPhotoId })),
    calibration: calibrationText(sheet.form) };
}

function closeSheet() {
  sheet = null;
  render();
  window.scrollTo(0, 0);
}

function bindSheet() {
  const main = $('#main');
  main.querySelector('[data-sheet-back]').onclick = closeSheet;
  const edit = main.querySelector('[data-sheet-edit]');
  if (edit) edit.onclick = () => {
    sheet.form = sheetForm(workspace.photoMeasurements[sheet.photoId] ?? emptyMeasurement());
    sheet.status = ''; sheet.editing = true; render(); window.scrollTo(0, 0);
  };
  const cancel = main.querySelector('[data-sheet-cancel]');
  if (cancel) cancel.onclick = () => {
    sheet.form = sheetForm(workspace.photoMeasurements[sheet.photoId] ?? emptyMeasurement());
    sheet.status = 'Änderungen verworfen. Gespeicherte Werte bleiben erhalten.'; sheet.editing = false; render(); window.scrollTo(0, 0);
  };
  // Eingaben nur im Zustand ablegen; der Kalibrierstatus wird gezielt nachgeführt (kein Neuzeichnen beim Tippen).
  main.querySelectorAll('[data-sheet-field]').forEach(input => input.addEventListener('input', () => {
    sheet.form[input.dataset.sheetField] = input.value;
    const status = main.querySelector('[data-sheet-calibration]');
    if (status) status.textContent = calibrationText(sheet.form);
  }));
  main.querySelectorAll('[data-sheet-secondary]').forEach(button => { button.onclick = () => {
    sheet.form.secondaryPhotoId = button.dataset.sheetSecondary;
    sheet.status = 'Aufnahme 2 gewählt: ' + (indexEntry(button.dataset.sheetSecondary).name || '');
    const y = window.scrollY; render(); window.scrollTo(0, y);
  }; });
  const save = main.querySelector('[data-sheet-save]');
  if (save) save.onclick = saveSheet;
}

function saveSheet() {
  if (busy) return;
  let camera;
  try {
    camera = { f1Mm: captureMm(sheet.form.f1Mm, 'F1'), f4Mm: captureMm(sheet.form.f4Mm, 'F4', true), f5Mm: captureMm(sheet.form.f5Mm, 'F5', true) };
  } catch (error) { sheet.status = error.message; const element = $('[data-sheet-status]'); if (element) { element.textContent = error.message; element.hidden = false; } return; }
  const photoId = sheet.photoId;
  run(async () => {
    const before = workspace.photoMeasurements[photoId] ?? emptyMeasurement();
    let saved = false, exported = null;
    try {
      const next = structuredClone(workspace), found = locatePhoto(next, photoId);
      const form = sheet.form, ids = new Set(Object.keys(next.photoIndex));
      next.photoMeasurements[photoId] = cleanMeasurement({ ...before, roomName: found.room.name, ...camera,
        widthMm: lenientMm(form.widthMm), depthMm: lenientMm(form.depthMm), heightMm: lenientMm(form.heightMm),
        underlayMm: lenientMm(form.underlayMm), referenceLengthMm: lenientMm(form.referenceLengthMm),
        coldWater: form.coldWater.trim(), warmWater: form.warmWater.trim(), referenceDescription: form.referenceDescription.trim(),
        secondaryPhotoId: form.secondaryPhotoId, maxAllowedErrorMm: 5, updatedAt: new Date().toISOString() }, ids, photoId);
      workspace = await writeWorkspace(db, next);
      saved = true;
      exported = await exportAfterSheet(photoId, before);
    } catch (error) { console.error(error); }
    sheet.status = !saved ? 'Speichern fehlgeschlagen'
      : exported === true ? 'Ausmassdaten gespeichert + exportiert ✓'
      : exported === false ? 'Ausmassdaten gespeichert ✓ · Export fehlgeschlagen' : 'Ausmassdaten gespeichert ✓';
    if (saved) { sheet.form = sheetForm(workspace.photoMeasurements[photoId]); sheet.editing = false; }
  }).then(() => { render(); window.scrollTo(0, 0); });
}

// Android nach «Ausmassdaten speichern»: messdaten.json und kameraposition.json (auch leer, wenn vorher Werte da waren).
// Ohne Brücke kein automatischer Export (null).
async function exportAfterSheet(photoId, before) {
  if (!directExport) return null;
  const place = exportPlace(workspace, photoId);
  if (!place) return false;
  let ok = await writeMeasurementFile(place);
  const m = place.measurement;
  try {
    if (hasCameraValues(m) || hasCameraValues(before)) await writeJson(place.camera, cameraJson(place.photoName, place.roomName, m));
  } catch (error) { console.error(error); ok = false; }
  diagnose(`Ausmassdaten speichern OK: ${place.photoName}, Export=${ok}`);
  return ok;
}

async function askDelete(id) {
  if (busy || exportBusy) return;
  const trashed = trashedSet().has(id), isLinked = await isProtected(id);
  if (trashed && isLinked) {
    appDialog('Mit Messdaten verknüpft', '<p>Dieses Foto gehört zu gespeicherten Messdaten oder einer Messserie. Es bleibt im Papierkorb und kann jederzeit wiederhergestellt werden.</p>', [closeButton('Schliessen')]);
    return;
  }
  const message = trashed ? 'Das Original wird dauerhaft aus der App gelöscht. Bereits exportierte Kopien bleiben erhalten.'
    : isLinked ? 'Das Foto wird im Papierkorb abgelegt. Gespeicherte Messdaten und Messserien bleiben zugänglich.'
    : 'Das Foto wird im Papierkorb abgelegt und kann wiederhergestellt werden.';
  appDialog(trashed ? 'Foto endgültig löschen?' : 'Foto löschen?', `<p>${message}</p>`, [closeButton('Abbrechen'), {
    label: trashed ? 'Endgültig löschen' : 'In den Papierkorb',
    action: dialog => run(async () => {
      try {
        const next = structuredClone(workspace);
        if (trashed) forgetPhoto(next, id);
        else next.trashedPhotoIds = [...new Set([...next.trashedPhotoIds, id])];
        workspace = await writeWorkspace(db, next, [], false, trashed ? [id] : []);
        if (trashed) { forgetThumb(id); const at = sessionPhotoIds.indexOf(id); if (at >= 0) sessionPhotoIds.splice(at, 1); }
        if (viewer?.photoId === id) viewer = null;
        gallery.chosen.delete(id);
        photoStatus = trashed ? 'Foto gelöscht.' : 'Foto in den Papierkorb gelegt.';
        dialog.close();
      } catch (error) { console.error(error); dialog.error('Aktion konnte nicht abgeschlossen werden.'); }
    }).then(render)
  }]);
}

function restorePhoto(id) {
  run(async () => {
    try {
      const next = structuredClone(workspace);
      next.trashedPhotoIds = next.trashedPhotoIds.filter(entry => entry !== id);
      workspace = await writeWorkspace(db, next);
      if (viewer?.photoId === id) viewer = null;
      photoStatus = 'Foto wiederhergestellt.';
    } catch (error) { console.error(error); photoStatus = 'Foto konnte nicht wiederhergestellt werden.'; }
  }).then(render);
}

// ---------- Projekte (Android ProjectsScreen.kt) ----------

function holdToOpen(element, action) {
  let timer = 0, held = false;
  const stop = () => { clearTimeout(timer); timer = 0; };
  element.addEventListener('pointerdown', () => { held = false; stop(); timer = setTimeout(() => { timer = 0; held = true; action(); }, 500); });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) element.addEventListener(type, stop);
  element.addEventListener('contextmenu', event => event.preventDefault());
  element.addEventListener('click', event => { if (held) { event.stopImmediatePropagation(); event.preventDefault(); held = false; } }, true);
}

function projectMenu(id) {
  const project = userProjects().find(entry => entry.id === id);
  if (!project || busy) return;
  const dialog = appDialog(project.name, '<div class="dialog-options"><button type="button" class="text-button" data-option="edit">Projekt bearbeiten</button><button type="button" class="text-button" data-option="add">Fotos hinzufügen</button><button type="button" class="text-button" data-option="plans">Pläne (PDF)</button><button type="button" class="text-button" data-option="delete">Projekt löschen</button></div>', [closeButton('Schliessen')]);
  dialog.find('[data-option="plans"]').onclick = () => { dialog.close(); openPlans(id, 'projects'); };
  dialog.find('[data-option="edit"]').onclick = () => { dialog.close(); projectBeingEdited = id; openName('rename-project'); };
  dialog.find('[data-option="add"]').onclick = () => { dialog.close(); assignDialog({ presetProjectId: id }); };
  dialog.find('[data-option="delete"]').onclick = () => { dialog.close(); deleteProject(id); };
  addFolderOptions(dialog, id);
}

const legacyPhotoIds = roomName => {
  const trashed = trashedSet(), detached = workspace.projects.find(project => project.id === detachedId);
  return (detached?.rooms ?? []).filter(room => room.name === roomName).flatMap(room => room.photoIds).filter(id => !trashed.has(id));
};

function legacyMenu(roomName) {
  if (busy) return;
  const dialog = appDialog(roomName, '<div class="dialog-options"><button type="button" class="text-button" data-option="open">Öffnen</button><button type="button" class="text-button" data-option="move">In Projekt verschieben</button></div>', [closeButton('Schliessen')]);
  dialog.find('[data-option="open"]').onclick = () => { dialog.close(); openCapture(null, { legacyName: roomName, parent: 'projects' }); };
  dialog.find('[data-option="move"]').onclick = () => { dialog.close(); assignDialog({ preselected: legacyPhotoIds(roomName) }); };
}

function bindProjects() {
  const main = $('#main');
  main.querySelectorAll('[data-open-project]').forEach(button => {
    holdToOpen(button, () => projectMenu(button.dataset.openProject));
    button.onclick = () => openCapture(button.dataset.openProject, { parent: 'projects' });
  });
  main.querySelectorAll('[data-project-menu]').forEach(button => { button.onclick = () => projectMenu(button.dataset.projectMenu); });
  main.querySelectorAll('[data-legacy-menu]').forEach(button => { button.onclick = () => legacyMenu(button.dataset.legacyMenu); });
  const select = main.querySelector('[data-legacy-select]');
  if (select) select.onclick = () => { projectsView.selecting = true; projectsView.chosen.clear(); render(); };
  main.querySelectorAll('[data-legacy-toggle]').forEach(button => {
    button.onclick = () => {
      const roomName = button.dataset.legacyToggle;
      if (projectsView.chosen.has(roomName)) projectsView.chosen.delete(roomName); else projectsView.chosen.add(roomName);
      const chosen = projectsView.chosen.has(roomName);
      button.setAttribute('aria-pressed', String(chosen));
      button.querySelector('span').textContent = chosen ? '☑' : '☐';
      main.querySelector('[data-move-count]').textContent = `${projectsView.chosen.size} ausgewählt`;
      main.querySelector('[data-move-selected]').disabled = !projectsView.chosen.size;
    };
  });
  const move = main.querySelector('[data-move-selected]');
  if (move) move.onclick = () => assignDialog({ preselected: [...projectsView.chosen].flatMap(legacyPhotoIds) });
  const cancel = main.querySelector('[data-move-cancel]');
  if (cancel) cancel.onclick = () => { projectsView.selecting = false; projectsView.chosen.clear(); render(); };
}

// Projekt anlegen bzw. bearbeiten wie Android: «Firma und Strasse», höchstens 100 Zeichen, ohne Platzhalter.
function openName(mode) {
  // Projekte: Kunde, Strasse und Nummer, PLZ, Ort (ältere Projekte ohne diese Angaben behalten den einfachen Namen).
  if (mode === 'rename-project' ? userProjects().find(p => p.id === projectBeingEdited)?.customer : mode === 'project') { openProjectDialog(mode === 'project' ? 'create' : 'edit', mode === 'project' ? null : projectBeingEdited); return; }
  if (!db || busy || !leaveEditor()) return;
  nameMode = mode;
  const renamingProject = mode === 'rename-project';
  $('#name-title').textContent = renamingProject ? 'Projekt bearbeiten' : 'Neues Projekt';
  $('#name-label').textContent = 'Firma und Strasse';
  $('#name-form button[type="submit"]').textContent = renamingProject ? 'Speichern' : 'Anlegen';
  $('#entry-name').placeholder = '';
  $('#entry-name').maxLength = 100;
  $('#entry-name').value = renamingProject ? userProjects().find(p => p.id === projectBeingEdited).name : '';
  $('#name-error').textContent = '';
  $('#name-dialog').showModal();
  $('#entry-name').focus();
}

$('#name-form').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const next = structuredClone(workspace), entryName = name($('#entry-name').value);
    // Vergleichsregel wie ProjectStore.kt: gleicher Name ohne Gross-/Kleinschreibung ist doppelt.
    if (entryName.length > 100) throw new Error('Bitte einen Namen mit 1 bis 100 Zeichen eingeben.');
    const key = entryName.toLocaleLowerCase('de-CH'), own = nameMode === 'rename-project' ? projectBeingEdited : null;
    if (userProjects().some(p => p.id !== own && p.name.toLocaleLowerCase('de-CH') === key)) throw new Error('Dieses Projekt gibt es bereits.');
    let created = null;
    if (nameMode === 'rename-project') next.projects.find(p => p.id === projectBeingEdited).name = entryName;
    else { created = uid(); next.projects.push({ id: created, name: entryName, rooms: [] }); }
    workspace = await writeWorkspace(db, next);
    const parent = page === 'projects' ? 'projects' : 'dashboard';
    editing = false; dirty = false;
    $('#name-dialog').close();
    // Wie Android: nach «Anlegen» sofort die Aufnahmeseite des neuen Projekts.
    if (created) { resetCapture(created, { parent }); viewer = null; sheet = null; page = 'captures'; }
    render();
  }, '#name-error');
};
document.querySelectorAll('.close-dialog').forEach(button => button.onclick = () => {
  if (!busy) button.closest('dialog').close();
});
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); }));

function openProject(id) {
  openCapture(id, { parent: 'projects' });
}

// ---------- Aufnahmeseite wie Android v2.6.9 (MainActivity.kt, CaptureMeasurements.kt) ----------

// Aufnahmeseite öffnen: Felder mit dem Formularstand der letzten Aufnahme in diesem Projekt
// (bzw. ohne Projekt) vorbelegen – Wunsch des Nutzers statt Android-Leerformular.
function resetCapture(id, { legacyName = null, parent = 'dashboard' } = {}) {
  const draft = captureDraft(id);
  if (id) restoreAfterUpdate(id);
  // Ein über eine Raum-Marke gewählter Name gilt in dieser Sitzung weiter (gespeichert wird der Stand erst mit der Aufnahme).
  const chosen = id ? chosenRooms.get(id) : null;
  capture = { projectId: id, legacyName, parent, roomName: legacyName ?? chosen ?? draft.roomName, fields: (id && takePendingFields(id)) || draft.fields, more: false,
    status: legacyName == null && chosen ? `Raum «${chosen}» gewählt.` : CAPTURE_READY };
  captureCardStatus.clear(); captureEditing.clear();
  if (id) { projectId = id; roomId = undefined; }
  keepProject(id); // offenes Plan-Dokument eines anderen Projekts freigeben
}

function openCapture(id, options = {}) {
  if (busy || !leaveEditor()) return;
  resetCapture(id, { parent: page === 'projects' ? 'projects' : 'dashboard', ...options });
  dirty = false; editing = false; selection.clear(); viewer = null; sheet = null;
  page = 'captures';
  render();
  window.scrollTo(0, 0);
}

const captureProject = () => userProjects().find(p => p.id === capture.projectId);
const draftKey = id => id ?? NEUTRAL_DRAFT;

// Gespeicherter Formularstand; ältere Daten ohne Stand: Werte und Raumname des jüngsten Fotos mit Messdaten.
function captureDraft(id) {
  const saved = workspace.captureDrafts?.[draftKey(id)];
  if (saved) return { roomName: saved.roomName, fields: [...saved.fields] };
  const newest = photoEntries({ projectId: id ?? detachedId }).find(entry => workspace.photoMeasurements[entry.id]);
  if (!newest) return { roomName: '', fields: blankCaptureFields() };
  const m = workspace.photoMeasurements[newest.id];
  return { roomName: newest.room.name, fields: CAPTURE_KEYS.map(key => CAPTURE_TEXT.has(key) ? String(m[key] ?? '') : asCentimetres(m[key])) };
}

// Wie parseOptionalMeasurementMm in Android: cm mit höchstens einer Nachkommastelle, intern mm.
function captureMm(text, label, zeroAllowed = false) {
  const normalized = String(text).trim().replace(/,/g, '.');
  if (!normalized) return null;
  const value = /^[0-9]+(\.[0-9])?$/.test(normalized) ? Math.round(Number(normalized) * 10) : null;
  if (value === null || !Number.isSafeInteger(value) || value > 2147483647 || !(value > 0 || (zeroAllowed && value === 0))) {
    throw new Error(`Ungültige Eingabe bei ${label}. Bitte höchstens eine Nachkommastelle eingeben.`);
  }
  return value;
}

function setCaptureStatus(text) {
  capture.status = text;
  if ($('#capture-status')) $('#capture-status').textContent = text;
}

function prepareCaptureData() {
  const project = captureProject(), roomName = capture.roomName.trim(), fields = capture.fields;
  if (project && !roomName) { setCaptureStatus('Bitte den Raumnamen eingeben.'); return null; }
  try {
    const mm = (index, zero = false) => captureMm(fields[index], CAPTURE_LABELS[index], zero);
    const values = { widthMm: mm(0), depthMm: mm(1), heightMm: mm(2), underlayMm: mm(3, true),
      coldWater: fields[4].trim(), warmWater: fields[5].trim(), referenceLengthMm: mm(6), referenceDescription: fields[7].trim() };
    const camera = { f1Mm: captureMm(fields[8], 'F1'), f4Mm: captureMm(fields[9], 'F4', true), f5Mm: captureMm(fields[10], 'F5', true) };
    return { projectId: project?.id ?? null, roomName, values, camera, hasValues: fields.some(value => value.trim()) };
  } catch (error) {
    setCaptureStatus(error.message || 'Raum oder Messwerte konnten nicht gespeichert werden.');
    return null;
  }
}

// Raum in der Arbeitskopie suchen oder anlegen: im Projekt nach Name, ohne Projekt unter «Bisherige Räume».
function captureRoom(next, prepared) {
  if (prepared.projectId) {
    const project = next.projects.find(p => p.id === prepared.projectId);
    if (!project) throw new Error('Das Projekt wurde nicht gefunden.');
    let room = project.rooms.find(r => sameName(r.name, prepared.roomName));
    if (!room) { room = newRoom(prepared.roomName); project.rooms.push(room); }
    return room;
  }
  const roomName = prepared.roomName || 'Ohne Raumname', legacy = systemProject(next, detachedId);
  let room = legacy.rooms.find(r => r.name === roomName);
  if (!room) { room = newRoom(roomName); legacy.rooms.push(room); }
  return room;
}


const storageError = error => error?.name === 'QuotaExceededError'
  ? 'Nicht genügend Gerätespeicher. Bitte eine Sicherung erstellen und Speicher freigeben.'
  : error?.message || 'Raum oder Messwerte konnten nicht gespeichert werden.';

function captureError(error, phase) {
  const message = String(error?.message || '');
  if (phase === 'download') return 'Foto aufgenommen, Download fehlgeschlagen';
  if (message.includes('keine gültige Foto-Adresse')) return 'Foto aufgenommen, aber Bild-URL fehlt';
  if (message.includes('keine Auftragsnummer')) return 'Kein Aufnahme-Auftrag von THETA erhalten';
  if (message.includes('verarbeitet die Aufnahme noch')) return 'Aufnahme dauert zu lange';
  if (message.startsWith('THETA meldet: ')) return 'Aufnahmefehler: ' + message.slice('THETA meldet: '.length);
  const http = /HTTP (\d+)/.exec(message);
  if (http) return `Aufnahmefehler HTTP ${http[1]}`;
  if (message.includes('nicht bestätigt')) return 'Aufnahmefehler';
  return 'THETA nicht erreichbar\n' + message;
}

function captureBusy(text) {
  setCaptureStatus(text);
  const shoot = $('[data-capture-shoot]');
  if (shoot) shoot.textContent = 'Bitte warten...';
}

function checkCaptureCamera() {
  if (busy) return;
  captureBusy('Prüfe THETA …');
  run(async () => {
    try {
      theta = { state: 'connected', camera: await cameraStatus(), last: theta.last };
      capture.status = 'THETA verbunden ✓';
    } catch (error) {
      theta = { state: 'failed', message: error.message, last: theta.last };
      const http = /HTTP (\d+)/.exec(String(error?.message || ''));
      capture.status = http ? `THETA antwortet mit Fehler ${http[1]}` : 'THETA nicht erreichbar\n' + error.message;
    }
  }).then(render);
}


function shootCapture() {
  if (busy) return;
  const prepared = prepareCaptureData();
  if (!prepared) return;
  captureBusy('Foto wird aufgenommen …');
  run(async () => {
    let phase = 'camera', file;
    try { file = await takePicture(text => { if (String(text).startsWith('Original wird')) phase = 'download'; }); }
    catch (error) { capture.status = captureError(error, phase); return; }
    try {
      // Raum, Raumwerte und Foto in einem Schreibvorgang: bei Fehlern entsteht kein leerer Raum.
      const next = structuredClone(workspace), room = captureRoom(next, prepared);
      // Formularstand dieser Aufnahme als Vorbelegung fürs nächste Öffnen (je Projekt bzw. ohne Projekt).
      next.captureDrafts[draftKey(prepared.projectId)] = { roomName: capture.roomName, fields: [...capture.fields] };
      if (prepared.projectId) chosenRooms.delete(prepared.projectId);
      const now = Date.now(), capturedAt = new Date(now).toISOString();
      // Dateiname wie Android: theta_<Zeitstempel in ms>.jpg
      const photo = { id: uid(), name: `theta_${now}.jpg`, type: file.type || 'image/jpeg', size: file.size, data: file,
        thumbnail: await thumbnail(file), cameraPosition: { ...prepared.camera }, capturedAt };
      room.photoIds.push(photo.id);
      if (!room.primaryPhotoId) room.primaryPhotoId = photo.id;
      room.updatedAt = capturedAt;
      next.photoIndex[photo.id] = { name: photo.name, capturedAt };
      if (prepared.hasValues) {
        next.photoMeasurements[photo.id] = cleanMeasurement({ ...prepared.values, ...prepared.camera, roomName: room.name, updatedAt: capturedAt },
          new Set(Object.keys(next.photoIndex)), photo.id);
      }
      workspace = await writeWorkspace(db, next, [photo]);
      sessionPhotoIds.unshift(photo.id);
      if (prepared.projectId) { projectId = prepared.projectId; roomId = room.id; }
      // Status «verbunden» nur mit Kameradaten, sonst fehlt der Seite 'theta' das Modell.
      theta = { ...theta, ...(theta.camera ? { state: 'connected', message: '' } : {}), last: { name: file.name, size: file.size, room: room.name } };
      capture.status = 'Foto aufgenommen und gespeichert ✓';
      // Android: Original (und ggf. kameraposition.json) sofort exportieren.
      captureFellBack = false;
      if (directExport && !(await autoExportCapture(photo.id, file))) capture.status += ' Export fehlgeschlagen.';
      if (captureFellBack) capture.status += '\nKundenordner nicht erreichbar – auf dem iPad gespeichert.';
      diagnose(`Foto aufgenommen: ${photo.name} · ${room.name}`);
    } catch (error) {
      capture.status = 'Foto aufgenommen, Download fehlgeschlagen\n' + storageError(error);
      diagnose('Aufnahme-Fehler: ' + capture.status);
    } finally {
      releasePhoto(file.thetaToken);
    }
  }).then(render);
}

// ---------- Direkter Export in den Dokumente-Ordner (nur in der iPad-Hülle) ----------

function toBase64(bytes) {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

// Weiterleitung in den Kundenordner: je Lauf ein Router; neu gebaut, wenn sich der Arbeitsbereich geändert hat
// oder nach einer Minute (die Ziele selbst speichert server-export.js kurz zwischen).
let routerCache = null;
async function currentRouter(fresh = false) {
  if (fresh) invalidateTargets();
  if (!fresh && routerCache && routerCache.workspace === workspace && Date.now() - routerCache.at < 60000) return routerCache.router;
  const router = await makeRouter(userProjects(), projectFolderNames(workspace));
  routerCache = { workspace, at: Date.now(), router };
  return router;
}
function forgetRouter() { routerCache = null; invalidateTargets(); }

// Grosse Dateien in Stücken von höchstens 512 KB übertragen (erstes Stück ersetzt, weitere hängen an).
// Ziel: Kundenordner des Projekts oder Standardort; Rückgabe = tatsächliches Ziel.
async function writeBlob(path, blob, options) {
  const router = options?.router ?? await currentRouter();
  return deliver(router, path, async io => {
    const chunk = 512 * 1024;
    if (!blob.size) { await io.write('', false); return; }
    for (let offset = 0; offset < blob.size; offset += chunk) {
      const bytes = new Uint8Array(await blob.slice(offset, offset + chunk).arrayBuffer());
      await io.write(toBase64(bytes), offset > 0);
    }
  }, options);
}

const writeJson = async (path, value, options) => deliver(options?.router ?? await currentRouter(), path, io => io.write(toBase64(jsonBytes(value)), false), options);

// current (Gesamt-Export): veraltete Verlaufseinträge entfernen, deren Zielpfad es nicht mehr gibt.
async function rememberExports(keys, current = null) {
  const kept = current ? workspace.exportHistory.filter(key => current.has(key)) : workspace.exportHistory;
  if (!keys.length && kept.length === workspace.exportHistory.length) return;
  const next = structuredClone(workspace);
  next.exportHistory = [...new Set([...kept, ...keys])];
  workspace = await writeWorkspace(db, next);
}

// Ist der Kundenordner bei der Aufnahme nicht erreichbar, landet das Original am Standardort (später nachgetragen).
let captureFellBack = false;

// Android nach der Aufnahme: exportVisibleOriginal + ggf. exportCameraPosition.
async function autoExportCapture(photoId, file) {
  const place = exportPlace(workspace, photoId);
  if (!place) return false;
  let ok = true;
  try {
    const router = await currentRouter(), intended = router.resolve(place.original);
    let target;
    if (file.thetaToken) target = await deliver(router, place.original, io => io.photo(file.thetaToken));
    else target = await writeBlob(place.original, file);
    captureFellBack = intended.kind !== 'standard' && target.kind === 'standard';
    await rememberExports([targetKey(exportKey(photoId, place.original), target)]);
  } catch (error) { console.error(error); ok = false; }
  if (hasCameraValues(place.measurement)) {
    try { await writeJson(place.camera, cameraJson(place.photoName, place.roomName, place.measurement)); }
    catch (error) { console.error(error); ok = false; }
  }
  // Abweichung von Android auf Wunsch des Nutzers: messdaten.json gleich mit der Aufnahme schreiben.
  if (!(await writeMeasurementFile(place))) ok = false;
  return ok;
}

// messdaten.json des Fotos in seinen Raumordner (gleiche Bedingung und gleicher Inhalt wie beim Gesamt-Export).
async function writeMeasurementFile(place) {
  const m = place.measurement;
  if (!hasMeasurementValues(m)) return true;
  try { await writeJson(place.data, measurementJson(place.photoName, secondaryName(workspace, m), place.roomName, m)); return true; }
  catch (error) { console.error(error); return false; }
}

// Fotos der Seite: mit Projekt alle Fotos des Projekts, bei einem bisherigen Raum dessen Fotos,
// sonst nur die Aufnahmen dieser Sitzung. Fotos im Papierkorb erscheinen nicht.
function captureEntries() {
  const rooms = new Map(), trashed = trashedSet();
  for (const project of workspace.projects) for (const room of project.rooms) for (const id of room.photoIds) if (!trashed.has(id)) rooms.set(id, { room, project });
  const project = captureProject();
  let ids;
  if (project || capture.legacyName != null) {
    const own = project ? project.rooms.flatMap(room => room.photoIds) : legacyPhotoIds(capture.legacyName);
    const inScope = new Set(own.filter(id => rooms.has(id)));
    const recent = sessionPhotoIds.filter(id => inScope.has(id)), seen = new Set(recent);
    const older = photoEntries({}).filter(entry => inScope.has(entry.id) && !seen.has(entry.id)).map(entry => entry.id);
    ids = [...recent, ...older];
  } else ids = sessionPhotoIds.filter(id => rooms.has(id));
  return ids.map(id => ({ id, roomId: rooms.get(id).room.id, roomName: rooms.get(id).room.name,
    editing: captureEditing.has(id) ? captureEditing.get(id) : null, status: captureCardStatus.get(id) || '' }));
}

const androidDate = value => {
  const d = new Date(value), two = n => String(n).padStart(2, '0');
  return Number.isFinite(d.getTime()) ? `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} · ${two(d.getHours())}:${two(d.getMinutes())}` : '';
};

// Raumname auf der Fotokarte (Android PhotoCard → saveRoomName).
function renameCaptureRoom(photoId, value) {
  if (busy) return;
  run(async () => {
    let saved = false;
    try { saved = await savePhotoRoomName(photoId, value); } catch (error) { console.error(error); }
    captureCardStatus.set(photoId, saved ? 'Gespeichert ✓' : 'Speichern fehlgeschlagen');
    if (saved) captureEditing.delete(photoId); else captureEditing.set(photoId, String(value));
  }).then(render);
}

function bindCapture(entries, token) {
  const main = $('#main');
  const fieldInputs = [...main.querySelectorAll('[data-capture-field]')];
  // Eingaben nur im Zustand ablegen, nie neu zeichnen. Der Raumname ist nur das Ziel der nächsten Aufnahme
  // und ändert keine anderen Felder (Wunsch des Nutzers, abweichend von Android).
  const roomInput = main.querySelector('#capture-room');
  roomInput.addEventListener('input', () => { capture.roomName = roomInput.value; if (capture.projectId) chosenRooms.delete(capture.projectId); });
  for (const input of fieldInputs) input.addEventListener('input', () => {
    capture.fields[Number(input.dataset.captureField)] = input.value;
  });
  const more = main.querySelector('[data-capture-more]');
  more.onclick = () => {
    capture.more = !capture.more;
    main.querySelector('#capture-more').hidden = !capture.more;
    more.textContent = capture.more ? 'Weitere Messwerte ausblenden' : 'Weitere Messwerte';
    more.setAttribute('aria-expanded', String(capture.more));
  };
  main.querySelector('[data-capture-back]').onclick = () => navigate(capture.parent === 'projects' ? 'projects' : 'dashboard');
  // Android: aus einem Projekt nur dessen Fotos, sonst alle; Zurück führt zur Aufnahmeseite bzw. dorthin, woher sie kam.
  main.querySelector('[data-capture-gallery]').onclick = () => {
    const project = captureProject();
    openGallery(project ? 'captures' : capture.parent, project?.id ?? null);
  };
  // Android: exportParent = ohne Projekt die Herkunft der Aufnahmeseite, mit Projekt die Aufnahmeseite.
  const plansButton = main.querySelector('[data-capture-plans]');
  if (plansButton) plansButton.onclick = () => { if (!busy && captureProject()) openPlanQuick(captureProject().id); };
  main.querySelector('[data-capture-export]').onclick = () => {
    if (busy) return;
    exportParent = captureProject() ? 'captures' : capture.parent;
    exportStatus = '';
    viewer = null; sheet = null; page = 'export'; render(); window.scrollTo(0, 0);
  };
  main.querySelector('[data-capture-check]').onclick = checkCaptureCamera;
  main.querySelector('[data-capture-shoot]').onclick = shootCapture;
  for (const entry of entries) {
    const card = main.querySelector(`[data-capture-photo="${entry.id}"]`);
    const show = editingNow => {
      card.querySelector('[data-capture-name-row]').hidden = editingNow;
      card.querySelector('[data-capture-hint]').hidden = editingNow;
      card.querySelector('[data-capture-editor]').hidden = !editingNow;
      captureCardStatus.delete(entry.id);
      card.querySelector('[data-capture-card-status]').hidden = true;
    };
    const startEdit = () => {
      if (busy) return;
      card.querySelector('[data-capture-edit]').value = entry.roomName;
      show(true);
    };
    card.querySelector('[data-capture-rename]').onclick = startEdit;
    holdToOpen(card.querySelector('[data-capture-name]'), startEdit);
    card.querySelector('[data-capture-edit-cancel]').onclick = () => { captureEditing.delete(entry.id); show(false); };
    card.querySelector('[data-capture-edit-save]').onclick = () => renameCaptureRoom(entry.id, card.querySelector('[data-capture-edit]').value);
    card.querySelector('[data-capture-open]').onclick = () => openViewer(entry.id);
    card.querySelector('[data-capture-date]').textContent = photoDate(entry.id);
  }
  fillCaptureCards(entries, token);
}

async function fillCaptureCards(entries, token) {
  for (const entry of entries) {
    const img = document.querySelector(`[data-capture-photo="${entry.id}"] img`);
    if (!img) continue;
    try {
      const url = await thumbURL(entry.id);
      if (token !== loadingPhotos) return;
      img.src = url;
    } catch (error) {
      if (token !== loadingPhotos) return;
      img.replaceWith(Object.assign(document.createElement('div'), { className: 'photo-preview photo-placeholder', textContent: 'Original ohne Vorschau' }));
    }
  }
}

// Android «Projekt löschen?»: Fotos und Messdaten bleiben unter «Bisherige Räume».
function deleteProject(id) {
  if (busy || !leaveEditor()) return;
  const project = userProjects().find(p => p.id === id);
  if (!project) return;
  // iPad-Zusatz: Die PDF-Pläne des Projekts werden mitgelöscht (im Dialog erwähnt).
  const planIds = (workspace.plans ?? []).filter(plan => plan.projectId === id).map(plan => plan.id);
  const planNote = planIds.length ? ` ${planIds.length === 1 ? 'Der PDF-Plan dieses Projekts wird' : `Die ${planIds.length} PDF-Pläne dieses Projekts werden`} mit allen Notizen gelöscht.` : '';
  const dialog = appDialog('Projekt löschen?', `<p>«${escape(project.name)}» wird entfernt. Die Fotos und Messdaten bleiben unter «Bisherige Räume» erhalten.${planNote}</p>`, [closeButton('Abbrechen'), {
    label: 'Projekt löschen',
    action: () => run(async () => {
      try {
        const next = structuredClone(workspace);
        const removed = next.projects.find(p => p.id === id);
        const withPhotos = removed.rooms.filter(room => room.photoIds.length);
        if (withPhotos.length) systemProject(next, detachedId).rooms.push(...withPhotos);
        next.projects = next.projects.filter(p => p.id !== id);
        next.plans = next.plans.filter(plan => plan.projectId !== id);
        workspace = await writeWorkspace(db, next, [], false, [], { removePlans: planIds });
        if (projectId === id) { projectId = userProjects()[0]?.id; roomId = currentProject()?.rooms[0]?.id; }
        if (capture.projectId === id) resetCapture(null);
        dialog.close();
      } catch (error) { console.error(error); dialog.error('Aktion konnte nicht abgeschlossen werden.'); }
    }).then(render)
  }]);
}

async function thumbnail(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 500 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .8));
  } catch { return null; }
  finally { bitmap?.close(); }
}

// iPad-Zusatz: Fotos aus «Dateien»/«Fotos» importieren. Ziel ist der Raum «Ohne Raumname» des Projekts,
// aus dem die Galerie geöffnet wurde, sonst «Bisherige Räume» › «Ohne Raumname».
let importProjectId = null;
function importPhotos(scopeProjectId) {
  if (busy) return;
  importProjectId = scopeProjectId;
  $('#photo-input').click();
}

$('#photo-input').onchange = event => {
  const files = [...event.target.files];
  if (!files.length) return;
  run(async () => {
    await storePhotos(files, importProjectId);
    photoStatus = files.length === 1 ? '1 Foto importiert.' : `${files.length} Fotos importiert.`;
    render();
  }).finally(() => { event.target.value = ''; });
};

function unassignedRoom(next, scopeProjectId) {
  const project = next.projects.find(p => p.id === scopeProjectId && isUserProject(p)) ?? systemProject(next, detachedId);
  let room = project.rooms.find(r => r.name === 'Ohne Raumname');
  if (!room) {
    room = newRoom('Ohne Raumname');
    project.rooms.push(room);
  }
  return room;
}

async function storePhotos(files, scopeProjectId) {
  const photos = [], next = structuredClone(workspace);
  const target = unassignedRoom(next, scopeProjectId);
  for (const file of files) {
    if (!file.size || (!file.type.startsWith('image/') && !/\.(jpe?g|png|heic|heif|webp|tiff?|avif)$/i.test(file.name))) {
      throw new Error(`«${file.name}» ist keine unterstützte Bilddatei.`);
    }
    notify(`Bild wird gespeichert: ${file.name}`);
    const photo = { id: uid(), name: file.name, type: file.type || 'application/octet-stream',
      size: file.size, data: file, thumbnail: await thumbnail(file),
      cameraPosition: { f1Mm: null, f4Mm: null, f5Mm: null }, capturedAt: new Date().toISOString() };
    target.photoIds.push(photo.id);
    next.photoIndex[photo.id] = { name: photo.name, capturedAt: photo.capturedAt };
    photos.push(photo);
  }
  target.updatedAt = new Date().toISOString();
  if (!target.primaryPhotoId) target.primaryPhotoId = target.photoIds[0];
  workspace = await writeWorkspace(db, next, photos);
  return target.id;
}

// Android THETA-Status: «THETA prüfen» mit Statuszeile im Android-Wortlaut.
function thetaCheck() {
  if (busy) return;
  thetaStatus = 'Prüfe THETA …';
  const line = $('#main [data-theta-status]');
  if (line) { line.textContent = thetaStatus; line.hidden = false; }
  run(async () => {
    try {
      theta = { state: 'connected', camera: await cameraStatus(), last: theta.last };
      thetaStatus = 'THETA verbunden ✓';
    } catch (error) {
      theta = { state: 'failed', message: error.message, last: theta.last };
      const http = /HTTP (\d+)/.exec(String(error?.message || ''));
      thetaStatus = http ? `THETA antwortet mit Fehler ${http[1]}` : 'THETA nicht erreichbar\n' + error.message;
    }
    diagnose('THETA prüfen: ' + thetaStatus);
  }).then(render);
}

function download(blob, filename, target) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.textContent = 'ZIP in Dateien speichern';
  link.className = 'secondary-button';
  if (target) { target.replaceChildren(link); backupURL = url; }
  else { document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
  return link;
}

// Android «Neue Bilder + aktuelle Messdaten exportieren» (exportAllExistingData): direkt in den Dokumente-Ordner
// bzw. in den Kundenordner des Projekts. Der Verlauf ist an das Ziel gebunden: Fehlendes wird am neuen Ziel nachgetragen.
function exportDirect() {
  if (busy) return;
  exportStatus = 'Neue Bilder werden exportiert, Messdaten aktualisiert …';
  const line = $('#main [data-export-status]');
  if (line) { line.textContent = exportStatus; line.hidden = false; }
  run(async () => {
    await autoAssign({ owned: true }).catch(error => console.error(error));
    const result = await exportRun();
    exportStatus = `Export abgeschlossen: ${result.exported} Bilder neu · ${result.skipped} bereits exportiert · ${result.failed} Fehler · Ziel: ${result.targets}`
      + (result.fellBack ? '\nKundenordner nicht erreichbar – auf dem iPad gespeichert.' : '');
    diagnose(exportStatus);
  }).then(render);
}

// Ein Exportlauf. serverOnly (Nachtragen im Hintergrund): nur Kundenordner-Ziele, ohne Ausweichen, stoppt bei shouldStop().
async function exportRun({ serverOnly = false, shouldStop = () => false } = {}) {
  let exported = 0, skipped = 0, failed = 0, written = 0, stopped = false, fellBack = false;
  const pending = [], known = new Set(workspace.exportHistory), current = new Set();
  const router = await currentRouter(true), options = { router, ...(serverOnly ? { fallback: false } : {}) }, involved = new Set();
  const plan = planExport(workspace, photoEntries({}).concat(photoEntries({ trash: true })).map(entry => entry.id));
  const delivered = new Map(); // Ziel (Kunde › Objekt) → Anzahl übertragener Dateien
  const touched = new Set(); // Projekte mit neuen Dateien (deren Messdaten werden beim Nachtragen mitgeschrieben)
  const send = async (path, key, write) => {
    const intended = router.resolve(path), wanted = targetKey(key, intended);
    current.add(key); current.add(wanted); involved.add(intended.label);
    if (known.has(wanted)) return 'skipped';
    if (serverOnly && intended.kind === 'standard') return 'standard';
    if (stopped || shouldStop()) { stopped = true; return 'stopped'; }
    try {
      const used = await write();
      if (intended.kind !== 'standard' && used.kind === 'standard') fellBack = true;
      pending.push(targetKey(key, used));
      touched.add(router.projectOf(path)?.id);
      if (used.kind !== 'standard') delivered.set(used.short ?? used.label, (delivered.get(used.short ?? used.label) ?? 0) + 1);
      written++;
      return 'written';
    } catch (error) { console.error(error); failed++; if (serverOnly) stopped = true; return 'failed'; }
  };
  for (const { photoId, path } of plan.originals) {
    const outcome = await send(path, exportKey(photoId, path), async () => writeBlob(path, (await getPhoto(db, photoId)).data, options));
    if (outcome === 'written') exported++;
    else if (outcome === 'skipped') skipped++;
  }
  // PDF-Pläne (iPad-Zusatz): Original und – mit Notizen – das notierte PDF, nur wenn neu oder geändert.
  const jobs = await planJobs();
  for (const job of jobs) await send(job.path, job.key, async () => writeBlob(job.path, new Blob([await job.bytes()], { type: 'application/pdf' }), options));
  // Messdaten und Kamerapositionen: im vollen Lauf immer, beim Nachtragen nur für Projekte mit nachgetragenen Dateien.
  for (const [path, value] of plan.files) {
    if (stopped) break;
    const project = router.projectOf(path);
    if (serverOnly && (!project || !touched.has(project.id) || router.resolve(path).kind === 'standard')) continue;
    try { await writeJson(path, value, options); } catch (error) { console.error(error); failed++; if (serverOnly) stopped = true; }
  }
  if (serverOnly) { if (pending.length) await rememberExportsWhenIdle(pending); }
  else {
    for (const job of jobs) current.add(job.key);
    try { await rememberExports(pending, current); } catch (error) { console.error(error); failed++; }
  }
  return { exported, skipped, failed, written, stopped, fellBack, delivered, targets: [...involved].join('; ') || STANDARD.label };
}

// Was am jeweiligen Ziel noch fehlt (Originale und PDF-Pläne), je Projekt.
async function outstanding() {
  const router = await currentRouter(), known = new Set(workspace.exportHistory), counts = new Map();
  const plan = planExport(workspace, photoEntries({}).concat(photoEntries({ trash: true })).map(entry => entry.id));
  const count = (path, key) => {
    if (known.has(targetKey(key, router.resolve(path)))) return;
    const id = router.projectOf(path)?.id ?? null;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const { photoId, path } of plan.originals) count(path, exportKey(photoId, path));
  for (const job of await planJobs()) count(job.path, job.key);
  return { router, counts, total: [...counts.values()].reduce((sum, n) => sum + n, 0) };
}

// Nachtragen in den Kundenordner: beim Start und beim Sichtbarwerden, höchstens alle drei Minuten, im Hintergrund.
let catchUpAt = 0, catchingUp = false;
async function catchUp(force = false) {
  if (!directExport || !db || catchingUp || busy || !(await folderSupport())) return;
  if (!force && Date.now() - catchUpAt < 3 * 60000) return;
  catchUpAt = Date.now();
  catchingUp = true;
  try {
    await autoAssign();
    const router = await currentRouter(true);
    if (![...router.byFolder.values()].some(entry => entry.target.kind !== 'standard')) return;
    const result = await exportRun({ serverOnly: true, shouldStop: () => busy || document.visibilityState === 'hidden' });
    const total = [...result.delivered.values()].reduce((sum, n) => sum + n, 0);
    if (total) notify(`${total === 1 ? '1 Datei' : `${total} Dateien`} nach ${[...result.delivered.keys()].map(label => `«${label}»`).join(', ')} übertragen.`);
    if (result.stopped) catchUpAt = 0; // abgebrochen: beim nächsten Anlass weiter
  } catch (error) { console.error(error); }
  finally { catchingUp = false; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') catchUp(); });
// Exportverlauf je Foto und Zielpfad (Android PhotoExportHistory: neuer Pfad = neuer Export).
const exportKey = (photoId, path) => JSON.stringify(['android-export', photoId, path]);
// Nur Einträge für die aktuellen Zielpfade behalten: alte Ordnerstrukturen oder umbenannte Räume blähen den Verlauf nicht auf.
const currentExportKeys = plan => new Set(plan.originals.map(({ photoId, path }) => exportKey(photoId, path)));
const jsonBytes = value => new TextEncoder().encode(JSON.stringify(value, null, 2));

// Ohne native Brücke: dieselben Ordner und Dateien wie Android, gesammelt in einer ZIP-Datei.
async function exportIncremental() {
  if (dirty) { notify('Bitte zuerst die Änderungen speichern.',true); return; }
  if (directExport) { exportDirect(); return; }
  run(async()=>{
    const entries=[], pending=[], known=new Set(workspace.exportHistory);
    let skipped=0;
    const plan=planExport(workspace, photoEntries({}).concat(photoEntries({ trash: true })).map(entry => entry.id));
    for(const {photoId, path} of plan.originals){
      const key=exportKey(photoId, path);
      if(known.has(key)){skipped++;continue;}
      const photo=await getPhoto(db,photoId);
      entries.push([path,new Uint8Array(await photo.data.arrayBuffer())]);pending.push(key);
    }
    for(const [path, value] of plan.files) entries.push([path, jsonBytes(value)]);
    const jobs=await planJobs(), current=currentExportKeys(plan), planMessages=[];
    for(const job of jobs){
      current.add(job.key);
      if(known.has(job.key))continue;
      try{entries.push([job.path,new Uint8Array(await job.bytes())]);pending.push(job.key);}
      catch(error){console.error(error);planMessages.push(error.message);}
    }
    if(!entries.length){notify('Noch keine Daten zum Exportieren vorhanden.');return;}
    const file=makeZip(entries);
    if(backupURL)URL.revokeObjectURL(backupURL);
    download(file,`Ausmass-Export-${new Date().toISOString().slice(0,10)}.zip`,$('#export-result'));
    $('#export-summary').textContent=`${pending.filter(key=>key.startsWith('["android-export"')).length} Bilder neu · ${skipped} bereits exportiert · aktuelle Messdaten enthalten.${planMessages.length?' '+planMessages[0]:''}`;
    if(pending.length){
      const mark=document.createElement('button');mark.className='primary-button';mark.textContent='ZIP gespeichert – Export merken';
      mark.onclick=()=>run(async()=>{
        const next=structuredClone(workspace);next.exportHistory=[...new Set([...next.exportHistory.filter(key=>current.has(key)),...pending])];
        workspace=await writeWorkspace(db,next);mark.remove();
        $('#export-summary').textContent=`Export bestätigt. ${pending.length} Bilder werden beim nächsten Export übersprungen.`;
      });
      $('#export-result').append(mark);
    }
  });
}

async function openBackup() {
  if (!db || busy) return;
  $('#backup-error').textContent = '';
  const rooms = workspace.projects.flatMap(p => p.rooms);
  $('#backup-summary').textContent = `${workspace.projects.length} Projekte · ${rooms.length} Räume · ${rooms.reduce((n, r) => n + r.photoIds.length, 0)} Bilder`;
  if (backupURL) URL.revokeObjectURL(backupURL);
  backupURL = null;
  $('#backup-download').replaceChildren();
  $('#backup-dialog').showModal();
  await storageInfo();
}

$('#export-backup').onclick = () => {
  if (dirty) { $('#backup-error').textContent = 'Bitte zuerst die Änderungen im Raum speichern.'; return; }
  run(async () => {
    $('#backup-error').textContent = '';
    const photos = [], entries = [], next = structuredClone(workspace);
    next.lastBackupAt = new Date().toISOString();
    for (const room of next.projects.flatMap(p => p.rooms)) {
      for (const id of room.photoIds) {
        const photo = await getPhoto(db, id);
        photos.push({ id, name: photo.name, type: photo.type, size: photo.size, cameraPosition: photo.cameraPosition, renamed: photo.renamed,
          capturedAt: photo.capturedAt ?? next.photoIndex[id]?.capturedAt ?? null });
        entries.push([`photos/${id}`, new Uint8Array(await photo.data.arrayBuffer())]);
      }
    }
    // PDF-Pläne und Notizen mitsichern.
    for (const plan of next.plans ?? []) {
      entries.push([`plans/${plan.id}`, await getPlanData(db, plan.id)]);
      const notes = await getNotes(db, plan.id);
      if (notes) entries.push([`notes/${plan.id}`, new TextEncoder().encode(JSON.stringify(notes))]);
    }
    entries.unshift(['workspace.json', new TextEncoder().encode(JSON.stringify({ application: 'Ausmass Web', version: 1, workspace: next, photos }))]);
    const file = new File([makeZip(entries)], `Ausmass-Sicherung-${new Date().toISOString().slice(0, 10)}.zip`, { type: 'application/zip' });
    if (backupURL) URL.revokeObjectURL(backupURL);
    const link = download(file, file.name, $('#backup-download'));
    link.style.marginTop = '14px';
    if (navigator.canShare?.({ files: [file] })) {
      const share = document.createElement('button');
      share.className = 'text-button'; share.textContent = 'Sicherung teilen / in Dateien sichern';
      share.onclick = async () => {
        try { await navigator.share({ files: [file] }); }
        catch (error) { if (error.name !== 'AbortError') report(error, '#backup-error'); }
      };
      $('#backup-download').append(share);
    }
    $('#backup-summary').textContent = `Sicherung bereit: ${bytes(file.size)}. Bitte jetzt speichern.`;
    // Creation alone does not prove that a downloaded file has been saved externally.
  }, '#backup-error');
};

$('#restore-input').onchange = event => {
  const file = event.target.files[0];
  if (!file) return;
  run(async () => {
    $('#backup-error').textContent = '';
    const files = readZip(new Uint8Array(await file.arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get('workspace.json')));
    const restored = validateBackup(manifest, files);
    const rooms = restored.workspace.projects.flatMap(p => p.rooms);
    const planCount = restored.plans.length ? `, ${restored.plans.length} PDF-Pläne` : '';
    if (!confirm(`Geprüfte Sicherung: ${restored.workspace.projects.length} Projekte, ${rooms.length} Räume, ${restored.photos.length} Bilder${planCount}.\n\nAlle bisherigen Ausmass-Daten auf diesem Gerät ersetzen? Nicht gespeicherte Änderungen werden verworfen.`)) return;
    workspace = await writeWorkspace(db, restored.workspace, restored.photos, true, [], { plans: restored.plans, notes: restored.notes });
    for (const id of [...thumbs.keys()]) forgetThumb(id);
    sessionPhotoIds.length = 0; viewer = null; sheet = null; resetCapture(null);
    projectId = userProjects()[0]?.id;
    roomId = currentProject()?.rooms[0]?.id;
    page = 'measurements'; editing = false;
    dirty = false;
    $('#backup-dialog').close();
    render();
    notify('Sicherung vollständig wiederhergestellt.');
  }, '#backup-error').finally(() => { event.target.value = ''; });
};

async function storageInfo() {
  try {
    const estimate = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    $('#storage-info').textContent = `${estimate ? `${bytes(estimate.usage || 0)} lokal belegt. ` : ''}${persisted ? 'Dauerhafte Speicherung vom Browser gewährt.' : 'Regelmässige ZIP-Sicherungen bleiben wichtig.'}`;
  } catch { $('#storage-info').textContent = 'Bitte regelmässig eine vollständige Sicherung speichern.'; }
}
$('#persist-storage').onclick = async () => {
  try {
    const granted = await navigator.storage?.persist?.();
    await storageInfo();
    if (!granted) $('#storage-info').textContent += ' Der Browser hat die Anfrage nicht gewährt oder unterstützt sie nicht.';
  } catch (error) { report(error, '#backup-error'); }
};

// Offline-Status klein unter «Einstellungen / Diagnose» (iPad-Zusatz).
function setOffline(text) {
  offlineStatus = text;
  const line = $('#main [data-offline-status]');
  if (line) line.textContent = text;
}

async function prepareOffline() {
  if (location.protocol === 'ausmass:') {
    // In der iPad-App sind alle Dateien fest eingebaut; dort gibt es keinen Service Worker.
    setOffline('Offline bereit');
    return;
  }
  if (!('serviceWorker' in navigator)) {
    setOffline('Offline hier nicht verfügbar');
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('./sw.js');
    function updateReady() {
      if (registration.waiting && navigator.serviceWorker.controller) { waitingWorker = registration.waiting; if (page === 'settings' && !busy) render(); }
    }
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', updateReady);
    });
    updateReady();
    await navigator.serviceWorker.ready;
    const showStatus = () => setOffline(navigator.onLine ? 'Offline bereit' : 'Offline aktiv');
    showStatus();
    addEventListener('online', showStatus); addEventListener('offline', showStatus);
  } catch (error) {
    setOffline('Offline-Vorbereitung fehlgeschlagen');
    console.error(error);
  }
}
function updateApp() {
  if (busy || !leaveEditor() || !waitingWorker) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waitingWorker.postMessage('SKIP_WAITING');
}
addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });

// Diagnoseprotokoll wie Android (Ausmass_Diagnose_V<Version>_<Zeit>.txt), nur in der iPad-Hülle und nur auf Wunsch
// (Schalter unter «Einstellungen / Diagnose», lokal gemerkt). Ausgeschaltet schreibt diagnose() nichts.
const DIAGNOSE_KEY = 'ausmass-diagnose';
let diagnosePath = null, diagnoseQueue = Promise.resolve();
const diagnoseWanted = () => { try { return localStorage.getItem(DIAGNOSE_KEY) === '1'; } catch { return false; } };
function diagnose(message) {
  if (!directExport || !diagnosePath) return;
  const two = n => String(n).padStart(2, '0'), now = new Date();
  const line = `[${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}.${String(now.getMilliseconds()).padStart(3, '0')}] ${message}\n`;
  const path = diagnosePath;
  diagnoseQueue = diagnoseQueue.then(() => directExport.write(path, toBase64(new TextEncoder().encode(line)), true)).catch(() => {});
}
function startDiagnose() {
  diagnosePath = null;
  if (!directExport || !diagnoseWanted()) return;
  const two = n => String(n).padStart(2, '0'), now = new Date();
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}_${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  diagnosePath = `Ausmass/${DIAGNOSE_FOLDER}/Ausmass_Diagnose_V${VERSION.replace(' (iPad)', '-iPad')}_${stamp}.txt`;
  const path = diagnosePath, first = `Fassung vom ${BUILD}\n`;
  diagnoseQueue = diagnoseQueue.then(() => directExport.write(path, toBase64(new TextEncoder().encode(first)), true)).catch(() => {});
  diagnose('APPLICATION START V' + VERSION);
}
// Schalter: einschalten beginnt sofort eine neue Datei, ausschalten beendet das Schreiben.
function setDiagnose(on) {
  try { if (on) localStorage.setItem(DIAGNOSE_KEY, '1'); else localStorage.removeItem(DIAGNOSE_KEY); } catch { /* unkritisch */ }
  startDiagnose();
}
async function start() {
  startDiagnose();
  try {
    db = await openDatabase();
    workspace = await loadWorkspace(db);
    render();
  } catch (error) {
    db?.close(); db = null;
    diagnose('Speicher-Fehler: ' + error.message);
    $('#main').innerHTML = '<section class="card"><h1>Speicher konnte nicht geöffnet werden</h1><p class="help-text">Bitte in einem normalen Safari-Fenster öffnen und verfügbaren Gerätespeicher prüfen. Vorhandene Daten werden nicht überschrieben.</p><p id="startup-error" class="error"></p></section>';
    $('#startup-error').textContent = error.message;
  } finally { $('#main').setAttribute('aria-busy', 'false'); }
  prepareOffline();
  // Kundenordner: Bedienelemente erst nach der Prüfung der Hülle; danach im Hintergrund nachtragen.
  folderSupport().then(ok => { if (ok && !busy && ['settings', 'export', 'projects'].includes(page) && !viewer && !sheet) render(); });
  setTimeout(() => catchUp(), 5000);
  confirmWebLayer();
}
start();