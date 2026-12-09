// RICOH THETA X über die Open Spherical Camera API (nur HTTP, im WLAN der Kamera).
// Auf localhost kann die Kamera-Adresse für Tests mit ?theta=http://localhost:PORT ersetzt werden.
// In der iPad-App «Ausmass Komplett» (Adresse ausmass://localhost) stellt die native Hülle die Anfragen an die Kamera.
const bridge = location.protocol === 'ausmass:' ? window.webkit?.messageHandlers?.theta : undefined;
const development = !bridge && ['localhost', '127.0.0.1'].includes(location.hostname);
const override = development && new URLSearchParams(location.search).get('theta');
export const cameraBase = new URL(override || 'http://192.168.1.1').origin;
export const shortcutName = 'THETA Foto';
export const shortcutURL = 'shortcuts://run-shortcut?name=' + encodeURIComponent(shortcutName);
// Safari blockiert von HTTPS-Seiten jede Anfrage an ein HTTP-Gerät (Mixed Content).
export const blockedByBrowser = !bridge && location.protocol === 'https:' && cameraBase.startsWith('http:');
const unreachable = 'Die Kamera ist nicht erreichbar. WLAN der THETA prüfen und der App den Zugriff auf das lokale Netzwerk erlauben.';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const options = { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal };
    if (!override) options.targetAddressSpace = 'local';
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json;charset=utf-8', Accept: 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    if (!response.ok && response.status !== 400) throw new Error(`Die Kamera hat mit HTTP ${response.status} geantwortet.`);
    return { response, done: () => clearTimeout(timer) };
  } catch (error) {
    clearTimeout(timer);
    if (controller.signal.aborted) throw new Error(`Keine Antwort der Kamera innerhalb von ${Math.round(timeoutMs / 1000)} Sekunden. Ist das Gerät im WLAN der THETA?`);
    if (error instanceof TypeError) throw new Error(blockedByBrowser
      ? 'Der Browser hat die Anfrage blockiert: Diese Seite läuft über HTTPS, die THETA spricht nur HTTP. Auf dem iPad den Weg über den Kurzbefehl verwenden.'
      : 'Die Kamera ist nicht erreichbar oder erlaubt dem Browser den Zugriff nicht. WLAN der THETA prüfen.');
    throw error;
  }
}

async function bridgeJSON(path, body) {
  let reply;
  try {
    reply = await bridge.postMessage({ cmd: 'osc', method: body === undefined ? 'GET' : 'POST', path, body: body === undefined ? null : JSON.stringify(body) });
  } catch { throw new Error(unreachable); }
  const status = Number(reply?.status) || 0;
  const ok = status >= 200 && status <= 299;
  if (!ok && status !== 400) throw new Error(`Die Kamera hat mit HTTP ${status} geantwortet.`);
  try {
    const data = JSON.parse(String(reply?.text ?? ''));
    if (data?.state === 'error' || !ok) throw new Error('THETA meldet: ' + (data?.error?.message || data?.error?.code || `HTTP ${status}`));
    return data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Die Antwort der Kamera ist nicht lesbar.');
    throw error;
  }
}

async function json(path, body, timeoutMs = 10000) {
  if (bridge) return bridgeJSON(path, body);
  const { response, done } = await request(cameraBase + path, body, timeoutMs);
  try {
    const data = await response.json();
    if (data?.state === 'error' || !response.ok) throw new Error('THETA meldet: ' + (data?.error?.message || data?.error?.code || `HTTP ${response.status}`));
    return data;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Die Antwort der Kamera ist nicht lesbar.');
    throw error;
  } finally { done(); }
}

const execute = (name, parameters) => json('/osc/commands/execute', parameters ? { name, parameters } : { name });

export async function cameraStatus() {
  const info = await json('/osc/info');
  if (typeof info?.model !== 'string' || !/theta/i.test(info.model)) throw new Error('Unter der Kamera-Adresse antwortet keine RICOH THETA.');
  const status = { model: info.model, firmware: info.firmwareVersion ?? '', serial: info.serialNumber ?? '' };
  // Akku und Bildgrösse sind Zusatzangaben; die Verbindung gilt auch ohne sie als geprüft.
  try { status.battery = (await json('/osc/state', {})).state?.batteryLevel; } catch { /* optional */ }
  try {
    const format = (await execute('camera.getOptions', { optionNames: ['fileFormat'] })).results?.options?.fileFormat;
    if (format?.width) status.imageSize = { width: format.width, height: format.height };
  } catch { /* optional */ }
  return status;
}

function photoURL(address) {
  let url;
  try { url = new URL(address); } catch { url = null; }
  if (!url || url.origin !== cameraBase || url.username || url.password || !url.pathname.startsWith('/files/')
    || url.pathname.split('/').includes('..') || !/\.jpe?g$/i.test(url.pathname)) {
    throw new Error('Die THETA hat keine gültige Foto-Adresse zurückgegeben.');
  }
  return url;
}

export async function takePicture(progress = () => {}) {
  progress('Kamera löst aus …');
  let result = await execute('camera.takePicture');
  const id = result.id;
  for (let second = 1; result.state === 'inProgress'; second++) {
    if (id == null) throw new Error('Die THETA hat keine Auftragsnummer zurückgegeben.');
    if (second > 90) throw new Error('Die THETA verarbeitet die Aufnahme noch. Später «Letztes Foto holen» wählen.');
    await pause(1000);
    progress(`Kamera verarbeitet die Aufnahme … ${second} s`);
    result = await json('/osc/commands/status', { id });
  }
  if (result.state !== 'done' || !result.results?.fileUrl) throw new Error('Die THETA hat die Aufnahme nicht bestätigt.');
  return downloadPhoto(result.results.fileUrl, progress);
}

export async function latestPhoto(progress = () => {}) {
  const address = (await json('/osc/state', {})).state?._latestFileUrl;
  if (!address) throw new Error('Auf der THETA liegt seit dem Einschalten keine neue Aufnahme.');
  return downloadPhoto(address, progress);
}

async function downloadPhoto(address, progress) {
  const url = photoURL(address);
  progress('Original wird von der Kamera geladen …');
  if (bridge) return bridgeDownload(url);
  const { response, done } = await request(url.href, undefined, 180000);
  try {
    const total = Number(response.headers.get('content-length')) || 0;
    const chunks = [];
    let received = 0;
    for (const reader = response.body.getReader(); ;) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      chunks.push(value);
      received += value.length;
      progress(`Original wird geladen … ${(received / 1e6).toFixed(1)}${total ? ' von ' + (total / 1e6).toFixed(1) : ''} MB`);
    }
    if (total && received !== total) throw new Error('Das Foto wurde nicht vollständig übertragen.');
    const first = chunks[0], last = chunks.at(-1);
    const complete = received > 4 && first[0] === 0xff && first[1] === 0xd8;
    if (!complete || !last?.length) throw new Error('Die übertragene Datei ist kein JPEG.');
    const name = decodeURIComponent(url.pathname.split('/').pop());
    return new File(chunks, name, { type: 'image/jpeg', lastModified: Date.now() });
  } finally { done(); }
}

// Die native Hülle lädt das Original in eine temporäre Datei und liefert es unter /__theta/photo/<token> aus.
async function bridgeDownload(url) {
  let reply;
  try { reply = await bridge.postMessage({ cmd: 'download', url: url.href }); }
  catch (error) { throw new Error(error?.message || unreachable); }
  const { token, size, name } = reply || {};
  if (typeof token !== 'string' || !token) throw new Error('Das Foto wurde nicht vollständig übertragen.');
  try {
    const response = await fetch('/__theta/photo/' + encodeURIComponent(token), { cache: 'no-store' });
    if (!response.ok) throw new Error('Das Foto wurde nicht vollständig übertragen.');
    const blob = await response.blob();
    if (blob.size !== size) throw new Error('Das Foto wurde nicht vollständig übertragen.');
    // Die Zwischendatei bleibt für den direkten Export bestehen; die App gibt sie danach mit releasePhoto() frei.
    const file = new File([blob], name || decodeURIComponent(url.pathname.split('/').pop()), { type: 'image/jpeg', lastModified: Date.now() });
    file.thetaToken = token;
    return file;
  } catch (error) {
    releasePhoto(token);
    throw error;
  }
}

export function releasePhoto(token) {
  if (!bridge || !token) return;
  try { bridge.postMessage({ cmd: 'release', token }).catch(() => {}); } catch { /* ignorieren */ }
}

// Natives Dateifenster der Hülle für PDFs (mit Ordnern). null = nicht verfügbar (Browser oder ältere Hülle).
// Liefert File-Objekte bzw. { name, error } für Dateien, die nicht übernommen werden konnten; [] bei Abbruch.
// key: neutraler Schlüssel (Projekt-Kennung), unter dem sich die Hülle den zuletzt verwendeten Ordner merkt.
// start: { startKey, startPath } – Startordner unter einem Lesezeichen (ältere Hüllen übergehen die Felder).
export async function pickNativeFiles(key, start = null) {
  if (!bridge) return null;
  let reply;
  try { reply = await bridge.postMessage({ cmd: 'pickFiles', ...(key ? { key: String(key) } : {}), ...(start ? { startKey: start.startKey, startPath: start.startPath } : {}) }); }
  catch (error) {
    if (/Unbekannter Befehl/.test(String(error?.message ?? error))) return null;
    throw error instanceof Error ? error : new Error(String(error));
  }
  const files = [];
  for (const entry of Array.isArray(reply?.files) ? reply.files : []) {
    const name = String(entry?.name || 'Datei');
    if (typeof entry?.token !== 'string' || !entry.token) { files.push({ name, error: String(entry?.error || 'Die Datei konnte nicht übernommen werden.') }); continue; }
    try {
      const response = await fetch('/__file/' + encodeURIComponent(entry.token), { cache: 'no-store' });
      if (!response.ok) throw new Error('nicht gefunden');
      const blob = await response.blob();
      if (blob.size !== Number(entry.size)) throw new Error('unvollständig');
      files.push(new File([blob], name, { type: 'application/pdf', lastModified: Date.now() }));
    } catch { files.push({ name, error: 'Die Datei wurde nicht vollständig übertragen.' }); }
    finally { releasePhoto(entry.token); }
  }
  return files;
}

// Kundenordner auf dem Büro-Server (nur Hüllen ab Fassung 29; ältere antworten «Unbekannter Befehl.»).
// Schlüssel «root» (Kundenstamm) bzw. «project.<Kennung>»; Pfade relativ zum gewählten Ordner.
export const serverFolders = bridge ? {
  info: key => bridge.postMessage({ cmd: 'folderInfo', key }),
  pick: key => bridge.postMessage({ cmd: 'pickFolder', key }),
  clear: key => bridge.postMessage({ cmd: 'clearFolder', key }),
  list: (key, path) => bridge.postMessage(path ? { cmd: 'listFolders', key, path } : { cmd: 'listFolders', key }),
  exists: (key, path) => bridge.postMessage({ cmd: 'existsAt', key, path }),
  write: (key, path, base64, append) => bridge.postMessage({ cmd: 'writeFileAt', key, path, base64, append }),
  photo: (key, token, path) => bridge.postMessage({ cmd: 'exportPhotoAt', key, token, path })
} : null;

// Selbst-Aktualisierung der Web-Schicht (Hülle ab Fassung 30): Laden nur nativ von der fest hinterlegten Adresse.
export const webShell = bridge ? {
  info: () => bridge.postMessage({ cmd: 'webInfo' }),
  update: () => bridge.postMessage({ cmd: 'updateWeb' }),
  ready: build => bridge.postMessage({ cmd: 'webReady', build }),
  reset: () => bridge.postMessage({ cmd: 'resetWeb' })
} : null;

// Direkter Export in den Dokumente-Ordner der App (nur in der iPad-Hülle).
export const directExport = bridge ? {
  photo: (token, path) => bridge.postMessage({ cmd: 'exportPhoto', token, path }),
  write: (path, base64, append) => bridge.postMessage({ cmd: 'writeFile', path, base64, append })
} : null;
