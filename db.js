import { SCHEMA, emptyWorkspace, validateWorkspace, validateCameraPosition, migratePhotoMeasurements } from './core.js';
const revisions = new WeakMap();

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ausmass-web', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('state');
      request.result.createObjectStore('photos', { keyPath: 'id' });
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

export async function writeWorkspace(db, workspace, photos = [], replace = false, removeIds = []) {
  const checked = validateWorkspace(workspace);
  // WebKit ephemeral/private sessions cannot persist Blob/File objects in IDB.
  // Store their exact bytes; materialise files only for display, sharing and backups.
  const prepared = await Promise.all(photos.map(async photo => ({ ...photo,
    data: await photo.data.arrayBuffer(),
    thumbnail: photo.thumbnail ? await photo.thumbnail.arrayBuffer() : null
  })));
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['state', 'photos'], 'readwrite');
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
        if (replace) tx.objectStore('photos').clear();
        for (const id of removeIds) tx.objectStore('photos').delete(id);
        for (const photo of prepared) tx.objectStore('photos').put(photo);
        tx.objectStore('state').put(checked, 'workspace');
      } catch (error) { failure = error; tx.abort(); }
    };
  });
  revisions.set(db, checked.revision);
  return checked;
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
