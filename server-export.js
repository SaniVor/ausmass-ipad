// Export in den Kundenordner auf dem Büro-Server (iPad-Hülle ab Fassung 29).
// Je Projekt: von Hand verknüpfter Ordner, sonst ein gleichnamiger Objektordner im Kundenstamm, sonst der Standardort
// «Ausmass/<Projekt>/…» im Dokumente-Ordner der App. Im Kundenstamm wird nie ein Ordner angelegt.
// Einstellungen bleiben auf diesem Gerät (nicht in Sicherung oder Export).
import { serverFolders, directExport } from './theta.js';
import { folderName, NO_PROJECT_FOLDER } from './core.js';

const SUB_KEY = 'ausmass-kundenordner-unterordner', DEFAULT_SUB = 'Elemente/Ausmass';
export const STANDARD = Object.freeze({ kind: 'standard', id: 'standard', label: 'Standardort auf dem iPad' });

// Kennt die Hülle die Ordner-Befehle? (einmalig geprüft; ältere Hüllen antworten «Unbekannter Befehl.»)
let supported = null;
export function folderSupport() {
  if (!supported) {
    supported = !serverFolders || !directExport ? Promise.resolve(false)
      : serverFolders.info('root').then(() => true, error => !/Unbekannter Befehl/.test(String(error?.message ?? error)));
  }
  return supported;
}

// Unterordner im Objektordner, intern mit «/» («\» wird angenommen); '' = direkt im Objektordner.
export function subfolder() {
  try { const value = localStorage.getItem(SUB_KEY); return value == null ? DEFAULT_SUB : value; } catch { return DEFAULT_SUB; }
}
export function normalizeSubfolder(input) {
  const text = String(input ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!text) return '';
  const parts = text.split('/');
  if (parts.length > 6 || parts.some(part => !part || part === '.' || part === '..' || folderName(part) !== part)) return null;
  return parts.join('/');
}
export function saveSubfolder(value) {
  try { localStorage.setItem(SUB_KEY, value); } catch { /* unkritisch */ }
  invalidateTargets();
}
export const subfolderText = value => value.replace(/\//g, '\\');

const sameFolder = name => String(name).trim().replace(/\s+/g, ' ').toLocaleLowerCase('de-CH');
async function info(key) {
  try { return await serverFolders.info(key); } catch { return { set: false, name: '', reachable: false }; }
}

// Kundenstamm und dessen Ordnerliste kurz zwischenspeichern (Server können langsam sein).
let cache = null;
export function invalidateTargets() { cache = null; }
async function freshCache() {
  if (cache && Date.now() - cache.at < 60000) return cache;
  const root = await info('root');
  let listing = null;
  if (root.set && root.reachable) {
    try { listing = (await serverFolders.list('root')).names ?? []; } catch { listing = null; }
  }
  cache = { at: Date.now(), root, listing, projects: new Map() };
  return cache;
}
export async function rootState() {
  if (!(await folderSupport())) return null;
  const { root, listing } = await freshCache();
  return { ...root, folders: listing };
}

// Ziel eines Projekts (bei jedem Exportlauf frisch, höchstens eine Minute zwischengespeichert).
export async function projectTarget(project) {
  if (!project || !(await folderSupport())) return STANDARD;
  const state = await freshCache();
  if (state.projects.has(project.id)) return state.projects.get(project.id);
  const sub = subfolder(), linked = await info(`project.${project.id}`);
  let target;
  if (linked.set && linked.reachable) {
    target = { kind: 'project', key: `project.${project.id}`, base: sub, id: `project.${project.id}:${sub}`, folder: linked.name, label: `Kundenordner «${linked.name}»` };
  } else if (state.root.set && state.root.reachable && state.listing) {
    const matches = state.listing.filter(name => sameFolder(name) === sameFolder(project.name));
    target = matches.length === 1
      ? { kind: 'root', key: 'root', base: [matches[0], sub].filter(Boolean).join('/'), id: `root:${matches[0]}:${sub}`, folder: matches[0], label: `Kundenordner «${matches[0]}»` }
      : { ...STANDARD, missing: !linked.set, unreachable: linked.set };
  } else {
    target = { ...STANDARD, unreachable: linked.set || state.root.set };
  }
  state.projects.set(project.id, target);
  return target;
}

// Weiterleitung für einen Lauf: «Ausmass/<Projektordner>/<Rest>» → Ziel des Projekts (Rest bleibt gleich aufgebaut).
// folders: Projekt-Kennung → Projektordner (core.projectFolderNames).
export async function makeRouter(projects, folders) {
  const byFolder = new Map(), failed = new Set();
  for (const project of projects) {
    const folder = folders.get(project.id);
    if (!folder || folder === NO_PROJECT_FOLDER) continue;
    byFolder.set(folder, { project, target: await projectTarget(project) });
  }
  return {
    byFolder,
    resolve(path) {
      const match = /^Ausmass\/([^/]+)\/(.+)$/.exec(path);
      const entry = match && byFolder.get(match[1]);
      if (!entry || entry.target.kind === 'standard' || failed.has(entry.target.id)) return STANDARD;
      return { ...entry.target, rel: entry.target.base ? `${entry.target.base}/${match[2]}` : match[2] };
    },
    projectOf(path) {
      const match = /^Ausmass\/([^/]+)\//.exec(path);
      return match ? byFolder.get(match[1])?.project ?? null : null;
    },
    fail(target) { failed.add(target.id); invalidateTargets(); },
    get failedAny() { return failed.size > 0; }
  };
}

// Exportverlauf je Ziel: am Standardort der bisherige Schlüssel, sonst mit Ziel-Kennung.
export const targetKey = (key, target) => target.kind === 'standard' ? key : JSON.stringify(['ziel', target.id, key]);

// Alle Schreibvorgänge nacheinander (dieselbe Datei nie gleichzeitig).
let queue = Promise.resolve();
function serial(job) {
  const result = queue.then(job);
  queue = result.catch(() => {});
  return result;
}

// Schreibt über send(io) an das Ziel des Pfads und liefert das tatsächliche Ziel. Scheitert der Kundenordner,
// wird für den Rest des Laufs auf den Standardort ausgewichen (fallback = false: Fehler weitergeben).
export function deliver(router, path, send, { fallback = true } = {}) {
  return serial(async () => {
    const target = router.resolve(path);
    if (target.kind !== 'standard') {
      try {
        await send({ write: (base64, append) => serverFolders.write(target.key, target.rel, base64, append), photo: token => serverFolders.photo(target.key, token, target.rel) });
        return target;
      } catch (error) {
        console.error(error);
        router.fail(target);
        if (!fallback) throw error;
      }
    }
    await send({ write: (base64, append) => directExport.write(path, base64, append), photo: token => directExport.photo(token, path) });
    return STANDARD;
  });
}
