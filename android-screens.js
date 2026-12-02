import { detachedId, trashId } from './organisation.js';
import { cameraBase, shortcutName, shortcutURL, blockedByBrowser } from './theta.js';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const actions = (items, cls = 'dashboard-actions') => `<div class="${cls}">${items.map(([page, label]) => `<button class="primary-button" data-route="${page}">${label}</button>`).join('')}</div>`;
// Beschriftungen der Aufnahmeseite wie Android v2.6.9 (CaptureMeasurements.kt): 0–7 Raumwerte, 8–10 Kameraposition.
export const CAPTURE_LABELS = ['RB (cm)', 'RT (cm)', 'RH (cm)', 'UB (cm)', 'KW – Kaltwasser', 'WW – Warmwasser',
  'Referenzlänge (cm)', 'Referenzbeschreibung', 'F1 (cm)', 'F4 (cm)', 'F5 (cm)'];

function captureScreen(capture, selected, entries) {
  const numeric = index => index <= 3 || index === 6 || index >= 8;
  const input = index => `<div class="android-field"><label for="capture-field-${index}">${escape(CAPTURE_LABELS[index])}</label><input id="capture-field-${index}" data-capture-field="${index}" ${numeric(index) ? 'inputmode="decimal"' : ''} maxlength="${index >= 8 ? 20 : 200}" autocomplete="off" value="${escape(capture.fields[index])}"></div>`;
  // Drei Felder immer in einer Zeile, auch im Hochformat (wie Android).
  const row = indexes => `<div class="android-dimensions" style="grid-template-columns:repeat(3,minmax(0,1fr))">${indexes.map(input).join('')}</div>`;
  const count = entries.length;
  const card = entry => `<article class="card" data-capture-photo="${entry.id}">
    <button class="photo-open" data-capture-open aria-label="THETA-Aufnahme öffnen"><img class="photo-preview" alt="" style="height:190px"></button>
    <div data-capture-name-row style="display:flex;align-items:center;gap:8px;margin-top:10px" ${entry.editing != null ? 'hidden' : ''}><strong data-capture-name style="font-size:18px;font-weight:500;-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;overflow-wrap:anywhere">${escape(entry.roomName)}</strong><button class="text-button" type="button" data-capture-rename aria-label="Raumname bearbeiten">✏</button></div>
    <p class="help-text" data-capture-hint style="margin:0" ${entry.editing != null ? 'hidden' : ''}>Zum Bearbeiten Namen lange drücken</p>
    <div data-capture-editor ${entry.editing != null ? '' : 'hidden'}><div class="android-field"><label for="capture-edit-${entry.id}">Raumname bearbeiten</label><input id="capture-edit-${entry.id}" data-capture-edit maxlength="200" autocomplete="off" value="${escape(entry.editing ?? entry.roomName)}"></div><div class="editor-actions"><button class="primary-button" type="button" data-capture-edit-save>Speichern</button><button class="secondary-button" type="button" data-capture-edit-cancel>Abbrechen</button></div></div>
    <p data-capture-card-status ${entry.status ? '' : 'hidden'}>${escape(entry.status)}</p>
    <p data-capture-date style="margin:8px 0 0"></p></article>`;
  return `<div class="android-title room-title-row"><h1>${escape(selected?.name || 'Aufnahmen')}</h1><button class="text-button" type="button" data-capture-back>${capture.parent === 'projects' ? 'Projekte' : 'Dashboard'}</button></div>
    ${selected || capture.legacyName != null ? '' : '<button class="text-button" type="button" data-route="projects">Projekt oder Raum wählen</button>'}
    <div class="android-field"><label for="capture-room">Raumname für nächste Aufnahme</label><input id="capture-room" maxlength="200" autocomplete="off" value="${escape(capture.roomName)}"></div>
    ${row([0, 1, 2])}
    <button class="text-button" type="button" data-capture-more aria-expanded="${capture.more}" aria-controls="capture-more">${capture.more ? 'Weitere Messwerte ausblenden' : 'Weitere Messwerte'}</button>
    <div id="capture-more" ${capture.more ? '' : 'hidden'}>${[3, 4, 5, 6, 7].map(input).join('')}${row([8, 9, 10])}<p class="help-text" style="margin:0">F1: Rohboden bis Mitte der Kameralinse.</p><p class="help-text" style="margin:0">F4 und F5: Seitliche Masse von der Rückwand.</p></div>
    ${selected ? `<div class="editor-actions"><button class="secondary-button" type="button" data-capture-save ${capture.fields.some(value => value.trim()) ? '' : 'disabled'}>Messwerte speichern</button></div>` : ''}
    <p data-capture-count>${count ? `${count} gespeicherte Aufnahme${count === 1 ? '' : 'n'}` : 'Noch keine gespeicherten Aufnahmen'}</p>
    <p id="capture-status" role="status" style="white-space:pre-line">${escape(capture.status)}</p>
    <div class="dashboard-actions"><button class="primary-button" type="button" data-capture-check>THETA prüfen</button><button class="primary-button" type="button" data-capture-shoot>Foto aufnehmen</button></div>
    <div class="dashboard-actions"><button class="secondary-button" type="button" data-capture-gallery>Galerie öffnen</button><button class="secondary-button" type="button" data-route="export">Export</button></div>
    ${count ? '' : '<p>Deine THETA-Aufnahmen erscheinen hier automatisch.</p>'}
    <div id="capture-photos">${entries.map(card).join('')}</div>`;
}

// Kacheln wie Android GalleryScreen.kt: Vorschau, «360°» bzw. Häkchen, Raumname, Datum, darunter die Aktionen.
export function galleryTiles(items, { trash = false, selecting = false, exportBusy = false } = {}) {
  return items.map(item => `<div class="gallery-item" data-gallery-item="${item.id}" data-search="${escape((item.roomName + '\n' + (item.fileName || '')).toLocaleLowerCase('de-CH'))}">
    <button type="button" class="gallery-card" data-gallery-open aria-label="${escape(item.roomName)} · 360°-Aufnahme öffnen" ${selecting ? `aria-pressed="${item.chosen}"` : ''}>
      <span class="gallery-thumb"><img alt="" data-thumb>${selecting ? `<span class="gallery-check" aria-hidden="true">${item.chosen ? '☑' : '☐'}</span>` : '<span class="gallery-badge">360°</span>'}</span>
      <span class="gallery-name">${escape(item.roomName)}</span><span class="gallery-date">${escape(item.date)}</span>
    </button>
    ${selecting ? '' : `<div class="gallery-actions"><button type="button" class="text-button" data-gallery-edit>${trash ? 'Wiederherstellen' : 'Bearbeiten'}</button><button type="button" class="text-button" data-gallery-delete>Löschen</button></div>${trash ? '' : `<button type="button" class="text-button" data-gallery-export ${exportBusy ? 'disabled' : ''}>Exportieren</button>`}`}
  </div>`).join('');
}

const moveControls = count => `<div class="move-controls"><p data-move-count>${count} ausgewählt</p><div class="editor-actions"><button type="button" class="primary-button" data-move-selected ${count ? '' : 'disabled'}>In Projekt verschieben</button><button type="button" class="text-button" data-move-cancel>Abbrechen</button></div></div>`;

export const galleryCountText = (visible, total, query) => query.trim() ? `${visible} von ${total} Aufnahmen` : `${total} Aufnahmen · Neueste zuerst`;
export const galleryEmptyText = (total, trash) => total ? 'Keine passenden Aufnahmen gefunden.' : trash ? 'Der Papierkorb ist leer.' : 'Noch keine Aufnahmen vorhanden.';

function galleryScreen(view) {
  const header = `<div class="android-title room-title-row"><h1>${view.trash ? 'Papierkorb' : 'Galerie'}</h1><button type="button" class="text-button" data-gallery-back>${view.trash ? 'Galerie' : 'Zurück'}</button></div>`;
  const tools = view.selecting ? moveControls(view.chosenCount)
    : `<div class="editor-actions">${view.trash ? '' : `<button type="button" class="text-button" data-gallery-trash>Papierkorb</button><button type="button" class="text-button" data-gallery-select ${view.items.length ? '' : 'disabled'}>Mehrere auswählen</button>`}</div>`;
  return `${header}${tools}<div class="android-field"><label for="gallery-search">Raum oder Dateiname suchen</label><input id="gallery-search" maxlength="200" autocomplete="off" value="${escape(view.query)}"></div>
    <p class="help-text" data-gallery-count>${galleryCountText(view.visible, view.items.length, view.query)}</p>
    <p class="help-text" data-photo-status ${view.status ? '' : 'hidden'}>${escape(view.status)}</p>
    <p class="gallery-empty" data-gallery-empty ${view.visible ? 'hidden' : ''}>${galleryEmptyText(view.items.length, view.trash)}</p>
    <div class="gallery-grid">${galleryTiles(view.items, view)}</div>`;
}

function projectsScreen(view) {
  const rows = view.projects.map(project => `<div class="project-row"><button type="button" class="project-name" data-open-project="${project.id}" data-menu-hold="${project.id}">${escape(project.name)}</button><button type="button" class="text-button" data-project-menu="${project.id}">Menü</button></div>`).join('');
  const legacy = view.legacyNames.map(roomName => view.selecting
    ? `<button type="button" class="secondary-button legacy-room" data-legacy-toggle="${escape(roomName)}" aria-pressed="${view.chosen.has(roomName)}"><span aria-hidden="true">${view.chosen.has(roomName) ? '☑' : '☐'}</span> ${escape(roomName)}</button>`
    : `<button type="button" class="secondary-button legacy-room" data-legacy-menu="${escape(roomName)}">${escape(roomName)}</button>`).join('');
  return `<div class="android-title room-title-row"><h1>Projekte</h1><button type="button" class="text-button" data-route="dashboard">Dashboard</button></div>
    ${view.selecting ? moveControls(view.chosen.size) : '<button type="button" class="primary-button" data-create="project">Neues Projekt</button>'}
    ${!view.selecting && view.status ? `<p>${escape(view.status)}</p>` : ''}
    <div class="stack-actions">${view.selecting ? '' : rows}${!view.selecting && !view.projects.length ? '<p>Noch kein Projekt angelegt.</p>' : ''}</div>
    ${view.legacyNames.length ? `<div class="room-title-row"><h2 class="section-heading">Bisherige Räume</h2>${view.selecting ? '' : '<button type="button" class="text-button" data-legacy-select>Mehrere auswählen</button>'}</div><div class="stack-actions">${legacy}</div>` : ''}`;
}

function viewerScreen(view) {
  return `<div class="viewer-page">
    <div class="viewer-head"><button type="button" class="primary-button" data-viewer-back>← Zurück</button><div class="viewer-titles"><strong>${escape(view.roomName)}</strong><small>360° Viewer</small></div></div>
    <button type="button" class="primary-button wide-button" data-viewer-measure>Ausmassdaten / Messen</button>
    <button type="button" class="secondary-button wide-button" data-viewer-export ${view.exportBusy ? 'disabled' : ''}>Dieses Bild exportieren</button>
    <div class="editor-actions"><button type="button" class="text-button" data-viewer-edit>${view.trashed ? 'Wiederherstellen' : 'Bearbeiten'}</button><button type="button" class="text-button" data-viewer-delete>Löschen</button></div>
    <p class="help-text" data-photo-status ${view.status ? '' : 'hidden'}>${escape(view.status)}</p>
    <p class="error" data-viewer-error role="alert" hidden></p>
    <div class="viewer-stage" data-viewer-stage></div>
    <p class="help-text">Mit einem Finger drehen · mit zwei Fingern zoomen</p>
    <p>${escape(view.date)}</p></div>`;
}

// Android «Messungen»: je Raum ein Knopf «Projekt · Raum».
function measurementsScreen(view) {
  return `<div class="android-title room-title-row"><h1>Messungen</h1><button type="button" class="text-button" data-route="dashboard">Dashboard</button></div>
    ${view.rows.length ? '' : '<p>Für Ausmassdaten zuerst ein Foto aufnehmen.</p>'}
    <div class="stack-actions">${view.rows.map(row => `<button type="button" class="secondary-button legacy-room" data-sheet-photo="${row.photoId}">${escape(row.label)}</button>`).join('')}</div>`;
}

// Android MeasurementEditorScreen: Messblatt eines Fotos.
export const SHEET_FIELDS = [
  ['referenceLengthMm', 'Bekannte Referenzlänge (cm)', true], ['referenceDescription', 'Referenzbeschreibung, z. B. Kalibrierstab / bekannte Strecke', false],
  ['widthMm', 'RB – Raumbreite (cm)', true], ['depthMm', 'RT – Raumtiefe (cm)', true], ['heightMm', 'RH – Raumhöhe (cm)', true],
  ['underlayMm', 'UB – Unterlagsboden (cm)', true], ['coldWater', 'KW – Kaltwasser', false], ['warmWater', 'WW – Warmwasser', false]];

function sheetScreen(view) {
  const head = `<div class="viewer-head"><button type="button" class="primary-button" data-sheet-back>← Zurück</button><div class="viewer-titles"><strong>${escape(view.roomName)}</strong><small>Punkt 5 · Messserie</small></div></div>`;
  const status = `<p data-sheet-status ${view.status ? '' : 'hidden'}>${escape(view.status)}</p>`;
  if (!view.editing) {
    const cm = value => value ? `${value} cm` : '';
    const rows = [['Raumname', view.roomName], ['Aufnahme 1', view.fileName], ['Aufnahme 2', view.secondaryName],
      ['Bekannte Referenzlänge', cm(view.saved.referenceLengthMm)], ['Referenzbeschreibung', view.saved.referenceDescription],
      ['RB – Raumbreite', cm(view.saved.widthMm)], ['RT – Raumtiefe', cm(view.saved.depthMm)], ['RH – Raumhöhe', cm(view.saved.heightMm)],
      ['UB – Unterlagsboden', cm(view.saved.underlayMm)], ['KW – Kaltwasser', view.saved.coldWater], ['WW – Warmwasser', view.saved.warmWater],
      ['F1 – Rohboden bis Mitte Kameralinse', cm(view.saved.f1Mm)], ['F4 – Seitliches Mass von der Rückwand', cm(view.saved.f4Mm)],
      ['F5 – Seitliches Mass von der Rückwand', cm(view.saved.f5Mm)]];
    return `<div class="sheet">${head}<h2 class="sheet-title">Gespeicherte Ausmassdaten</h2><p>Die Werte sind geschützt. Zum Ändern auf „Bearbeiten“ tippen.</p>
      <section class="card saved-values">${rows.map(([label, value]) => `<div><small>${escape(label)}</small><p>${escape(value?.trim() ? value : 'Nicht angegeben')}</p></div>`).join('')}</section>
      <button type="button" class="primary-button wide-button" data-sheet-edit>Bearbeiten</button>${status}</div>`;
  }
  const input = ([key, label, numeric]) => `<div class="android-field"><label for="sheet-${key}">${escape(label)}</label><input id="sheet-${key}" data-sheet-field="${key}" ${numeric ? 'inputmode="decimal"' : ''} maxlength="${numeric ? 20 : 200}" autocomplete="off" value="${escape(view.form[key])}"></div>`;
  const field = key => input(SHEET_FIELDS.find(entry => entry[0] === key));
  const series = view.candidates.length
    ? `<h3 class="sheet-subtitle">Aufnahme 2 auswählen:</h3><div class="stack-actions">${view.candidates.map(item => `<button type="button" class="primary-button" data-sheet-secondary="${item.id}">${item.chosen ? '✓ ' : ''}${escape(item.name)}</button>`).join('')}</div>`
    : '<p class="help-text">Noch keine zweite Aufnahme mit gleichem Raumnamen vorhanden.</p>';
  const f = ['f1Mm', 'f4Mm', 'f5Mm'].map((key, index) => `<div class="android-field"><label for="sheet-${key}">${['F1', 'F4', 'F5'][index]} (cm)</label><input id="sheet-${key}" data-sheet-field="${key}" inputmode="decimal" maxlength="20" autocomplete="off" value="${escape(view.form[key])}"></div>`).join('');
  return `<div class="sheet">${head}
    ${view.hasSaved ? '<button type="button" class="secondary-button wide-button" data-sheet-cancel>Abbrechen</button>' : ''}
    <h2 class="sheet-title">THETA-Messserie</h2><p>Aufnahme 1: ${escape(view.fileName)}</p>${series}
    <p data-sheet-series ${view.form.secondaryPhotoId ? '' : 'hidden'}>Messserie bereit: 2 THETA-Aufnahmen</p>
    <h2 class="sheet-title">Kalibrierung</h2><p>Eine bekannte reale Strecke setzt den metrischen Massstab für die spätere 3D-Berechnung.</p>
    ${field('referenceLengthMm')}${field('referenceDescription')}
    <section class="card"><h3 class="sheet-subtitle">Kalibrierstatus</h3><p data-sheet-calibration>${escape(view.calibration)}</p><p class="help-text">Qualitätsgrenze für kritische Sanitärpunkte: maximal ±5 mm</p></section>
    <h2 class="sheet-title">Referenzwerte – manuell vor Ort gemessen</h2><p>RB = Raumbreite · RT = Raumtiefe · RH = Raumhöhe</p>
    ${field('widthMm')}${field('depthMm')}${field('heightMm')}
    <h3 class="sheet-subtitle">Manuelle Zusatzangaben</h3>${field('underlayMm')}${field('coldWater')}${field('warmWater')}
    <div class="android-dimensions" style="grid-template-columns:repeat(3,minmax(0,1fr))">${f}</div>
    <p class="help-text" style="margin:0">F1: Rohboden bis Mitte der Kameralinse.</p><p class="help-text" style="margin:0">F4 und F5: Seitliche Masse von der Rückwand.</p>
    <section class="card"><h3 class="sheet-subtitle">Messregeln</h3><p>• Referenz bevorzugt Dusche-/Badewannenseite.</p><p>• Bei schräger Referenzseite wird von der geraden Wand gemessen.</p><p>• Aussparung direkt an Seitenwand: nur Grösse.</p><p>• Freie Aussparung: Grösse plus Distanz.</p><p>• Kritische Sanitärpunkte: Ziel besser als ±5 mm.</p></section>
    <button type="button" class="primary-button wide-button" data-sheet-save>Ausmassdaten speichern</button>${status}
    <p class="help-text">Hinweis: V2.5 exportiert zusätzlich messdaten.json mit den gespeicherten Eingabewerten. Bilder und Messdaten liegen gemeinsam unter Download/Ausmass/&lt;Raum&gt;/.</p></div>`;
}

export function renderAndroidScreen({ main, workspace, project, room, page, editing, photoNames, theta, capture, captureEntries = [], views = {}, callbacks }) {
  if (views.sheet) { main.innerHTML = sheetScreen(views.sheet); return false; }
  if (views.viewer) { main.innerHTML = viewerScreen(views.viewer); return false; }
  const projects = workspace.projects.filter(p => p.id !== trashId && p.id !== detachedId);
  const detached = workspace.projects.find(p => p.id === detachedId);
  const active = workspace.projects.filter(p => p.id !== trashId);
  const trashedIds = new Set(workspace.trashedPhotoIds);
  const rooms = active.flatMap(p => p.rooms), photoCount = rooms.reduce((n,r) => n+r.photoIds.filter(id => !trashedIds.has(id)).length,0);
  const title = (heading, subtitle = '') => `<div class="android-title"><h1>${escape(heading)}</h1>${subtitle ? `<p>${escape(subtitle)}</p>` : ''}</div>`;
  const noRoom = () => `${title('Ausmass – Aufnahmen')}<section class="card"><h2>${project ? 'Noch kein Raum vorhanden' : 'Noch kein Projekt vorhanden'}</h2><p>Projekt und Raum für die Aufnahmen festlegen.</p><button class="primary-button" data-create="${project ? 'room' : 'project'}">${project ? '+ Ersten Raum anlegen' : '+ Erstes Projekt anlegen'}</button></section>`;
  if (page === 'dashboard') {
    main.innerHTML = `${title('Ausmass', 'Baustellen-Dashboard')}<section class="card"><h2>Übersicht</h2><p>${rooms.length} Räume</p><p>${photoCount} gespeicherte Aufnahmen</p><p>${photoCount ? 'Aufnahmen in der Galerie öffnen.' : 'Noch keine Aufnahme vorhanden'}</p></section><button class="primary-button wide-button" data-new-capture>Neues Ausmass / Aufnahmen</button><section class="card"><h2>Baustelle</h2>${actions([['projects','Projekte'],['all-photos','Galerie'],['measurements','Messungen'],['theta','THETA-Status']])}</section><section class="card"><h2>Daten</h2>${actions([['export','Export'],['settings','Einstellungen / Diagnose']], 'stack-actions')}</section><p class="workflow-note">Workflow: Projekt → Raum → THETA-Aufnahmen → Messdaten → Export</p><p class="help-text">Automatische 3D-Berechnung ist noch nicht enthalten.</p>`;
  } else if (page === 'projects') {
    main.innerHTML = projectsScreen(views.projects);
  } else if (page === 'captures') {
    main.innerHTML = captureScreen(capture, projects.find(p => p.id === capture.projectId), captureEntries);
  } else if (page === 'all-photos') {
    main.innerHTML = galleryScreen(views.gallery);
  } else if (page === 'gallery') {
    if (!room) main.innerHTML = noRoom();
    else main.innerHTML = `${title('Ausmass – Aufnahmen', project?.name)}<section class="card"><div class="room-title-row"><h2>${escape(room.name)}</h2><button class="secondary-button" data-rename>Raumname bearbeiten</button></div><p>Raum für die nächsten importierten Aufnahmen. Andere Räume links auswählen.</p><div class="dashboard-actions"><button class="primary-button" data-import>Foto / Panorama importieren</button><button class="secondary-button" data-route="theta">THETA X – Übernahme</button></div><p class="help-text">Direktes Auslösen der THETA X ist in der Web-Version nicht verfügbar.</p><button class="primary-button wide-button" data-room-sheet>Ausmassdaten / Messen</button></section><section class="card"><div class="card-heading photos-heading"><h2>Galerie <span>${views.roomItems.length}</span></h2><button class="text-button" data-route="all-photos">Alle Aufnahmen</button><button class="text-button" data-route="projects">Projekte</button></div><p class="help-text" data-photo-status ${views.photoStatus ? '' : 'hidden'}>${escape(views.photoStatus || '')}</p>${views.roomItems.length ? `<div class="gallery-grid">${galleryTiles(views.roomItems, { exportBusy: views.exportBusy })}</div>` : '<p class="gallery-empty">Noch keine Aufnahmen vorhanden.</p>'}<p class="help-text">Aufnahme antippen → 360° Viewer oder Ausmassdaten / Messen.</p></section>`;
  } else if (page === 'measurements') {
    main.innerHTML = measurementsScreen(views.measurements);
  } else if (page === 'theta') {
    const camera = theta.camera, size = camera?.imageSize;
    const mb = bytes => (bytes / 1e6).toFixed(1) + ' MB';
    const target = `<section class="card"><h2>Zielraum</h2>${room ? `<p><strong>${escape(room.name)}</strong> · ${escape(project?.name)} · ${room.photoIds.length} Aufnahmen</p><p class="help-text">Neue Fotos werden in diesem Raum gespeichert. Andere Räume links auswählen.</p>` : `<p>Kein Raum gewählt. Fotos werden im Raum «Ohne Raumname» gespeichert und können später verschoben werden.</p><button class="primary-button" data-route="projects">Projekt und Raum wählen</button>`}</section>`;
    const status = theta.state === 'connected' && camera
      ? `<div class="info-box"><strong>Verbunden: ${escape(camera.model)}</strong><p>Firmware ${escape(camera.firmware)}${camera.battery != null ? ` · Akku ${Math.round(camera.battery * 100)} %` : ''}${size ? ` · Bildgrösse ${size.width} × ${size.height}` : ''}</p>${size && size.width < 11008 ? '<p><strong>Achtung:</strong> Die Kamera steht nicht auf 11K (11008 × 5504). Bitte an der Kamera umstellen.</p>' : ''}</div>`
      : theta.state === 'failed' ? `<div class="info-box"><strong>Keine Verbindung</strong><p>${escape(theta.message)}</p></div>`
      : '<p>Noch nicht geprüft.</p>';
    const direct = `<section class="card"><h2>Direkte Verbindung</h2><p>Das Gerät muss mit dem WLAN der THETA X verbunden sein (Adresse ${escape(cameraBase.replace('http://', ''))}).</p>${blockedByBrowser ? '<p class="help-text">Diese Seite läuft über HTTPS. Safari auf dem iPad lässt von dort keinen Zugriff auf die Kamera zu; die Prüfung zeigt, ob dein Browser es erlaubt.</p>' : ''}${status}<div class="dashboard-actions"><button class="secondary-button" data-theta-check>Verbindung prüfen</button><button class="primary-button" data-theta-capture>Foto aufnehmen</button></div><button class="text-button" data-theta-latest>Letztes Foto der Kamera holen</button><p id="theta-progress" role="status"></p><p id="theta-error" class="error" role="alert"></p>${theta.last ? `<p class="help-text">Zuletzt übernommen: ${escape(theta.last.name)} · ${mb(theta.last.size)} · ${escape(theta.last.room)}</p>` : ''}</section>`;
    const shortcut = `<section class="card"><h2>Über Kurzbefehl (iPad)</h2><p>Der Kurzbefehl «${escape(shortcutName)}» löst die Kamera aus und legt das Original in «Dateien › Ausmass-Eingang» ab. Danach hierher zurückkehren und das Foto übernehmen.</p><div class="dashboard-actions"><a class="primary-button" href="${escape(shortcutURL)}">1 · Auslösen</a><button class="secondary-button" data-import ${room ? '' : 'disabled'}>2 · Foto übernehmen</button></div><details><summary>Kurzbefehl einmalig einrichten</summary><ol><li>In «Dateien» unter «Auf meinem iPad» den Ordner <strong>Ausmass-Eingang</strong> anlegen.</li><li>App «Kurzbefehle»: neuer Kurzbefehl mit dem Namen <strong>${escape(shortcutName)}</strong>.</li><li><strong>Inhalte von URL abrufen</strong>: http://192.168.1.1/osc/commands/execute · Methode POST · Haupttext JSON · Feld <em>name</em> = camera.takePicture</li><li><strong>Warten</strong>: 10 Sekunden</li><li><strong>Inhalte von URL abrufen</strong>: http://192.168.1.1/osc/state · Methode POST · Haupttext JSON</li><li><strong>Wörterbuchwert abrufen</strong>: Schlüssel state._latestFileUrl</li><li><strong>Inhalte von URL abrufen</strong>: als URL den Wörterbuchwert einsetzen</li><li><strong>Datei sichern</strong>: Ordner Ausmass-Eingang, «Nachfragen» aus</li></ol><p class="help-text">Beim ersten Start den Zugriff auf 192.168.1.1 und das lokale Netzwerk erlauben. Kommt das vorherige Foto, die Wartezeit erhöhen.</p></details></section>`;
    main.innerHTML = `${title('THETA-Status', 'RICOH THETA X')}${target}${blockedByBrowser ? shortcut + direct : direct + shortcut}`;
    main.querySelector('[data-theta-check]').onclick = callbacks.thetaCheck;
    main.querySelector('[data-theta-capture]').onclick = () => callbacks.thetaCapture(false);
    main.querySelector('[data-theta-latest]').onclick = () => callbacks.thetaCapture(true);
  } else if (page === 'export') {
    main.innerHTML = `${title('Export', 'Originalbilder und aktuelle Messdaten')}<section class="card"><h2>Neue Bilder + aktuelle Messdaten exportieren</h2><p>Neue Originalbilder und aktuelle messdaten.json pro Raum als ZIP erstellen. Bereits bestätigte Bildexporte werden beim nächsten Export übersprungen. Nach dem Speichern den Export ausdrücklich bestätigen.</p><button id="export-incremental" class="primary-button">Neue Bilder + aktuelle Messdaten exportieren</button><p id="export-summary" role="status"></p><div id="export-result"></div></section><section class="card"><h2>Vollständige Sicherung / Wiederherstellung</h2><p>Alle Daten mit Originalbildern und Exportverlauf sichern.</p><button class="secondary-button" data-backup>Sichern & wiederherstellen</button></section>`;
  } else if (page === 'settings') {
    main.innerHTML = `${title('Einstellungen / Diagnose')}<section class="card"><h2>Ausmass für iPad · V0.4.0</h2><p>Lokale Datenablage. Die Anmeldung schützt die private Bereitstellung.</p><button class="primary-button" data-help>Auf dem iPad installieren</button><button class="secondary-button" data-backup>Sichern & wiederherstellen</button></section><section class="card"><h2>Diagnose</h2><p>${navigator.onLine?'Browser meldet eine Internetverbindung.':'Browser meldet Offline-Betrieb.'}</p><p>Direkte THETA-Verbindung: nicht verfügbar.</p><p>Automatische 3D-Berechnung: nicht enthalten.</p><p>Ein Test auf einem physischen iPad bleibt erforderlich.</p></section>`;
  }
  main.querySelectorAll('[data-route]').forEach(b=>b.onclick=()=>callbacks.navigate(b.dataset.route));
  main.querySelectorAll('[data-create]').forEach(b=>b.onclick=()=>callbacks.create(b.dataset.create));
  main.querySelector('[data-new-capture]')?.addEventListener('click',callbacks.newCapture);
  main.querySelector('[data-rename]')?.addEventListener('click',callbacks.rename);
  main.querySelector('[data-import]')?.addEventListener('click',callbacks.importPhotos);
  main.querySelector('[data-backup]')?.addEventListener('click',callbacks.backup);
  main.querySelector('[data-help]')?.addEventListener('click',callbacks.help);
  main.querySelector('#export-incremental')?.addEventListener('click',callbacks.export);
  return false;
}
