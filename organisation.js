import { newRoom } from './core.js';

export const detachedId = 'ausmass-bisherige-raeume';
export const trashId = 'ausmass-papierkorb';
export const isUserProject = project => project.id !== trashId && project.id !== detachedId;
export const sameName = (a, b) => String(a).trim().toLocaleLowerCase('de-CH') === String(b).trim().toLocaleLowerCase('de-CH');

export function systemProject(workspace, id) {
  let project = workspace.projects.find(entry => entry.id === id);
  if (!project) {
    project = { id, name: id === trashId ? 'Papierkorb' : 'Bisherige Räume', rooms: [] };
    workspace.projects.push(project);
  }
  return project;
}

export function locatePhoto(workspace, photoId) {
  for (const project of workspace.projects) {
    for (const room of project.rooms) if (room.photoIds.includes(photoId)) return { project, room };
  }
  return null;
}

// Messserie eines Raums gültig halten, wenn Fotos den Raum verlassen.
export function keepSeries(room) {
  const secondary = room.photoIds.includes(room.secondaryPhotoId) ? room.secondaryPhotoId : null;
  room.primaryPhotoId = room.photoIds.includes(room.primaryPhotoId) ? room.primaryPhotoId
    : (room.photoIds.find(id => id !== secondary) ?? room.photoIds[0] ?? null);
  room.secondaryPhotoId = secondary === room.primaryPhotoId ? null : secondary;
}

function takePhoto(workspace, photoId) {
  const found = locatePhoto(workspace, photoId);
  if (!found) throw new Error('Das Foto wurde nicht gefunden.');
  found.room.photoIds = found.room.photoIds.filter(id => id !== photoId);
  keepSeries(found.room);
  return found;
}

// Neuer, leerer Raum: die Messdaten gehören dem Foto und wandern mit ihm (Android: Messdaten je Foto).
function roomLike(source, roomName) {
  return newRoom(roomName);
}

function place(room, photoId) {
  room.photoIds.push(photoId);
  keepSeries(room);
  room.updatedAt = new Date().toISOString();
}

// Räume ohne Projekt gibt es wie in Android nur, solange sie Fotos haben.
export function pruneDetached(workspace) {
  const detached = workspace.projects.find(project => project.id === detachedId);
  if (detached) detached.rooms = detached.rooms.filter(room => room.photoIds.length);
}

// Android assignPhotosByName: jedes Foto in den Projektraum mit seinem Raumnamen (ggf. neu angelegt).
export function assignPhotosByName(workspace, photoIds, projectId) {
  const project = workspace.projects.find(entry => entry.id === projectId);
  if (!project || !isUserProject(project)) throw new Error('Das Projekt wurde nicht gefunden.');
  for (const photoId of photoIds) {
    const current = locatePhoto(workspace, photoId);
    if (!current) throw new Error('Das Foto wurde nicht gefunden.');
    if (current.project.id === project.id) continue;
    let room = project.rooms.find(entry => sameName(entry.name, current.room.name));
    if (!room) { room = roomLike(current.room, current.room.name); project.rooms.push(room); }
    takePhoto(workspace, photoId);
    place(room, photoId);
  }
  pruneDetached(workspace);
}

// Foto ohne Projekt unter dem angegebenen Raumnamen führen (Android: detachPhoto / updateDetachedName).
export function movePhotoToLegacyName(workspace, photoId, roomName) {
  const current = locatePhoto(workspace, photoId);
  if (!current) throw new Error('Das Foto wurde nicht gefunden.');
  const detached = systemProject(workspace, detachedId);
  let room = detached.rooms.find(entry => entry.name === roomName && entry !== current.room);
  if (current.project.id === detachedId && current.room.photoIds.length === 1 && !room) {
    current.room.name = roomName;
    return;
  }
  if (!room) { room = roomLike(current.room, roomName); detached.rooms.push(room); }
  takePhoto(workspace, photoId);
  place(room, photoId);
  pruneDetached(workspace);
}

// Endgültig löschen: Foto aus Raum, Papierkorb und Kurzangaben entfernen.
export function forgetPhoto(workspace, photoId) {
  takePhoto(workspace, photoId);
  workspace.trashedPhotoIds = workspace.trashedPhotoIds.filter(id => id !== photoId);
  delete workspace.photoIndex[photoId];
  delete workspace.photoMeasurements[photoId];
  for (const measurement of Object.values(workspace.photoMeasurements)) {
    if (measurement.secondaryPhotoId === photoId) measurement.secondaryPhotoId = null;
  }
  pruneDetached(workspace);
}
