import { emptyWorkspace, uid, name, centimetres, asCentimetres, androidMeasurements, newRoom, roomIn, validateBackup } from './core.js';
import { openDatabase, loadWorkspace, writeWorkspace, getPhoto } from './db.js';
import { makeZip, readZip } from './zip.js';
import { createPhotoViewer } from './photo-viewer.js';
import { detachedId, trashId, isUserProject, systemProject, movePhotos } from './organisation.js';
import { renderAndroidScreen, CAPTURE_LABELS } from './android-screens.js';
import { cameraStatus, takePicture, latestPhoto } from './theta.js';

const $ = selector => document.querySelector(selector);
const photoViewer = createPhotoViewer($('#photo-viewer'));
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const number = value => value == null ? '—' : new Intl.NumberFormat('de-CH').format(value);
const bytes = size => size < 1e6 ? `${Math.ceil(size / 1000)} KB` : `${(size / 1e6).toFixed(1)} MB`;
const date = value => new Intl.DateTimeFormat('de-CH', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
let db, workspace = emptyWorkspace(), projectId, roomId, nameMode, dirty = false, busy = false;
let page = 'dashboard', editing = false;
let selectedPhoto, viewerRoomId, moveRequest, projectBeingEdited;
let theta = { state: 'unchecked' };
const selection = new Set();
const userProjects = () => workspace.projects.filter(isUserProject);
const cameraFields = ['f1Mm','f4Mm','f5Mm'];
const dimensionFields = ['widthMm','depthMm','heightMm',...cameraFields];
// Aufnahmeseite wie Android v2.6.9: Zustand überlebt render(), damit Eingaben, Status und Sitzungsfotos bleiben.
const CAPTURE_KEYS = ['widthMm','depthMm','heightMm','underlayMm','coldWater','warmWater','referenceLengthMm','referenceDescription',...cameraFields];
const CAPTURE_TEXT = new Set(['coldWater','warmWater','referenceDescription']);
const CAPTURE_READY = 'Bereit für neue THETA-Aufnahme';
const blankCaptureFields = () => Array(CAPTURE_KEYS.length).fill('');
let capture = { projectId: null, roomName: '', fields: blankCaptureFields(), more: false, status: CAPTURE_READY };
const sessionPhotoIds = [], captureCardStatus = new Map(), captureEditing = new Map();
const mayBeZero = key => key === 'f4Mm' || key === 'f5Mm' || key === 'underlayMm';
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
    $('#add-room').disabled = !db || !currentProject();
    $('#add-project').disabled = !db;
    $('#project-select').disabled = !db || !userProjects().length;
  }
}

function leaveEditor() {
  return !dirty || confirm('Nicht gespeicherte Änderungen verwerfen?');
}

function renderNavigation() {
  document.querySelectorAll('[data-page]').forEach(button => button.setAttribute('aria-current',button.dataset.page === page ? 'page' : 'false'));
  const project = currentProject();
  const projects = userProjects();
  $('#project-select').innerHTML = projects.length
    ? ['<option value="" hidden>Projekt wählen</option>', ...projects.map(p => `<option value="${p.id}" ${p.id === projectId ? 'selected' : ''}>${escape(p.name)}</option>`)].join('')
    : '<option>Noch kein Projekt</option>';
  $('#project-select').value = projects.some(p => p.id === projectId) ? projectId : '';
  $('#project-select').disabled = !projects.length || !db;
  $('#add-room').disabled = !project || !db;
  $('#room-count').textContent = project?.rooms.length || 0;
  $('#room-list').innerHTML = project?.rooms.length ? project.rooms.map(room => `
    <button class="room-link" data-room="${room.id}" ${room.id === roomId ? 'aria-current="page"' : ''}>
      <span class="room-symbol" aria-hidden="true">⌑</span><span><span class="room-name">${escape(room.name)}</span>
      <small>${room.photoIds.length} ${room.photoIds.length === 1 ? 'Foto' : 'Fotos'} · ${room.widthMm && room.depthMm ? `${number(room.widthMm)} × ${number(room.depthMm)} mm` : 'Masse noch offen'}</small></span>
    </button>`).join('') : '<p class="sidebar-empty">Hier finden deine Räume ihren Platz.</p>';
  $('#room-list').querySelectorAll('[data-room]').forEach(button => button.onclick = () => {
    if (busy || !leaveEditor()) return;
    roomId = button.dataset.room;
    page = 'gallery'; editing = false; selection.clear();
    dirty = false;
    render();
    $('#main').focus({ preventScroll: true });
  });
}

function navigate(next) {
  if (busy || !leaveEditor()) return;
  dirty=false; editing=false; selection.clear(); page=next; render(); window.scrollTo(0,0);
}
document.querySelectorAll('[data-page]').forEach(button=>button.onclick=()=>navigate(button.dataset.page));
$('#viewer-measurements').onclick = () => {
  if (busy || !leaveEditor()) return;
  const project = workspace.projects.find(p => p.rooms.some(r => r.id === viewerRoomId));
  if (!project) return;
  $('#photo-viewer').close();
  projectId = project.id;
  roomId = viewerRoomId;
  dirty = false;
  navigate('measurements');
};

function render() {
  renderNavigation();
  photoURLs.forEach(URL.revokeObjectURL); photoURLs=[];
  const token=++loadingPhotos, room=currentRoom();
  const entries = page === 'captures' ? captureEntries() : [];
  const hasPhotos=renderAndroidScreen({main:$('#main'),workspace,project:currentProject(),room,page,editing,photoNames,theta,capture,captureEntries:entries,callbacks:{
    navigate,
    newCapture: () => openCapture(null),
    thetaCheck,
    thetaCapture,
    create:openName,
    openProject,
    renameProject: id => { projectBeingEdited = id; openName('rename-project'); },
    deleteProject,
    moveRoom: id => openMove({ roomId: id }),
    createRoom:id=>{projectId=id;roomId=currentProject()?.rooms[0]?.id;openName('room');},
    select:(project,selectedRoom)=>{if(!leaveEditor())return;projectId=project;roomId=selectedRoom;page='gallery';selection.clear();dirty=false;editing=false;render();},
    rename:()=>openName('rename'),
    importPhotos:()=>$('#photo-input').click(),
    edit:()=>{editing=true;dirty=false;render();},
    cancelEdit:()=>{editing=false;dirty=false;render();},
    backup:()=>$('#open-backup').click(),
    help:()=>$('#open-help').click(),
    export:exportIncremental,
    dirty:()=>{dirty=true;$('#saved-status').textContent='Noch nicht gespeichert';$('#measurement-error').textContent='';},
    save:form=>run(async()=>{
      const next=structuredClone(workspace), target=roomIn(next,roomId);
      for (const key of [...dimensionFields, 'referenceLengthMm']) target[key] = centimetres(form.get(key), mayBeZero(key));
      target.underlayMm=centimetres(form.get('underlayMm'),true);
      for(const key of ['coldWater','warmWater','referenceDescription','note'])target[key]=String(form.get(key)??'');
      target.primaryPhotoId=String(form.get('primaryPhotoId')||'')||null;
      target.secondaryPhotoId=String(form.get('secondaryPhotoId')||'')||null;
      if(target.secondaryPhotoId && (!target.primaryPhotoId||target.secondaryPhotoId===target.primaryPhotoId))throw new Error('Bitte zwei unterschiedliche Aufnahmen wählen.');
      target.measurementSaved=true;target.updatedAt=new Date().toISOString();
      workspace=await writeWorkspace(db,next);dirty=false;editing=false;render();window.scrollTo(0,0);notify('Masse und Notizen gespeichert.');
    },'#measurement-error')
  }});
  if (page === 'captures') bindCapture(entries, token);
  if (hasPhotos) {
    const galleryRooms = page === 'trash' ? (workspace.projects.find(p => p.id === trashId)?.rooms ?? [])
      : page === 'all-photos' ? workspace.projects.filter(p => p.id !== trashId).flatMap(p => p.rooms)
      : room ? [room] : [];
    renderPhotos(galleryRooms, token);
  }
  if(room && page==='measurements'){
    for(const id of room.photoIds)getPhoto(db,id).then(photo=>{
      photoNames.set(id,photo.name);if(token!==loadingPhotos)return;
      document.querySelectorAll('select[data-photo-select] option').forEach(option=>{if(option.value===id)option.textContent=photo.name;});
    }).catch(report);
  }
}

async function renderPhotos(rooms, token) {
  const entries = rooms.flatMap(room => room.photoIds.map(id => ({ room, id })));
  if (!entries.length) {
    $('#photos').className = 'photo-empty';
    $('#photos').textContent = page === 'trash' ? 'Der Papierkorb ist leer.' : 'Noch keine Aufnahmen vorhanden.';
    return;
  }
  if (page !== 'trash') {
    const controls = document.createElement('div');
    controls.className = 'editor-actions photo-selection';
    controls.innerHTML = '<button class="secondary-button" type="button" data-move-selection>In Projekt verschieben</button><span data-selected-count aria-live="polite"></span>';
    $('#photos').before(controls);
    controls.querySelector('button').onclick = () => openMove({ photoIds: [...selection] });
    updateSelection();
  }
  for (const { room, id } of entries) {
    try {
      const photo = await getPhoto(db, id);
      if (token !== loadingPhotos) return;
      const url = URL.createObjectURL(photo.thumbnail || photo.data);
      photoURLs.push(url);
      const card = document.createElement('article');
      card.className = 'photo-card';
      card.innerHTML = `<button class="photo-open" aria-label="Bild ansehen: ${escape(photo.name)}"><img class="photo-preview" alt="" loading="lazy"></button><div class="photo-caption"><strong>${escape(photo.name)}</strong><small>${bytes(photo.size)} · Original</small><button class="text-button" data-open>Ansehen</button><button class="text-button" data-share>Original öffnen / teilen</button></div>`;
      const caption = card.querySelector('.photo-caption');
      const roomLabel = document.createElement('small'); roomLabel.textContent = room.name; caption.append(roomLabel);
      const manage = document.createElement('button'); manage.className = 'text-button';
      manage.textContent = page === 'trash' ? 'Wiederherstellen' : 'Foto bearbeiten';
      manage.onclick = () => page === 'trash' ? openMove({ photoIds: [id], restore: true }) : openPhotoActions(photo);
      caption.append(manage);
      if (page !== 'trash') {
        const label = document.createElement('label'); const checkbox = document.createElement('input');
        checkbox.type = 'checkbox'; checkbox.checked = selection.has(id);
        checkbox.onchange = () => { if (checkbox.checked) selection.add(id); else selection.delete(id); updateSelection(); };
        label.append(checkbox, ' Auswählen'); caption.append(label);
      }
      const img = card.querySelector('img');
      img.onerror = () => { img.replaceWith(Object.assign(document.createElement('div'), { className: 'photo-preview photo-placeholder', textContent: 'Original ohne Vorschau' })); };
      img.src = url;
      for (const button of card.querySelectorAll('.photo-open,[data-open]')) button.onclick = () => { if (!busy) { selectedPhoto = photo; viewerRoomId = room.id; $('#viewer-manage').hidden = page === 'trash'; $('#viewer-measurements').hidden = page === 'trash'; photoViewer.open(photo); } };
      card.querySelector('[data-share]').onclick = async () => {
        try {
          const file = new File([photo.data], photo.name, { type: photo.type });
          if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
          else download(file, photo.name);
        } catch (error) { if (error.name !== 'AbortError') report(error); }
      };
      $('#photos').append(card);
    } catch (error) { if (token === loadingPhotos) report(error); }
  }
}

function openName(mode) {
  if (!db || busy || !leaveEditor()) return;
  nameMode = mode;
  const renamingProject = mode === 'rename-project';
  const renaming = renamingProject || mode === 'rename';
  $('#name-title').textContent = mode === 'project' ? 'Neues Projekt' : renamingProject ? 'Projekt bearbeiten' : renaming ? 'Raumname bearbeiten' : 'Neuer Raum';
  // Projekt wie Android: «Firma und Strasse», höchstens 100 Zeichen, ohne Platzhalter.
  const projectName = mode === 'project' || renamingProject;
  $('#name-label').textContent = projectName ? 'Firma und Strasse' : 'Raumname';
  $('#name-form button[type="submit"]').textContent = renaming ? 'Speichern' : 'Anlegen';
  $('#entry-name').placeholder = projectName ? '' : 'z. B. Bad 1. Obergeschoss';
  $('#entry-name').maxLength = projectName ? 100 : 200;
  $('#entry-name').value = renamingProject ? userProjects().find(p => p.id === projectBeingEdited).name : renaming ? currentRoom().name : '';
  $('#name-error').textContent = '';
  $('#name-dialog').showModal();
  $('#entry-name').focus();
}

$('#add-project').onclick = () => openName('project');
$('#add-room').onclick = () => openName('room');
$('#name-form').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const next = structuredClone(workspace), entryName = name($('#entry-name').value);
    let nextProject = projectId, nextRoom;
    if (nameMode === 'project' || nameMode === 'rename-project') {
      // Vergleichsregel wie ProjectStore.kt: gleicher Name ohne Gross-/Kleinschreibung ist doppelt.
      if (entryName.length > 100) throw new Error('Bitte einen Namen mit 1 bis 100 Zeichen eingeben.');
      const key = entryName.toLocaleLowerCase('de-CH'), own = nameMode === 'rename-project' ? projectBeingEdited : null;
      if (userProjects().some(p => p.id !== own && p.name.toLocaleLowerCase('de-CH') === key)) throw new Error('Dieses Projekt gibt es bereits.');
    }
    if (nameMode === 'project') {
      nextProject = uid();
      next.projects.push({ id: nextProject, name: entryName, rooms: [] });
    } else if (nameMode === 'rename-project') {
      next.projects.find(p => p.id === projectBeingEdited).name = entryName;
      nextRoom = roomId;
    } else if (nameMode === 'rename') {
      roomIn(next, roomId).name = entryName;
      nextRoom = roomId;
    } else {
      const room = newRoom(entryName);
      next.projects.find(p => p.id === projectId).rooms.push(room);
      nextRoom = room.id;
    }
    workspace = await writeWorkspace(db, next);
    projectId = nextProject; roomId = nextRoom;
    page = nameMode === 'rename-project' ? 'projects' : 'gallery'; editing = false;
    dirty = false;
    $('#name-dialog').close();
    // Wie Android: nach «Anlegen» sofort die Aufnahmeseite des neuen Projekts.
    if (nameMode === 'project') { resetCapture(nextProject); page = 'captures'; }
    render();
  }, '#name-error');
};
$('#project-select').onchange = event => {
  if (busy || !leaveEditor()) { event.target.value = projectId; return; }
  projectId = event.target.value;
  roomId = currentProject()?.rooms[0]?.id;
  selection.clear();
  editing = false;
  dirty = false;
  render();
};
document.querySelectorAll('.close-dialog').forEach(button => button.onclick = () => {
  if (!busy) button.closest('dialog').close();
});
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); }));
$('#open-help').onclick = () => $('#help-dialog').showModal();

function openProject(id) {
  openCapture(id);
}

// ---------- Aufnahmeseite wie Android v2.6.9 (MainActivity.kt, CaptureMeasurements.kt) ----------

function resetCapture(id) {
  capture = { projectId: id, roomName: '', fields: blankCaptureFields(), more: false, status: CAPTURE_READY };
  captureCardStatus.clear(); captureEditing.clear();
  if (id) { projectId = id; roomId = undefined; }
}

function openCapture(id) {
  if (busy || !leaveEditor()) return;
  resetCapture(id);
  dirty = false; editing = false; selection.clear();
  page = 'captures';
  render();
  window.scrollTo(0, 0);
}

const captureProject = () => userProjects().find(p => p.id === capture.projectId);
const sameName = (a, b) => String(a).trim().toLocaleLowerCase('de-CH') === String(b).trim().toLocaleLowerCase('de-CH');

// Werte eines bestehenden Projektraums ins Formular (Android fieldsForRoom); sonst leere Felder.
function fieldsForRoom(project, roomName) {
  const room = project?.rooms.find(r => sameName(r.name, roomName));
  return room ? CAPTURE_KEYS.map(key => CAPTURE_TEXT.has(key) ? String(room[key] ?? '') : asCentimetres(room[key])) : blankCaptureFields();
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

// F1/F4/F5 im Raum sind der Entwurf für die nächste Aufnahme (Android: Projektraum-Entwurf).
function storeCaptureValues(room, prepared, keepCamera) {
  Object.assign(room, prepared.values);
  for (const key of cameraFields) room[key] = keepCamera ? prepared.camera[key] : null;
  room.measurementSaved = true;
  room.updatedAt = new Date().toISOString();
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

function saveCaptureValues() {
  if (busy) return;
  const prepared = prepareCaptureData();
  if (!prepared) return;
  run(async () => {
    try {
      const next = structuredClone(workspace), room = captureRoom(next, prepared);
      storeCaptureValues(room, prepared, true);
      workspace = await writeWorkspace(db, next);
      capture.status = 'Messwerte im Projektraum gespeichert.';
    } catch (error) { capture.status = storageError(error); }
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
      if (prepared.hasValues) storeCaptureValues(room, prepared, false);
      const photo = { id: uid(), name: file.name, type: file.type || 'image/jpeg', size: file.size, data: file,
        thumbnail: await thumbnail(file), cameraPosition: { ...prepared.camera }, capturedAt: new Date().toISOString() };
      room.photoIds.push(photo.id);
      if (!room.primaryPhotoId) room.primaryPhotoId = photo.id;
      room.updatedAt = new Date().toISOString();
      workspace = await writeWorkspace(db, next, [photo]);
      sessionPhotoIds.unshift(photo.id);
      if (prepared.projectId) { projectId = prepared.projectId; roomId = room.id; }
      // Status «verbunden» nur mit Kameradaten, sonst fehlt der Seite 'theta' das Modell.
      theta = { ...theta, ...(theta.camera ? { state: 'connected', message: '' } : {}), last: { name: file.name, size: file.size, room: room.name } };
      capture.status = 'Foto aufgenommen und gespeichert ✓';
      if (cameraFields.some(key => prepared.camera[key] != null)) capture.fields = [...capture.fields.slice(0, 8), '', '', ''];
    } catch (error) {
      capture.status = 'Foto aufgenommen, Download fehlgeschlagen\n' + storageError(error);
    }
  }).then(render);
}

// Fotos der Seite: mit Projekt alle Fotos des Projekts, ohne Projekt nur die Aufnahmen dieser Sitzung.
function captureEntries() {
  const rooms = new Map();
  for (const project of workspace.projects) if (project.id !== trashId) for (const room of project.rooms) for (const id of room.photoIds) rooms.set(id, room);
  const project = captureProject();
  let ids;
  if (project) {
    const own = project.rooms.flatMap(room => room.photoIds), inProject = new Set(own);
    const recent = sessionPhotoIds.filter(id => inProject.has(id)), seen = new Set(recent);
    ids = [...recent, ...own.filter(id => !seen.has(id)).reverse()];
  } else ids = sessionPhotoIds.filter(id => rooms.has(id));
  return ids.map(id => ({ id, roomId: rooms.get(id).id, roomName: rooms.get(id).name,
    editing: captureEditing.has(id) ? captureEditing.get(id) : null, status: captureCardStatus.get(id) || '' }));
}

const androidDate = value => {
  const d = new Date(value), two = n => String(n).padStart(2, '0');
  return Number.isFinite(d.getTime()) ? `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} · ${two(d.getHours())}:${two(d.getMinutes())}` : '';
};

// Raumname des Fotos ändern (Android saveRoomName): Projektraum umbenennen, ohne Projekt leer = «Ohne Raumname».
function renameCaptureRoom(photoId, value) {
  if (busy) return;
  run(async () => {
    let saved = false;
    try {
      const next = structuredClone(workspace);
      const project = next.projects.find(p => p.id !== trashId && p.rooms.some(r => r.photoIds.includes(photoId)));
      const room = project?.rooms.find(r => r.photoIds.includes(photoId));
      let roomName = String(value).trim();
      if (project?.id === detachedId && !roomName) roomName = 'Ohne Raumname';
      const taken = project && project.id !== detachedId && project.rooms.some(r => r.id !== room.id && sameName(r.name, roomName));
      if (room && roomName && roomName.length <= 200 && !taken) {
        room.name = roomName;
        workspace = await writeWorkspace(db, next);
        saved = true;
      }
    } catch (error) { console.error(error); }
    captureCardStatus.set(photoId, saved ? 'Gespeichert ✓' : 'Speichern fehlgeschlagen');
    if (saved) captureEditing.delete(photoId); else captureEditing.set(photoId, String(value));
  }).then(render);
}

function bindCapture(entries, token) {
  const main = $('#main');
  const saveButton = main.querySelector('[data-capture-save]');
  const updateSave = () => { if (saveButton) saveButton.disabled = busy || !capture.fields.some(value => value.trim()); };
  const fieldInputs = [...main.querySelectorAll('[data-capture-field]')];
  // Nur gezielt Werte setzen, nie neu zeichnen: Fokus und Bildschirmtastatur bleiben erhalten.
  const roomInput = main.querySelector('#capture-room');
  roomInput.addEventListener('input', () => {
    const value = roomInput.value;
    if (!sameName(value, capture.roomName)) {
      capture.fields = fieldsForRoom(captureProject(), value);
      for (const input of fieldInputs) input.value = capture.fields[Number(input.dataset.captureField)];
      updateSave();
    }
    capture.roomName = value;
  });
  for (const input of fieldInputs) input.addEventListener('input', () => {
    capture.fields[Number(input.dataset.captureField)] = input.value;
    updateSave();
  });
  const more = main.querySelector('[data-capture-more]');
  more.onclick = () => {
    capture.more = !capture.more;
    main.querySelector('#capture-more').hidden = !capture.more;
    more.textContent = capture.more ? 'Weitere Messwerte ausblenden' : 'Weitere Messwerte';
    more.setAttribute('aria-expanded', String(capture.more));
  };
  main.querySelector('[data-capture-back]').onclick = () => navigate(captureProject() ? 'projects' : 'dashboard');
  if (saveButton) saveButton.onclick = saveCaptureValues;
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
    const label = card.querySelector('[data-capture-name]');
    let pressTimer = 0;
    const stopPress = () => { clearTimeout(pressTimer); pressTimer = 0; };
    label.addEventListener('pointerdown', () => { stopPress(); pressTimer = setTimeout(() => { pressTimer = 0; startEdit(); }, 500); });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) label.addEventListener(type, stopPress);
    label.addEventListener('contextmenu', event => event.preventDefault());
    card.querySelector('[data-capture-edit-cancel]').onclick = () => { captureEditing.delete(entry.id); show(false); };
    card.querySelector('[data-capture-edit-save]').onclick = () => renameCaptureRoom(entry.id, card.querySelector('[data-capture-edit]').value);
  }
  fillCaptureCards(entries, token);
}

async function fillCaptureCards(entries, token) {
  for (const entry of entries) {
    try {
      const photo = await getPhoto(db, entry.id);
      if (token !== loadingPhotos) return;
      const card = document.querySelector(`[data-capture-photo="${entry.id}"]`);
      if (!card) continue;
      const url = URL.createObjectURL(photo.thumbnail || photo.data);
      photoURLs.push(url);
      const img = card.querySelector('img');
      img.onerror = () => { img.replaceWith(Object.assign(document.createElement('div'), { className: 'photo-preview photo-placeholder', textContent: 'Original ohne Vorschau' })); };
      img.src = url;
      card.querySelector('[data-capture-date]').textContent = photo.capturedAt ? androidDate(photo.capturedAt) : '';
      card.querySelector('[data-capture-open]').onclick = () => {
        if (busy) return;
        selectedPhoto = photo; viewerRoomId = entry.roomId;
        $('#viewer-manage').hidden = false; $('#viewer-measurements').hidden = false;
        photoViewer.open(photo);
      };
    } catch (error) { if (token === loadingPhotos) report(error); }
  }
}

function deleteProject(id) {
  if (busy || !leaveEditor()) return;
  const project = userProjects().find(p => p.id === id);
  if (!project || !confirm('«' + project.name + '» löschen? Räume, Fotos und Messwerte bleiben unter «Bisherige Räume» erhalten.')) return;
  run(async () => {
    const next = structuredClone(workspace);
    const removed = next.projects.find(p => p.id === id);
    if (removed.rooms.length) systemProject(next, detachedId).rooms.push(...removed.rooms);
    next.projects = next.projects.filter(p => p.id !== id);
    workspace = await writeWorkspace(db, next);
    if (projectId === id) { projectId = userProjects()[0]?.id; roomId = currentProject()?.rooms[0]?.id; }
    dirty = false;
    selection.clear();
    render();
  });
}

function updateSelection() {
  document.querySelector('[data-move-selection]').disabled = selection.size === 0;
  document.querySelector('[data-selected-count]').textContent = selection.size + ' ausgewählt';
}

function openMove(request) {
  if (busy || !leaveEditor()) return;
  const projects = userProjects().filter(p => request.roomId
    ? !p.rooms.some(r => r.id === request.roomId)
    : request.photoIds.some(id => !p.rooms.some(r => r.photoIds.includes(id))));
  if (!projects.length && !request.restore) { notify('Es gibt kein anderes Zielprojekt. Lege bei Bedarf ein neues Projekt an.', true); return; }
  moveRequest = request;
  $('#move-title').textContent = request.restore ? 'Foto wiederherstellen' : 'In Projekt verschieben';
  $('#move-summary').textContent = request.roomId ? 'Der ganze Raum wird mit Fotos und Messwerten verschoben.'
    : request.photoIds.length + ' Aufnahme(n). Raumnamen und Messwerte werden übernommen.';
  $('#move-target').replaceChildren(...projects.map(project => new Option(project.name, project.id)));
  if (request.restore) $('#move-target').prepend(new Option('Bisherige Räume', detachedId, true, true));
  $('#move-error').textContent = '';
  $('#move-dialog').showModal();
}

$('#move-form').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const next = structuredClone(workspace), id = $('#move-target').value;
    const destination = id === detachedId ? systemProject(next, detachedId) : next.projects.find(p => p.id === id);
    if (!destination) throw new Error('Das Zielprojekt fehlt.');
    if (moveRequest.roomId) {
      const source = next.projects.find(p => p.rooms.some(r => r.id === moveRequest.roomId));
      const room = source.rooms.find(r => r.id === moveRequest.roomId);
      source.rooms = source.rooms.filter(r => r.id !== room.id);
      destination.rooms.push(room);
    } else {
      movePhotos(next, moveRequest.photoIds, destination);
    }
    workspace = await writeWorkspace(db, next);
    if (currentRoom() && !currentProject()?.rooms.some(r => r.id === roomId)) roomId = currentProject()?.rooms[0]?.id;
    selection.clear();
    dirty = false;
    $('#move-dialog').close();
    render();
    notify(moveRequest.restore ? 'Foto wiederhergestellt.' : 'Zuordnung gespeichert.');
  }, '#move-error');
};

function openPhotoActions(photo) {
  if (busy || !leaveEditor()) return;
  selectedPhoto = photo;
  $('#photo-name').value = photo.name;
  for (const key of cameraFields) $('#photo-' + key).value = asCentimetres(photo.cameraPosition?.[key]);
  $('#photo-action-error').textContent = '';
  $('#photo-actions').showModal();
}

$('#viewer-manage').onclick = () => {
  $('#photo-viewer').close();
  if (selectedPhoto) openPhotoActions(selectedPhoto);
};
$('#photo-name-form').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const photoName = $('#photo-name').value.trim();
    if (!photoName || /[\\/]/.test(photoName)) throw new Error('Gib einen Dateinamen ohne Schrägstriche ein.');
    const cameraPosition = Object.fromEntries(cameraFields.map(key => [key, centimetres($('#photo-' + key).value, mayBeZero(key))]));
    const photo = { ...selectedPhoto, name: photoName, cameraPosition, renamed: selectedPhoto.renamed || photoName !== selectedPhoto.name };
    workspace = await writeWorkspace(db, workspace, [photo]);
    photoNames.set(photo.id, photo.name);
    $('#photo-actions').close();
    render();
    notify('Dateiname gespeichert.');
  }, '#photo-action-error');
};
$('#photo-move').onclick = () => {
  $('#photo-actions').close();
  openMove({ photoIds: [selectedPhoto.id] });
};
$('#photo-trash').onclick = () => {
  if (!confirm('Dieses Foto in den Papierkorb verschieben?')) return;
  run(async () => {
    const next = structuredClone(workspace);
    movePhotos(next, [selectedPhoto.id], systemProject(next, trashId));
    workspace = await writeWorkspace(db, next);
    selection.delete(selectedPhoto.id);
    $('#photo-actions').close();
    render();
    notify('Foto in den Papierkorb verschoben.');
  }, '#photo-action-error');
};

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

$('#photo-input').onchange = event => {
  const files = [...event.target.files], targetId = roomId;
  if (!files.length) return;
  if (dirty) { notify('Bitte zuerst die Änderungen im Raum speichern.', true); event.target.value=''; return; }
  run(async () => {
    await storePhotos(files, targetId);
    page = 'gallery'; render();
    notify('Bilder auf diesem Gerät gespeichert.');
  }).finally(() => { event.target.value = ''; });
};

// Raum «Ohne Raumname» (Android-Name) im gewählten Projekt, sonst unter «Bisherige Räume»; nur in der übergebenen Kopie angelegt.
function unassignedRoom(next) {
  const project = next.projects.find(p => p.id === projectId && p.id !== trashId) ?? systemProject(next, detachedId);
  let room = project.rooms.find(r => r.name === 'Ohne Raumname');
  if (!room) {
    room = newRoom('Ohne Raumname');
    project.rooms.push(room);
  }
  return room;
}

async function storePhotos(files, targetId, orUnassigned = false) {
  const photos = [], next = structuredClone(workspace);
  const target = roomIn(next, targetId) ?? (orUnassigned ? unassignedRoom(next) : undefined);
  if (!target) throw new Error('Bitte zuerst Projekt und Raum wählen.');
  for (const file of files) {
    if (!file.size || (!file.type.startsWith('image/') && !/\.(jpe?g|png|heic|heif|webp|tiff?|avif)$/i.test(file.name))) {
      throw new Error(`«${file.name}» ist keine unterstützte Bilddatei.`);
    }
    notify(`Bild wird gespeichert: ${file.name}`);
    const photo = { id: uid(), name: file.name, type: file.type || 'application/octet-stream',
      size: file.size, data: file, thumbnail: await thumbnail(file),
      cameraPosition: Object.fromEntries(cameraFields.map(key => [key, target[key]])), capturedAt: new Date().toISOString() };
    target.photoIds.push(photo.id);
    photos.push(photo);
  }
  target.updatedAt = new Date().toISOString();
  if (!target.primaryPhotoId) target.primaryPhotoId = target.photoIds[0];
  workspace = await writeWorkspace(db, next, photos);
  return target.id;
}

function thetaCheck() {
  run(async () => {
    $('#theta-progress').textContent = 'Kamera wird abgefragt …';
    try { theta = { state: 'connected', camera: await cameraStatus(), last: theta.last }; }
    catch (error) { theta = { state: 'failed', message: error.message, last: theta.last }; }
    render();
  });
}

function thetaCapture(latest) {
  const targetId = roomId;
  run(async () => {
    const progress = text => { if ($('#theta-progress')) $('#theta-progress').textContent = text; };
    $('#theta-error').textContent = '';
    try {
      const file = await (latest ? latestPhoto(progress) : takePicture(progress));
      progress('Foto wird auf diesem Gerät gespeichert …');
      const storedId = await storePhotos([file], targetId, true);
      if (storedId !== targetId) {
        roomId = storedId;
        projectId = workspace.projects.find(p => p.rooms.some(r => r.id === storedId))?.id;
      }
      theta = { ...theta, ...(theta.camera ? { state: 'connected', message: '' } : {}), last: { name: file.name, size: file.size, room: currentRoom().name } };
      render();
      notify(`${file.name} in «${currentRoom().name}» gespeichert.`);
    } catch (error) { progress(''); throw error; }
  }, '#theta-error');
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

async function exportIncremental() {
  if (dirty) { notify('Bitte zuerst die Änderungen speichern.',true); return; }
  run(async()=>{
    const entries=[], pending=[], known=new Set(workspace.exportHistory), nextNames=new Map();
    let skipped=0;
    const safe=value=>String(value).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+$/,'_').trim().slice(0,160)||'Ohne Name';
    for(const project of workspace.projects.filter(p => p.id !== trashId)){
      for(const room of project.rooms){
        const folder=`Ausmass/${safe(project.name)}_${project.id.slice(0,8)}/${safe(room.name)}_${room.id.slice(0,8)}`;
        for(const id of room.photoIds){
          const photo=await getPhoto(db,id), filename=`${id.slice(0,8)}_${safe(photo.name)}`;
          nextNames.set(id,filename);
          const key=JSON.stringify([project.id,project.name,room.id,room.name,id,photo.name]);
          const legacyKey=JSON.stringify([project.id,project.name,room.id,room.name,id]);
          if (Object.values(photo.cameraPosition ?? {}).some(value => value != null)) {
            const sidecar = { schemaVersion: 1, photo: filename, roomName: room.name, cameraPosition: photo.cameraPosition };
            const sidecarName = filename.replace(/\.[^.]+$/, '') + '-kameraposition.json';
            entries.push([`${folder}/${sidecarName}`,new TextEncoder().encode(JSON.stringify(sidecar,null,2))]);
          }
          if(known.has(key) || (known.has(legacyKey) && !photo.renamed)){skipped++;continue;}
          entries.push([`${folder}/${filename}`,new Uint8Array(await photo.data.arrayBuffer())]);pending.push(key);
        }
        entries.push([`${folder}/messdaten.json`,new TextEncoder().encode(JSON.stringify(androidMeasurements(room,nextNames),null,2))]);
      }
    }
    if(!entries.length){notify('Noch keine Daten zum Exportieren vorhanden.');return;}
    const file=makeZip(entries);
    if(backupURL)URL.revokeObjectURL(backupURL);
    download(file,`Ausmass-Export-${new Date().toISOString().slice(0,10)}.zip`,$('#export-result'));
    $('#export-summary').textContent=`${pending.length} Bilder neu · ${skipped} bereits exportiert · aktuelle Messdaten enthalten.`;
    if(pending.length){
      const mark=document.createElement('button');mark.className='primary-button';mark.textContent='ZIP gespeichert – Export merken';
      mark.onclick=()=>run(async()=>{
        const next=structuredClone(workspace);next.exportHistory=[...new Set([...next.exportHistory,...pending])];
        workspace=await writeWorkspace(db,next);mark.remove();
        $('#export-summary').textContent=`Export bestätigt. ${pending.length} Bilder werden beim nächsten Export übersprungen.`;
      });
      $('#export-result').append(mark);
    }
  });
}

$('#open-backup').onclick = async () => {
  if (!db || busy) return;
  $('#backup-error').textContent = '';
  const rooms = workspace.projects.flatMap(p => p.rooms);
  $('#backup-summary').textContent = `${workspace.projects.length} Projekte · ${rooms.length} Räume · ${rooms.reduce((n, r) => n + r.photoIds.length, 0)} Bilder`;
  if (backupURL) URL.revokeObjectURL(backupURL);
  backupURL = null;
  $('#backup-download').replaceChildren();
  $('#backup-dialog').showModal();
  await storageInfo();
};

$('#export-backup').onclick = () => {
  if (dirty) { $('#backup-error').textContent = 'Bitte zuerst die Änderungen im Raum speichern.'; return; }
  run(async () => {
    $('#backup-error').textContent = '';
    const photos = [], entries = [], next = structuredClone(workspace);
    next.lastBackupAt = new Date().toISOString();
    for (const room of next.projects.flatMap(p => p.rooms)) {
      for (const id of room.photoIds) {
        const photo = await getPhoto(db, id);
        photos.push({ id, name: photo.name, type: photo.type, size: photo.size, cameraPosition: photo.cameraPosition, renamed: photo.renamed });
        entries.push([`photos/${id}`, new Uint8Array(await photo.data.arrayBuffer())]);
      }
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
    if (!confirm(`Geprüfte Sicherung: ${restored.workspace.projects.length} Projekte, ${rooms.length} Räume, ${restored.photos.length} Bilder.\n\nAlle bisherigen Ausmass-Daten auf diesem Gerät ersetzen? Nicht gespeicherte Änderungen werden verworfen.`)) return;
    workspace = await writeWorkspace(db, restored.workspace, restored.photos, true);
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

async function prepareOffline() {
  if (location.protocol === 'ausmass:') {
    // In der iPad-App sind alle Dateien fest eingebaut; dort gibt es keinen Service Worker.
    $('#offline-status').textContent = 'Offline bereit';
    $('#offline-status').className = 'status ready';
    return;
  }
  if (!('serviceWorker' in navigator)) {
    $('#offline-status').textContent = 'Offline hier nicht verfügbar';
    $('#offline-status').className = 'status failed';
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('./sw.js');
    function updateReady() {
      if (registration.waiting && navigator.serviceWorker.controller) { waitingWorker = registration.waiting; $('#update-app').hidden = false; }
    }
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', updateReady);
    });
    updateReady();
    await navigator.serviceWorker.ready;
    const showStatus = () => {
      $('#offline-status').textContent = navigator.onLine ? 'Offline bereit' : 'Offline aktiv';
      $('#offline-status').className = 'status ready';
    };
    showStatus();
    addEventListener('online', showStatus); addEventListener('offline', showStatus);
  } catch (error) {
    $('#offline-status').textContent = 'Offline-Vorbereitung fehlgeschlagen';
    $('#offline-status').className = 'status failed';
    console.error(error);
  }
}
$('#update-app').onclick = () => {
  if (busy || !leaveEditor() || !waitingWorker) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
  waitingWorker.postMessage('SKIP_WAITING');
};
addEventListener('beforeunload', event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });

async function start() {
  try {
    db = await openDatabase();
    workspace = await loadWorkspace(db);
    projectId = userProjects()[0]?.id;
    roomId = currentProject()?.rooms[0]?.id;
    render();
  } catch (error) {
    db?.close(); db = null;
    $('#add-project').disabled = true;
    $('#main').innerHTML = '<section class="card"><h1>Speicher konnte nicht geöffnet werden</h1><p class="help-text">Bitte in einem normalen Safari-Fenster öffnen und verfügbaren Gerätespeicher prüfen. Vorhandene Daten werden nicht überschrieben.</p><p id="startup-error" class="error"></p></section>';
    $('#startup-error').textContent = error.message;
  } finally { $('#main').setAttribute('aria-busy', 'false'); }
  prepareOffline();
}
start();
