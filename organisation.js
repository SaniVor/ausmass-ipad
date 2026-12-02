import { uid } from './core.js';

export const detachedId = 'ausmass-bisherige-raeume';
export const trashId = 'ausmass-papierkorb';
export const isUserProject = project => project.id !== trashId && project.id !== detachedId;

export function systemProject(workspace, id) {
  let project = workspace.projects.find(entry => entry.id === id);
  if (!project) {
    project = { id, name: id === trashId ? 'Papierkorb' : 'Bisherige Räume', rooms: [] };
    workspace.projects.push(project);
  }
  return project;
}

function keepPhotos(room, photoIds) {
  room.photoIds = photoIds;
  const secondary = photoIds.includes(room.secondaryPhotoId) ? room.secondaryPhotoId : null;
  room.primaryPhotoId = photoIds.includes(room.primaryPhotoId) ? room.primaryPhotoId
    : (photoIds.find(id => id !== secondary) ?? photoIds[0] ?? null);
  room.secondaryPhotoId = secondary === room.primaryPhotoId ? null : secondary;
}

export function movePhotos(workspace, photoIds, destination) {
  const selected = new Set(photoIds);
  const sources = workspace.projects.filter(project => project.id !== destination.id)
    .flatMap(project => project.rooms.map(room => ({ project, room })));
  for (const { project, room } of sources) {
    const moving = room.photoIds.filter(id => selected.has(id));
    if (!moving.length) continue;
    if (moving.length === room.photoIds.length && destination.id !== trashId) {
      project.rooms = project.rooms.filter(entry => entry.id !== room.id);
      destination.rooms.push(room);
    } else {
      const copy = { ...room, id: uid() };
      keepPhotos(copy, moving);
      destination.rooms.push(copy);
      keepPhotos(room, room.photoIds.filter(id => !selected.has(id)));
    }
  }
  const trash = workspace.projects.find(project => project.id === trashId);
  if (trash) trash.rooms = trash.rooms.filter(room => room.photoIds.length);
}
