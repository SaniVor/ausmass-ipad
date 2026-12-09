export const SCHEMA = 3;
// Fassung: Datum des Baus · Cache-Nummer. Bei JEDER Änderung zusammen mit CACHE in sw.js hochzählen
// (Nummer = Nummer in 'ausmass-shell-vNN', Datum = Tag der Änderung).
export const BUILD = '09.12.2026 · 30';
export const emptyWorkspace = () => ({ schemaVersion: SCHEMA, revision: 0, projects: [], lastBackupAt: null, exportHistory: [], trashedPhotoIds: [], photoIndex: {}, photoMeasurements: {}, captureDrafts: {}, plans: [] });
export const uid = () => crypto.randomUUID();

export function dimension(value) {
  const text = String(value).trim();
  if (!text) return null;
  if (!/^\+?\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1 || Number(text) > 2147483647) {
    throw new Error('Bitte eine positive ganze Zahl in Millimetern eingeben.');
  }
  return Number(text);
}

export function name(value) {
  const text = String(value).trim();
  if (!text || text.length > 200) throw new Error('Bitte einen Namen mit 1 bis 200 Zeichen eingeben.');
  return text;
}

export function centimetres(value, allowZero = false) {
  const text = String(value).trim().replace(',', '.');
  if (!text) return null;
  if (!/^\d+(?:\.\d)?$/.test(text)) throw new Error('Bitte Zentimeter mit höchstens einer Nachkommastelle eingeben, z. B. 255 oder 211,3.');
  const mm = Math.round(Number(text) * 10);
  if (!Number.isSafeInteger(mm) || mm < (allowZero ? 0 : 1) || mm > 2147483647) throw new Error('Ungültiges Zentimetermass.');
  return mm;
}
export const asCentimetres = mm => mm == null ? '' : String(mm / 10).replace('.', ',');

// Projekt = Kunde + Objekt (ab Fassung 30, freiwillig): Kunde, Strasse und Nummer, PLZ, Ort und die genaue
// Zuordnung zum Server (Kundenordner › Objektordner). Ältere Projekte haben diese Felder nicht.
const folderPart = value => typeof value === 'string' && value.trim() && value.length <= 255 && !/[\\/]/.test(value) && value !== '.' && value !== '..';
export function projectAddress(project) {
  const result = {};
  for (const key of ['customer', 'street', 'zip', 'city']) {
    if (typeof project?.[key] === 'string' && project[key].trim()) result[key] = project[key].trim().slice(0, 200);
  }
  const path = project?.serverPath;
  if (path && folderPart(path.customer) && folderPart(path.object)) result.serverPath = { customer: path.customer, object: path.object };
  return result;
}
// Anzeigename «<Kunde> – <Strasse und Nummer>, <PLZ> <Ort>» (fehlende Teile weggelassen).
export function projectTitle({ customer = '', street = '', zip = '', city = '' }) {
  const place = [zip, city].map(part => part.trim()).filter(Boolean).join(' ');
  const address = [street.trim(), place].filter(Boolean).join(', ');
  return [customer.trim(), address].filter(Boolean).join(' – ');
}

export function validateWorkspace(input) {
  if (!input || ![1, 2, SCHEMA].includes(input.schemaVersion) || !Array.isArray(input.projects) || input.projects.length > 500) {
    throw new Error('Unbekanntes oder beschädigtes Sicherungsformat.');
  }
  const ids = new Set();
  const id = value => {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(value) || ids.has(value)) {
      throw new Error('Ungültige oder doppelte Kennung in der Sicherung.');
    }
    ids.add(value);
    return value;
  };
  const date = value => {
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('Ungültiges Datum.');
    return value;
  };
  const mm = (value, zero = false) => {
    if (value === null) return null;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < (zero ? 0 : 1) || value > 2147483647) {
      throw new Error('Ungültiges Millimetermass in der Sicherung.');
    }
    return value;
  };
  const text = value => {
    if (typeof value !== 'string' || value.length > 100000) throw new Error('Ungültige Zusatzangabe.');
    return value;
  };
  const history = input.exportHistory ?? [];
  if (!Array.isArray(history) || history.length > 100000 || history.some(x => typeof x !== 'string' || x.length > 1600)) throw new Error('Ungültiger Exportverlauf.');
  const result = {
    schemaVersion: SCHEMA,
    revision: Number.isSafeInteger(input.revision) && input.revision >= 0 ? input.revision : 0,
    lastBackupAt: input.lastBackupAt == null ? null : date(input.lastBackupAt),
    exportHistory: [...new Set(history)],
    projects: input.projects.map(project => {
      if (typeof project.name !== 'string' || !Array.isArray(project.rooms) || project.rooms.length > 5000) throw new Error('Ungültige Raumliste.');
      return {
        id: id(project.id), name: name(project.name), ...projectAddress(project),
        rooms: project.rooms.map(room => {
          if (typeof room.name !== 'string' || typeof room.note !== 'string' || room.note.length > 100000 || !Array.isArray(room.photoIds) || room.photoIds.length > 10000) {
            throw new Error('Ungültige Raumdaten.');
          }
          const photoIds = room.photoIds.map(id);
          const primaryPhotoId = room.primaryPhotoId ?? photoIds[0] ?? null;
          const secondaryPhotoId = room.secondaryPhotoId ?? null;
          if ((primaryPhotoId && !photoIds.includes(primaryPhotoId)) || (secondaryPhotoId && (!photoIds.includes(secondaryPhotoId) || primaryPhotoId === secondaryPhotoId))) throw new Error('Ungültige Aufnahmezuordnung.');
          return {
            id: id(room.id), name: name(room.name), widthMm: mm(room.widthMm),
            depthMm: mm(room.depthMm), heightMm: mm(room.heightMm), note: room.note,
            updatedAt: date(room.updatedAt), photoIds,
            underlayMm: mm(room.underlayMm ?? null, true), coldWater: text(room.coldWater ?? ''), warmWater: text(room.warmWater ?? ''),
            f1Mm: mm(room.f1Mm ?? null), f4Mm: mm(room.f4Mm ?? null, true), f5Mm: mm(room.f5Mm ?? null, true),
            referenceLengthMm: mm(room.referenceLengthMm ?? null), referenceDescription: text(room.referenceDescription ?? ''),
            primaryPhotoId, secondaryPhotoId,
            measurementSaved: typeof room.measurementSaved === 'boolean' ? room.measurementSaved : [room.widthMm, room.depthMm, room.heightMm].some(v => v != null) || !!room.note,
            // Zeitpunkt des Entwurfs für die nächste Aufnahme (Android: project_measurement_<Raum>_updatedAt).
            draftUpdatedAt: room.draftUpdatedAt == null ? null : date(room.draftUpdatedAt)
          };
        })
      };
    })
  };
  // Papierkorb wie Android: ein Merkmal am Foto, das Foto bleibt an seinem Ort.
  // Frühere Fassungen verschoben Fotos in ein Projekt «Papierkorb»; diese kommen unter «Bisherige Räume».
  const trashed = Array.isArray(input.trashedPhotoIds) ? input.trashedPhotoIds.filter(value => typeof value === 'string') : [];
  const oldTrash = result.projects.find(project => project.id === TRASH_ID);
  if (oldTrash) {
    let detached = result.projects.find(project => project.id === DETACHED_ID);
    if (!detached) { detached = { id: DETACHED_ID, name: 'Bisherige Räume', rooms: [] }; result.projects.push(detached); }
    for (const room of oldTrash.rooms) { detached.rooms.push(room); trashed.push(...room.photoIds); }
    result.projects = result.projects.filter(project => project !== oldTrash);
  }
  const photoIds = new Set(result.projects.flatMap(project => project.rooms.flatMap(room => room.photoIds)));
  result.trashedPhotoIds = [...new Set(trashed)].filter(id => photoIds.has(id));
  // Kurzangaben je Foto (Dateiname, Aufnahmezeit) für Galerie, Suche und Sortierung ohne das Original zu laden.
  const index = input.photoIndex && typeof input.photoIndex === 'object' ? input.photoIndex : {};
  result.photoIndex = {};
  for (const id of photoIds) {
    const entry = Object.prototype.hasOwnProperty.call(index, id) ? index[id] : null;
    result.photoIndex[id] = {
      name: typeof entry?.name === 'string' && entry.name.length <= 500 ? entry.name : null,
      capturedAt: typeof entry?.capturedAt === 'string' && Number.isFinite(Date.parse(entry.capturedAt)) ? entry.capturedAt : null
    };
  }
  // Messwerte je Foto wie Android MeasurementStore (Schlüssel = Foto).
  const measurements = input.photoMeasurements && typeof input.photoMeasurements === 'object' ? input.photoMeasurements : {};
  result.photoMeasurements = {};
  for (const [photoId, value] of Object.entries(measurements)) {
    if (!photoIds.has(photoId) || !value || typeof value !== 'object') continue;
    result.photoMeasurements[photoId] = cleanMeasurement(value, photoIds, photoId);
  }
  // Formularstand der letzten Aufnahme je Projekt bzw. ohne Projekt (Wunsch des Nutzers, nicht Android).
  const drafts = input.captureDrafts && typeof input.captureDrafts === 'object' ? input.captureDrafts : {};
  const projectIds = new Set(result.projects.map(project => project.id));
  result.captureDrafts = {};
  for (const [key, value] of Object.entries(drafts)) {
    if ((key !== NEUTRAL_DRAFT && !projectIds.has(key)) || !Array.isArray(value?.fields) || value.fields.length !== 11) continue;
    result.captureDrafts[key] = { roomName: shortText(value.roomName, 200), fields: value.fields.map(field => shortText(field, 200)) };
  }
  // PDF-Pläne je Projekt (iPad-Zusatz): nur Kurzangaben; Bytes und Notizen liegen in eigenen Datenbank-Ablagen.
  const planIds = new Set();
  result.plans = (Array.isArray(input.plans) ? input.plans : []).filter(plan => plan && typeof plan === 'object'
    && typeof plan.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(plan.id) && !planIds.has(plan.id) && planIds.add(plan.id)
    && projectIds.has(plan.projectId) && plan.projectId !== DETACHED_ID).map(plan => ({
    id: plan.id, projectId: plan.projectId,
    name: shortText(plan.name, 200).trim() || 'Plan', floor: shortText(plan.floor, 60).trim(),
    pages: Number.isSafeInteger(plan.pages) && plan.pages > 0 ? plan.pages : 1,
    size: Number.isSafeInteger(plan.size) && plan.size >= 0 ? plan.size : 0,
    addedAt: validDate(plan.addedAt) ?? new Date(0).toISOString()
  }));
  return result;
}
export const NEUTRAL_DRAFT = 'ohne-projekt';

const anyMm = value => Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
const shortText = (value, limit = 100000) => typeof value === 'string' ? value.slice(0, limit) : '';
export const MEASUREMENT_LENGTHS = ['widthMm', 'depthMm', 'heightMm', 'underlayMm', 'referenceLengthMm', 'f1Mm', 'f4Mm', 'f5Mm'];
export const MEASUREMENT_TEXTS = ['coldWater', 'warmWater', 'referenceDescription'];

export function cleanMeasurement(value, photoIds, ownId) {
  const result = { roomName: shortText(value.roomName, 200) };
  for (const key of MEASUREMENT_LENGTHS) result[key] = anyMm(value[key]);
  for (const key of MEASUREMENT_TEXTS) result[key] = shortText(value[key]);
  result.note = shortText(value.note);
  result.maxAllowedErrorMm = Number.isInteger(value.maxAllowedErrorMm) ? value.maxAllowedErrorMm : 5;
  result.secondaryPhotoId = typeof value.secondaryPhotoId === 'string' && photoIds.has(value.secondaryPhotoId) && value.secondaryPhotoId !== ownId ? value.secondaryPhotoId : null;
  result.updatedAt = validDate(value.updatedAt);
  return result;
}

export const hasCameraValues = m => m?.f1Mm != null || m?.f4Mm != null || m?.f5Mm != null;

// Android MeasurementDataExporter.export: messdaten.json nur, wenn etwas erfasst ist.
export const hasMeasurementValues = m => !!m && (m.widthMm != null || m.depthMm != null || m.heightMm != null || m.underlayMm != null
  || !!m.coldWater?.trim() || !!m.warmWater?.trim() || m.referenceLengthMm != null || !!m.referenceDescription?.trim()
  || !!m.secondaryPhotoId || hasCameraValues(m));

// Überführung aus Fassungen vor Schema 3 (Messwerte je Raum): Raumwerte an jedes Foto des Raums,
// Kameraposition vom Foto selbst (früher im Bilddatensatz), Raumwerte bleiben als Entwurf erhalten.
export function migratePhotoMeasurements(workspace, cameraPositions) {
  const photoIds = new Set(Object.keys(workspace.photoIndex));
  for (const project of workspace.projects) {
    for (const room of project.rooms) {
      const roomValues = Object.fromEntries([...MEASUREMENT_LENGTHS, ...MEASUREMENT_TEXTS].map(key => [key, room[key]]));
      const roomHasValues = room.measurementSaved || hasMeasurementValues(roomValues) || !!room.note.trim();
      if (room.draftUpdatedAt == null && roomHasValues) room.draftUpdatedAt = room.updatedAt;
      for (const photoId of room.photoIds) {
        if (workspace.photoMeasurements[photoId]) continue;
        const camera = cameraPositions.get(photoId);
        const measurement = cleanMeasurement({ ...roomValues, roomName: room.name, note: room.note,
          f1Mm: camera && hasCameraValues(camera) ? camera.f1Mm : room.f1Mm,
          f4Mm: camera && hasCameraValues(camera) ? camera.f4Mm : room.f4Mm,
          f5Mm: camera && hasCameraValues(camera) ? camera.f5Mm : room.f5Mm,
          secondaryPhotoId: photoId === room.primaryPhotoId ? room.secondaryPhotoId : null,
          updatedAt: room.measurementSaved ? room.updatedAt : null }, photoIds, photoId);
        if (roomHasValues || hasCameraValues(measurement)) workspace.photoMeasurements[photoId] = measurement;
      }
    }
  }
  workspace.schemaVersion = SCHEMA;
  return workspace;
}
const TRASH_ID = 'ausmass-papierkorb', DETACHED_ID = 'ausmass-bisherige-raeume';
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;

export function newRoom(roomName) {
  return { id: uid(), name: name(roomName), widthMm: null, depthMm: null, heightMm: null,
    note: '', photoIds: [], updatedAt: new Date().toISOString(), underlayMm: null, coldWater: '', warmWater: '',
    f1Mm: null, f4Mm: null, f5Mm: null, referenceLengthMm: null, referenceDescription: '', primaryPhotoId: null, secondaryPhotoId: null, measurementSaved: false };
}

// ---------- Export wie Android (MeasurementDataExporter.kt, OriginalPhotoExporter.kt, ProjectStore.kt) ----------

export const emptyMeasurement = () => cleanMeasurement({}, new Set(), '');


const withoutExtension = fileName => { const dot = fileName.lastIndexOf('.'); return dot >= 0 ? fileName.slice(0, dot) : fileName; };
const cameraOf = m => ({ f1Mm: m.f1Mm ?? null, f4Mm: m.f4Mm ?? null, f5Mm: m.f5Mm ?? null });

export function measurementJson(photoName, secondaryName, roomName, m) {
  const json = { schemaVersion: 1, roomName, updatedAtEpochMs: m.updatedAt ? Date.parse(m.updatedAt) : 0,
    photos: { primary: photoName, secondary: secondaryName ?? null },
    manualDimensions: { rbMm: m.widthMm, rtMm: m.depthMm, rhMm: m.heightMm, source: 'MANUAL', uncertaintyMm: null },
    manualAdditions: { ubMm: m.underlayMm, kw: m.coldWater, ww: m.warmWater },
    calibration: { referenceLengthMm: m.referenceLengthMm, referenceDescription: m.referenceDescription, maxAllowedErrorMm: m.maxAllowedErrorMm } };
  if (hasCameraValues(m)) json.cameraPosition = cameraOf(m);
  json.points = [];
  // Notizen aus früheren iPad-Fassungen werden weiter mitgeführt (Android kennt kein Notizfeld).
  if (m.note?.trim()) json.note = m.note;
  return json;
}

export const cameraJson = (photoName, roomName, m) => ({ schemaVersion: 1, photo: photoName, roomName, cameraPosition: cameraOf(m) });

// Ordnername für Projekt bzw. Raum (Wunsch des Nutzers, abweichend von Android): unzulässige Zeichen → «_»,
// Leerzeichen und Punkte am Anfang und Ende entfernen, höchstens 100 Zeichen, leer → «_». Die Namen in der App bleiben.
export function folderName(value) {
  const clean = text => text.replace(/^[\s.]+|[\s.]+$/g, '');
  const cleaned = clean(String(value).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' '));
  return clean(cleaned.slice(0, 100)) || '_';
}
export const NO_PROJECT_FOLDER = 'Ohne Projekt';

// Eindeutige Ordnernamen in Anlagereihenfolge: Doppelte (ohne Gross-/Kleinschreibung) erhalten « (2)», « (3)» …
function uniqueFolders(entries, reserved = []) {
  const used = new Set(reserved.map(entry => entry.toLowerCase())), result = new Map();
  for (const [key, label] of entries) {
    const base = folderName(label);
    let folder = base;
    for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${base} (${n})`;
    used.add(folder.toLowerCase());
    result.set(key, folder);
  }
  return result;
}

// Projektordner «<Projekt>» (eindeutig; «Ohne Projekt» und «Diagnose» sind reserviert).
function projectFolderMap(workspace) {
  const userProjects = workspace.projects.filter(project => project.id !== DETACHED_ID && project.id !== TRASH_ID);
  const projectFolders = uniqueFolders(userProjects.map(project => [project.id, project.name]), [NO_PROJECT_FOLDER, DIAGNOSE_FOLDER]);
  projectFolders.set(DETACHED_ID, NO_PROJECT_FOLDER);
  return projectFolders;
}
// Projektordner je Projekt-Kennung (für die Weiterleitung in Kundenordner).
export const projectFolderNames = workspace => projectFolderMap(workspace);
export const PLAN_FOLDER = 'PDF';
// Diagnoseprotokolle (nur auf Wunsch) unter «Ausmass/Diagnose»; ein Projekt «Diagnose» erhält « (2)».
export const DIAGNOSE_FOLDER = 'Diagnose';

// Zielordner aller Räume: «Ausmass/<Projekt>/<Raum>»; Räume ohne Projekt unter «Ausmass/Ohne Projekt/<Raum>».
// Der Ordnername «PDF» ist für die Pläne reserviert (ein Raum «PDF» erhält « (2)»).
export function exportFolders(workspace) {
  const projectFolders = projectFolderMap(workspace);
  const rooms = new Map();
  for (const project of workspace.projects) {
    if (!projectFolders.has(project.id)) continue;
    const roomFolders = uniqueFolders(project.rooms.map(room => [room.id, room.name]), project.id === DETACHED_ID ? [] : [PLAN_FOLDER]);
    for (const room of project.rooms) rooms.set(room.id, `Ausmass/${projectFolders.get(project.id)}/${roomFolders.get(room.id)}`);
  }
  return rooms;
}

// PDF-Pläne: «Ausmass/<Projekt>/PDF/<Geschoss> – <Name>.pdf» und «…-notiert.pdf» (eindeutig je Projekt).
export function planExportPaths(workspace) {
  const projectFolders = projectFolderMap(workspace), result = new Map();
  for (const [projectId, folder] of projectFolders) {
    const plans = (workspace.plans ?? []).filter(plan => plan.projectId === projectId);
    const names = uniqueFolders(plans.map(plan => [plan.id, plan.floor ? `${plan.floor} – ${plan.name}` : plan.name]));
    for (const plan of plans) {
      const base = `Ausmass/${folder}/${PLAN_FOLDER}/${names.get(plan.id)}`;
      result.set(plan.id, { original: `${base}.pdf`, annotated: `${base}-notiert.pdf`, fileName: `${names.get(plan.id)}.pdf`, annotatedName: `${names.get(plan.id)}-notiert.pdf` });
    }
  }
  return result;
}

// Lage eines Fotos für den Export (Pfade relativ zum Raumordner wie bei Android).
export function exportPlace(workspace, photoId, folders = exportFolders(workspace)) {
  for (const project of workspace.projects) {
    const room = project.rooms.find(entry => entry.photoIds.includes(photoId));
    if (!room || !folders.has(room.id)) continue;
    const legacy = project.id === DETACHED_ID, folder = folders.get(room.id);
    // Dateinamen importierter Bilder ebenfalls bereinigen (Android-Namen theta_<ms>.jpg bleiben unverändert).
    const nameOf = id => (workspace.photoIndex[id]?.name || `${id}.jpg`).replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '_');
    // Fotos im selben Raumordner mit gleichem Dateinamen (z. B. zurückgesetzter Kamerazähler) erhalten die Kennung angehängt.
    const clash = room.photoIds.some(id => id !== photoId && nameOf(id).toLowerCase() === nameOf(photoId).toLowerCase());
    const photoName = clash ? `${withoutExtension(nameOf(photoId))}_${photoId.slice(0, 8)}${nameOf(photoId).slice(withoutExtension(nameOf(photoId)).length)}` : nameOf(photoId);
    const stored = workspace.photoMeasurements[photoId] ?? emptyMeasurement();
    const roomName = !legacy || !stored.roomName.trim() ? room.name : stored.roomName;
    return { project, room, legacy, folder, photoName, measurement: stored, roomName,
      original: `${folder}/Originale/${photoName}`,
      camera: `${folder}/${withoutExtension(photoName)}-kameraposition.json`,
      data: `${folder}/messdaten.json` };
  }
  return null;
}

export const secondaryName = (workspace, m, folders) => m.secondaryPhotoId ? exportPlace(workspace, m.secondaryPhotoId, folders)?.photoName ?? null : null;

// Wie Android exportAllExistingData: Originale (ohne Papierkorb), kameraposition.json je Foto mit Werten,
// messdaten.json ohne Projekt je Foto (letztes gewinnt), im Projekt die jüngsten Messdaten je Raumordner.
export function planExport(workspace, newestFirst) {
  const trashed = new Set(workspace.trashedPhotoIds), originals = [], files = new Map(), latest = new Map();
  const folders = exportFolders(workspace);
  for (const photoId of newestFirst) {
    const place = exportPlace(workspace, photoId, folders);
    if (!place) continue;
    const m = place.measurement;
    if (!trashed.has(photoId)) originals.push({ photoId, path: place.original });
    if (hasCameraValues(m)) files.set(place.camera, cameraJson(place.photoName, place.roomName, m));
    if (place.legacy) {
      if (hasMeasurementValues(m)) files.set(place.data, measurementJson(place.photoName, secondaryName(workspace, m, folders), place.roomName, m));
    } else {
      const time = m.updatedAt ? Date.parse(m.updatedAt) : 0, previous = latest.get(place.folder);
      if (!previous || time > previous.time) latest.set(place.folder, { place, time });
    }
  }
  for (const { place } of latest.values()) {
    const m = place.measurement;
    if (hasMeasurementValues(m)) files.set(place.data, measurementJson(place.photoName, secondaryName(workspace, m, folders), place.roomName, m));
  }
  return { originals, files };
}

export function roomIn(workspace, roomId) {
  return workspace.projects.flatMap(project => project.rooms).find(room => room.id === roomId);
}

export function validateCameraPosition(position) {
  const keys = ['f1Mm', 'f4Mm', 'f5Mm'];
  return Object.fromEntries(keys.map((key, index) => {
    const value = position?.[key] ?? null;
    if (value !== null && (!Number.isInteger(value) || value < (index === 0 ? 1 : 0) || value > 2147483647)) {
      throw new Error('Ungültiges Kameramass.');
    }
    return [key, value];
  }));
}

export function validateBackup(manifest, files) {
  if (manifest?.application !== 'Ausmass Web' || manifest.version !== 1 || !Array.isArray(manifest.photos)) {
    throw new Error('Bitte eine vollständige Ausmass-Web-Sicherung auswählen.');
  }
  const workspace = validateWorkspace(manifest.workspace);
  const required = new Set(workspace.projects.flatMap(p => p.rooms.flatMap(r => r.photoIds)));
  const photos = manifest.photos.map(photo => {
    if (!required.delete(photo.id) || typeof photo.name !== 'string' || photo.name.length > 500 ||
        typeof photo.type !== 'string' || photo.type.length > 200 ||
        !Number.isSafeInteger(photo.size) || photo.size < 1) throw new Error('Ungültiges Bildverzeichnis.');
    const data = files.get(`photos/${photo.id}`);
    if (!data || data.length !== photo.size) throw new Error('Ein Originalbild in der Sicherung fehlt oder ist beschädigt.');
    return { id: photo.id, name: photo.name, type: photo.type, size: photo.size,
      data: new Blob([data], { type: photo.type }), thumbnail: null, cameraPosition: validateCameraPosition(photo.cameraPosition), renamed: photo.renamed === true,
      capturedAt: validDate(photo.capturedAt) };
  });
  if (required.size) throw new Error('Die Sicherung enthält nicht alle Bilder.');
  // Ältere Sicherungen ohne Kurzangaben: aus dem Bildverzeichnis ergänzen.
  for (const photo of photos) {
    const entry = workspace.photoIndex[photo.id];
    if (entry && !entry.name) entry.name = photo.name;
    if (entry && !entry.capturedAt) entry.capturedAt = photo.capturedAt;
  }
  // Sicherungen vor Schema 3: dieselbe Überführung wie beim ersten Start.
  if (manifest.workspace.schemaVersion < SCHEMA) {
    migratePhotoMeasurements(workspace, new Map(photos.map(photo => [photo.id, photo.cameraPosition])));
  }
  // PDF-Pläne und Notizen (ältere Sicherungen haben keine).
  const plans = workspace.plans.map(plan => {
    const data = files.get(`plans/${plan.id}`);
    if (!data || (plan.size && data.length !== plan.size)) throw new Error('Ein PDF-Plan in der Sicherung fehlt oder ist beschädigt.');
    return { id: plan.id, data: data.slice().buffer };
  });
  const notes = workspace.plans.flatMap(plan => {
    const data = files.get(`notes/${plan.id}`);
    if (!data) return [];
    return [cleanNotes(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)), plan.id)];
  });
  return { workspace, photos, plans, notes };
}

// Notizen eines Plans prüfen: Striche (Farbe, Stärke, Punkte) und Texte in PDF-Seitenkoordinaten.
export function cleanNotes(value, id) {
  const number = n => typeof n === 'number' && Number.isFinite(n) ? n : 0;
  const color = c => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : '#d32f2f';
  const pages = {};
  for (const [key, page] of Object.entries(value?.pages ?? {})) {
    if (!/^\d{1,5}$/.test(key) || !page || typeof page !== 'object') continue;
    pages[key] = {
      strokes: (Array.isArray(page.strokes) ? page.strokes : []).filter(s => Array.isArray(s?.points) && s.points.length >= 2).map(s => ({
        id: shortText(s.id, 80) || uid(), color: color(s.color), width: Math.max(0.05, number(s.width)), points: s.points.slice(0, 200000).map(number) })),
      texts: (Array.isArray(page.texts) ? page.texts : []).filter(t => typeof t?.text === 'string' && t.text.trim()).map(t => ({
        id: shortText(t.id, 80) || uid(), x: number(t.x), y: number(t.y), text: t.text.slice(0, 500), color: color(t.color), size: Math.max(1, number(t.size)) })),
      // Raum-Marken (Name wie Raumnamen höchstens 200 Zeichen); ältere Notizen haben keine.
      rooms: (Array.isArray(page.rooms) ? page.rooms : []).filter(r => typeof r?.name === 'string' && r.name.trim()).map(r => ({
        id: shortText(r.id, 80) || uid(), x: number(r.x), y: number(r.y), name: r.name.trim().slice(0, 200) }))
    };
  }
  return { id, pages, updatedAt: validDate(value?.updatedAt) ?? new Date().toISOString() };
}
