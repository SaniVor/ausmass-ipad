import { SCHEMA, emptyWorkspace, validateWorkspace, validateCameraPosition, migratePhotoMeasurements } from './core.js';
const revisions = new WeakMap();

export function openDatabase() {
  return new Promise((resolve, reject) => {
    // Version 2: zusätzliche Ablagen für PDF-Pläne (Bytes) und deren Notizen; vorhandene Daten bleiben.
    const request = indexedDB.open('ausmass-web', 2);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore('state');
        db.createObjectStore('photos', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('plans')) db.createObjectStore('plans', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Bitte andere Ausmass-Fenster schliessen und erneut öffnen.'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

export function transact(db, stores, mode, operation) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    let result, failure;
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = event => { failure = event.target?.error || transaction.error; };
    transaction.onabort = () => reject(failure || transaction.error || new Error('Speichern wurde abgebrochen.'));
    try { result = operation(transaction); }
    catch (error) { transaction.abort(); reject(error); }
  });
}

export async function loadWorkspace(db) {
  let request;
  await transact(db, ['state'], 'readonly', tx => { request = tx.objectStore('state').get('workspace'); });
  const raw = request.result;
  let workspace = raw == null ? emptyWorkspace() : validateWorkspace(raw);
  revisions.set(db, workspace.revision);
  // Einmalige, verlustfreie Überführung auf Messwerte je Foto (Schema 3).
  if (raw != null && raw.schemaVersion < SCHEMA) {
    migratePhotoMeasurements(workspace, await readCameraPositions(db));
    workspace = await writeWorkspace(db, workspace);
  }
  return workspace;
}

// Kameraposition aus den Bilddatensätzen früherer Fassungen (nur für die Überführung).
function readCameraPositions(db) {
  return new Promise((resolve, reject) => {
    const positions = new Map();
    const request = db.transaction('photos').objectStore('photos').openCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(positions); return; }
      try { positions.set(cursor.value.id, validateCameraPosition(cursor.value.cameraPosition)); } catch { /* ungültige Werte überspringen */ }
      cursor.continue();
    };
  });
}

// extra (PDF-Pläne): { plans: [{id, data}], notes: [{id, pages, updatedAt}], removePlans: [id] } im selben Schreibvorgang.
export async function writeWorkspace(db, workspace, photos = [], replace = false, removeIds = [], extra = {}) {
  const checked = validateWorkspace(workspace);
  // WebKit ephemeral/private sessions cannot persist Blob/File objects in IDB.
  // Store their exact bytes; materialise files only for display, sharing and backups.
  const prepared = await Promise.all(photos.map(async photo => ({ ...photo,
    data: await photo.data.arrayBuffer(),
    thumbnail: photo.thumbnail ? await photo.thumbnail.arrayBuffer() : null
  })));
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['state', 'photos', 'plans', 'notes'], 'readwrite');
    let failure;
    tx.oncomplete = resolve;
    tx.onerror = event => { failure = failure || event.target?.error || tx.error; };
    tx.onabort = () => reject(failure || tx.error || new Error('Speichern wurde abgebrochen.'));
    const request = tx.objectStore('state').get('workspace');
    request.onsuccess = () => {
      try {
        if ((request.result?.revision || 0) !== revisions.get(db)) {
          throw new Error('Eine andere Ausmass-Sitzung hat Daten geändert. Bitte diese Seite neu laden, bevor du weiter speicherst.');
        }
        checked.revision = (request.result?.revision || 0) + 1;
        if (replace) { tx.objectStore('photos').clear(); tx.objectStore('plans').clear(); tx.objectStore('notes').clear(); }
        for (const id of removeIds) tx.objectStore('photos').delete(id);
        for (const photo of prepared) tx.objectStore('photos').put(photo);
        for (const id of extra.removePlans ?? []) { tx.objectStore('plans').delete(id); tx.objectStore('notes').delete(id); }
        for (const plan of extra.plans ?? []) tx.objectStore('plans').put(plan);
        for (const note of extra.notes ?? []) tx.objectStore('notes').put(note);
        tx.objectStore('state').put(checked, 'workspace');
      } catch (error) { failure = error; tx.abort(); }
    };
  });
  revisions.set(db, checked.revision);
  return checked;
}

// PDF-Bytes eines Plans (unverändertes Original).
export async function getPlanData(db, id) {
  let request;
  await transact(db, ['plans'], 'readonly', tx => { request = tx.objectStore('plans').get(id); });
  if (!request.result) throw new Error('Ein gespeicherter Plan fehlt. Bitte eine Sicherung wiederherstellen.');
  const data = request.result.data;
  return data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data);
}

// Notizen eines Plans: { id, pages: { [Seite]: { strokes, texts } }, updatedAt } oder null.
export async function getNotes(db, id) {
  let request;
  await transact(db, ['notes'], 'readonly', tx => { request = tx.objectStore('notes').get(id); });
  return request.result ?? null;
}

export function putNotes(db, notes) {
  return transact(db, ['notes'], 'readwrite', tx => { tx.objectStore('notes').put(notes); });
}

// Verkleinertes Foto (JPEG, ca. 4000 px breit) für das notierte PDF: im Bilddatensatz zwischengespeichert,
// verschwindet mit dem Foto, gehört nicht in die Sicherung.
export async function getExportPreview(db, id) {
  let request;
  await transact(db, ['photos'], 'readonly', tx => { request = tx.objectStore('photos').get(id); });
  const data = request.result?.exportPreview;
  return data ? new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data) : null;
}

export async function putExportPreview(db, id, bytes) {
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  await transact(db, ['photos'], 'readwrite', tx => {
    const store = tx.objectStore('photos'), request = store.get(id);
    request.onsuccess = () => { if (request.result) store.put({ ...request.result, exportPreview: data }); };
  });
}

export async function getPhoto(db, id) {
  let request;
  await transact(db, ['photos'], 'readonly', tx => { request = tx.objectStore('photos').get(id); });
  if (!request.result) throw new Error('Ein gespeichertes Bild fehlt. Bitte eine Sicherung wiederherstellen.');
  const photo = request.result;
  return { ...photo,
    data: photo.data instanceof Blob ? photo.data : new Blob([photo.data], { type: photo.type }),
    thumbnail: photo.thumbnail instanceof Blob ? photo.thumbnail : photo.thumbnail ? new Blob([photo.thumbnail], { type: 'image/jpeg' }) : null
  };
}
