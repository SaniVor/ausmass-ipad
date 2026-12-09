// Export in den Kundenordner auf dem Büro-Server (iPad-Hülle ab Fassung 29, Kunde/Objekt ab Fassung 30).
// Je Projekt: von Hand gewählter Ordner, sonst <Hauptordner>/<Kunde>/<Objekt>/<Unterordner>, sonst der Standardort
// «Ausmass/<Projekt>/…» im Dokumente-Ordner der App. Kunden- und Objektordner legt die App nie an.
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

async function info(key) {
  try { return await serverFolders.info(key); } catch { return { set: false, name: '', reachable: false }; }
}

// Hauptordner der Kunden kurz zwischenspeichern (Server können langsam sein).
let cache = null;
export function invalidateTargets() { cache = null; }
async function freshCache() {
  if (cache && Date.now() - cache.at < 60000) return cache;
  cache = { at: Date.now(), root: await info('root'), projects: new Map() };
  return cache;
}
export async function rootState() {
  if (!(await folderSupport())) return null;
  return (await freshCache()).root;
}

// ---------- Verzeichnis der Kunden und Objekte (nur Namen, lokal auf dem Gerät, nicht in der Sicherung) ----------
// Aufbau auf dem Server: <Hauptordner>/<Kunde>/<Objekt>/Elemente/Ausmass.
const DIRECTORY_KEY = 'ausmass-kundenverzeichnis';
let directoryCache;
export function directory() {
  if (directoryCache === undefined) {
    try { directoryCache = JSON.parse(localStorage.getItem(DIRECTORY_KEY) || 'null'); } catch { directoryCache = null; }
    if (directoryCache) prepareDirectory(directoryCache);
  }
  return directoryCache;
}
// Suchtexte einmal vorbereiten: je Objekt die normalisierten Wörter von Kunde und Objekt.
function prepareDirectory(list) {
  list.entries = [];
  for (const [customer, objects] of list.customers) {
    const customerKey = normalize(customer);
    for (const object of objects) list.entries.push({ customer, object, customerKey, objectKey: normalize(object), words: normalize(`${customer} ${object}`).split(' ') });
  }
}
export const directoryStats = list => list ? { customers: list.customers.length, objects: list.customers.reduce((sum, [, objects]) => sum + objects.length, 0), at: list.at } : null;

// Einlesen: Hauptordner, dann je Kunde dessen Ordner (nacheinander; shouldStop() bricht ab, dann bleibt der alte Stand).
let reading = null;
export function refreshDirectory({ shouldStop = () => false } = {}) {
  if (reading) return reading;
  reading = (async () => {
    const started = performance.now();
    let calls = 1;
    const customers = [];
    const names = (await serverFolders.list('root')).names ?? [];
    for (const customer of names) {
      if (shouldStop()) return { stopped: true };
      calls++;
      let objects = [];
      try { objects = (await serverFolders.list('root', customer)).names ?? []; } catch { objects = []; }
      customers.push([customer, objects]);
    }
    const list = { at: new Date().toISOString(), customers };
    try { localStorage.setItem(DIRECTORY_KEY, JSON.stringify(list)); } catch { /* zu gross: nur im Speicher */ }
    prepareDirectory(list);
    directoryCache = list;
    return { ...directoryStats(list), calls, ms: Math.round(performance.now() - started) };
  })();
  reading.finally(() => { reading = null; }).catch(() => {});
  return reading;
}
// Höchstens einmal täglich (bzw. beim ersten Mal) neu einlesen, wenn der Hauptordner erreichbar ist.
export async function refreshDirectoryIfDue(options) {
  if (!(await folderSupport())) return null;
  const list = directory();
  if (list && Date.now() - Date.parse(list.at) < 24 * 3600 * 1000) return null;
  const root = await rootState();
  if (!root?.set || !root.reachable) return null;
  return refreshDirectory(options);
}

// Normalisierung für den Vergleich: klein, Satzzeichen , . ; entfernt, Bindestrich = Leerzeichen, «str»/«str.» = «strasse».
export function normalize(text) {
  return String(text ?? '').toLocaleLowerCase('de-CH').replace(/ß/g, 'ss').replace(/[,.;]/g, ' ').replace(/[-–]/g, ' ')
    .replace(/str\b/g, 'strasse').replace(/\s+/g, ' ').trim();
}
const addressOf = project => [project.street, [project.zip, project.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');

// Suche für die Vorschlagsliste: alle Wörter der Eingabe müssen Wortanfänge in Kunde oder Objekt sein.
export function searchDirectory(query, limit = 30) {
  const list = directory();
  if (!list) return [];
  const find = words => {
    const result = [];
    for (const entry of list.entries) {
      if (words.every(word => entry.words.some(candidate => candidate.startsWith(word)))) {
        result.push(entry);
        if (result.length >= limit) break;
      }
    }
    return result;
  };
  const words = normalize(query).split(' ').filter(Boolean);
  const result = find(words);
  if (result.length || words.length < 2) return result;
  // Kein Treffer (z. B. alter Projektname als Suchtext): Wörter weglassen, die nirgends vorkommen.
  const known = words.filter(word => list.entries.some(entry => entry.words.some(candidate => candidate.startsWith(word))));
  return known.length && known.length < words.length ? find(known) : result;
}

// Zuordnung eines Projekts mit Kunde und Adresse: genau ein Objekt mit gleichem Kunden UND gleicher Adresse → exact;
// sonst bis zu drei ähnliche Objekte (für den Hinweis «Kundenordner bestätigen»).
export function matchProject(project) {
  const list = directory();
  if (!list || !project?.customer || !project.street) return { exact: null, similar: [] };
  const customerKey = normalize(project.customer), objectKey = normalize(addressOf(project));
  const exact = list.entries.filter(entry => entry.customerKey === customerKey && entry.objectKey === objectKey);
  if (exact.length === 1) return { exact: { customer: exact[0].customer, object: exact[0].object }, similar: [] };
  const wanted = new Set(normalize(`${project.customer} ${addressOf(project)}`).split(' '));
  const scored = [];
  for (const entry of list.entries) {
    let shared = 0;
    for (const word of new Set(entry.words)) if (wanted.has(word)) shared++;
    const score = shared / (wanted.size + new Set(entry.words).size - shared);
    if (score >= 0.34) scored.push({ score, customer: entry.customer, object: entry.object });
  }
  scored.sort((a, b) => b.score - a.score);
  return { exact: null, similar: scored.slice(0, 3).map(({ customer, object }) => ({ customer, object })) };
}

// Objektordnername zerlegen: letzter Komma-Teil «PLZ Ort», davor «Strasse und Nummer»; sonst alles als Strasse.
export function splitObject(object) {
  const parts = String(object).split(',');
  const tail = parts.length > 1 ? parts[parts.length - 1].trim() : '';
  const match = /^(\d{4,5})\s+(.+)$/.exec(tail);
  return match ? { street: parts.slice(0, -1).join(',').trim(), zip: match[1], city: match[2].trim() } : { street: String(object).trim(), zip: '', city: '' };
}

// Ziel eines Projekts (bei jedem Exportlauf frisch, höchstens eine Minute zwischengespeichert):
// von Hand gewählter Ordner, sonst Hauptordner/<Kunde>/<Objekt>/<Unterordner>, wenn der Objektordner existiert, sonst Standardort.
export async function projectTarget(project) {
  if (!project || !(await folderSupport())) return STANDARD;
  const state = await freshCache();
  if (state.projects.has(project.id)) return state.projects.get(project.id);
  const sub = subfolder(), linked = await info(`project.${project.id}`);
  let target = STANDARD;
  if (linked.set && linked.reachable) {
    target = { kind: 'project', key: `project.${project.id}`, base: sub, id: `project.${project.id}:${sub}`, folder: linked.name, label: `${linked.name} › ${subfolderLabel(sub)}`, short: linked.name };
  } else if (project.serverPath) {
    const { customer, object } = project.serverPath;
    let exists = false;
    if (state.root.set && state.root.reachable) {
      try { exists = (await serverFolders.exists('root', `${customer}/${object}`)).directory; } catch { exists = false; }
    }
    target = exists
      ? { kind: 'root', key: 'root', base: [customer, object, sub].filter(Boolean).join('/'), id: `obj:${customer}/${object}:${sub}`, label: `${customer} › ${object} › ${subfolderLabel(sub)}`, short: `${customer} › ${object}` }
      : { ...STANDARD, unreachable: true };
  } else if (linked.set) target = { ...STANDARD, unreachable: true };
  state.projects.set(project.id, target);
  return target;
}
const subfolderLabel = sub => sub ? sub.split('/').join(' › ') : '';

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
