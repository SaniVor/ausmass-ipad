export const SCHEMA = 2;
export const emptyWorkspace = () => ({ schemaVersion: SCHEMA, revision: 0, projects: [], lastBackupAt: null, exportHistory: [] });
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

export function validateWorkspace(input) {
  if (!input || ![1, SCHEMA].includes(input.schemaVersion) || !Array.isArray(input.projects) || input.projects.length > 500) {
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
  return {
    schemaVersion: SCHEMA,
    revision: Number.isSafeInteger(input.revision) && input.revision >= 0 ? input.revision : 0,
    lastBackupAt: input.lastBackupAt == null ? null : date(input.lastBackupAt),
    exportHistory: [...new Set(history)],
    projects: input.projects.map(project => {
      if (typeof project.name !== 'string' || !Array.isArray(project.rooms) || project.rooms.length > 5000) throw new Error('Ungültige Raumliste.');
      return {
        id: id(project.id), name: name(project.name),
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
            measurementSaved: typeof room.measurementSaved === 'boolean' ? room.measurementSaved : [room.widthMm, room.depthMm, room.heightMm].some(v => v != null) || !!room.note
          };
        })
      };
    })
  };
}

export function newRoom(roomName) {
  return { id: uid(), name: name(roomName), widthMm: null, depthMm: null, heightMm: null,
    note: '', photoIds: [], updatedAt: new Date().toISOString(), underlayMm: null, coldWater: '', warmWater: '',
    f1Mm: null, f4Mm: null, f5Mm: null, referenceLengthMm: null, referenceDescription: '', primaryPhotoId: null, secondaryPhotoId: null, measurementSaved: false };
}

export function calibrationStatus(room) {
  if (!room.primaryPhotoId || !room.secondaryPhotoId) return 'Noch nicht bereit: zweite THETA-Aufnahme fehlt.';
  if (!room.referenceLengthMm) return 'Noch nicht bereit: bekannte Referenzlänge fehlt.';
  return 'Messserie und Referenz erfasst. Die automatische Geometrie-Berechnung ist noch nicht enthalten.';
}

export function androidMeasurements(room, photoNames) {
  return { schemaVersion: 1, roomName: room.name, updatedAtEpochMs: Date.parse(room.updatedAt),
    photos: { primary: photoNames.get(room.primaryPhotoId) ?? null, secondary: photoNames.get(room.secondaryPhotoId) ?? null },
    manualDimensions: { rbMm: room.widthMm, rtMm: room.depthMm, rhMm: room.heightMm, source: 'MANUAL', uncertaintyMm: null },
    manualAdditions: { ubMm: room.underlayMm, kw: room.coldWater, ww: room.warmWater },
    calibration: { referenceLengthMm: room.referenceLengthMm, referenceDescription: room.referenceDescription, maxAllowedErrorMm: 5 },
    cameraPosition: { f1Mm: room.f1Mm, f4Mm: room.f4Mm, f5Mm: room.f5Mm },
    points: [], note: room.note };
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
      data: new Blob([data], { type: photo.type }), thumbnail: null, cameraPosition: validateCameraPosition(photo.cameraPosition), renamed: photo.renamed === true };
  });
  if (required.size) throw new Error('Die Sicherung enthält nicht alle Bilder.');
  return { workspace, photos };
}
