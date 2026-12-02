import { asCentimetres, calibrationStatus } from './core.js';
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

export function renderAndroidScreen({ main, workspace, project, room, page, editing, photoNames, theta, capture, captureEntries = [], views = {}, callbacks }) {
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
    else main.innerHTML = `${title('Ausmass – Aufnahmen', project?.name)}<section class="card"><div class="room-title-row"><h2>${escape(room.name)}</h2><button class="secondary-button" data-rename>Raumname bearbeiten</button></div><p>Raum für die nächsten importierten Aufnahmen. Andere Räume links auswählen.</p><div class="dashboard-actions"><button class="primary-button" data-import>Foto / Panorama importieren</button><button class="secondary-button" data-route="theta">THETA X – Übernahme</button></div><p class="help-text">Direktes Auslösen der THETA X ist in der Web-Version nicht verfügbar.</p><button class="primary-button wide-button" data-route="measurements">Ausmassdaten / Messen</button></section><section class="card"><div class="card-heading photos-heading"><h2>Galerie <span>${views.roomItems.length}</span></h2><button class="text-button" data-route="all-photos">Alle Aufnahmen</button><button class="text-button" data-route="projects">Projekte</button></div><p class="help-text" data-photo-status ${views.photoStatus ? '' : 'hidden'}>${escape(views.photoStatus || '')}</p>${views.roomItems.length ? `<div class="gallery-grid">${galleryTiles(views.roomItems, { exportBusy: views.exportBusy })}</div>` : '<p class="gallery-empty">Noch keine Aufnahmen vorhanden.</p>'}<p class="help-text">Aufnahme antippen → 360° Viewer oder Ausmassdaten / Messen.</p></section>`;
  } else if (page === 'measurements') {
    if (!room) main.innerHTML = noRoom();
    else {
      const locked = room.measurementSaved && !editing;
      const photoSelect = (key,label) => `<label for="${key}">${label}</label><select id="${key}" name="${key}" data-photo-select><option value="">Nicht gewählt</option>${room.photoIds.map(id=>`<option value="${id}" ${room[key]===id?'selected':''}>${escape(photoNames.get(id) || 'Aufnahme '+(room.photoIds.indexOf(id)+1))}</option>`).join('')}</select>`;
      const field = (key,label,value,numeric = false) => `<div class="android-field"><label for="${key}">${label}</label><input id="${key}" name="${key}" ${numeric?'inputmode="decimal"':''} value="${escape(value)}" maxlength="${numeric?'20':'100000'}" autocomplete="off" ${['widthMm','depthMm','heightMm'].includes(key)?`aria-label="${({widthMm:'Breite',depthMm:'Tiefe',heightMm:'Höhe'})[key]}"`:''}></div>`;
      main.innerHTML = `${title(room.name, 'Ausmassdaten / Messen · Punkt 5 – Messserie')}<div class="editor-actions">${locked?'<p>Gespeicherte Ausmassdaten. Die Werte sind geschützt.</p><button class="primary-button" data-edit>Bearbeiten</button>':room.measurementSaved?'<button class="secondary-button" data-cancel-edit>Abbrechen</button>':''}<button class="secondary-button" data-route="gallery">← Zurück zu den Aufnahmen</button></div><form id="measurement-form" novalidate><fieldset ${locked?'disabled':''}><section class="card"><h2>THETA-Messserie</h2>${photoSelect('primaryPhotoId','Aufnahme 1')}${photoSelect('secondaryPhotoId','Aufnahme 2')}<p class="help-text">Zwei unterschiedliche Aufnahmen desselben Raums auswählen.</p></section><section class="card"><h2>Kalibrierung</h2><p>Eine bekannte reale Strecke setzt den metrischen Massstab für die spätere 3D-Berechnung.</p>${field('referenceLengthMm','Bekannte Referenzlänge (cm)',asCentimetres(room.referenceLengthMm),true)}${field('referenceDescription','Referenzbeschreibung',room.referenceDescription)}<div class="info-box"><strong>Kalibrierstatus</strong><p id="calibration-status">${escape(calibrationStatus(room))}</p><small>Qualitätsziel für kritische Sanitärpunkte: maximal ±5 mm. Noch kein Genauigkeitsnachweis.</small></div></section><section class="card"><h2>Referenzwerte – manuell vor Ort gemessen</h2><p>RB = Raumbreite · RT = Raumtiefe · RH = Raumhöhe</p><div class="android-dimensions">${field('widthMm','RB – Raumbreite (cm)',asCentimetres(room.widthMm),true)}${field('depthMm','RT – Raumtiefe (cm)',asCentimetres(room.depthMm),true)}${field('heightMm','RH – Raumhöhe (cm)',asCentimetres(room.heightMm),true)}</div></section><section class="card"><h2>Manuelle Zusatzangaben</h2>${field('underlayMm','UB – Unterlagsboden (cm)',asCentimetres(room.underlayMm),true)}${field('coldWater','KW – Kaltwasser',room.coldWater)}${field('warmWater','WW – Warmwasser',room.warmWater)}</section><section class="card"><h2>Kameraposition</h2>${field('f1Mm','F1 – Rohboden bis Mitte Kameralinse (cm)',asCentimetres(room.f1Mm),true)}${field('f4Mm','F4 – Seitliches Mass von der Rückwand (cm)',asCentimetres(room.f4Mm),true)}${field('f5Mm','F5 – Seitliches Mass von der Rückwand (cm)',asCentimetres(room.f5Mm),true)}</section><section class="card"><h2>Notizen zum Raum</h2><label for="room-note" class="sr-only">Notizen zum Raum</label><textarea id="room-note" name="note" maxlength="100000" rows="3">${escape(room.note)}</textarea></section></fieldset><section class="card"><h2>Messregeln</h2><ul class="measurement-rules"><li>Referenz bevorzugt Dusche-/Badewannenseite.</li><li>Bei schräger Referenzseite wird von der geraden Wand gemessen.</li><li>Aussparung direkt an Seitenwand: nur Grösse.</li><li>Freie Aussparung: Grösse plus Distanz.</li><li>Kritische Sanitärpunkte: Ziel besser als ±5 mm.</li></ul></section><p id="measurement-error" class="error" role="alert"></p><div class="editor-actions">${locked?'':'<button type="submit" class="primary-button">Änderungen speichern</button>'}<span id="saved-status" class="help-text">${locked?'Gespeicherte Werte · zur Änderung Bearbeiten wählen.':'Eingabe in Zentimetern. Speicherung intern in Millimetern.'}</span></div></form>`;
      const form = main.querySelector('#measurement-form');
      form.oninput = () => callbacks.dirty();
      form.onsubmit = event => {event.preventDefault(); callbacks.save(new FormData(form));};
    }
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
  main.querySelector('[data-edit]')?.addEventListener('click',callbacks.edit);
  main.querySelector('[data-cancel-edit]')?.addEventListener('click',callbacks.cancelEdit);
  main.querySelector('[data-backup]')?.addEventListener('click',callbacks.backup);
  main.querySelector('[data-help]')?.addEventListener('click',callbacks.help);
  main.querySelector('#export-incremental')?.addEventListener('click',callbacks.export);
  return false;
}
