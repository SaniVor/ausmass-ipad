import { createPanorama, isPanoramaShape } from './panorama.js';

// 360°-Viewer als Teil einer Seite (wie Android PhotoDetailScreen): öffnet direkt im Panorama.
// Bilder ohne 2:1-Format werden flach gezeigt, weil sie kein vollständiges Panorama sind.
export function mountViewer(stage, photo, onError) {
  let renderer = null, disposed = false;
  const url = URL.createObjectURL(photo.data);
  const image = new Image();
  image.alt = '';
  image.className = 'viewer-flat';
  image.decoding = 'async';
  image.src = url;
  image.decode().then(() => {
    if (disposed) return;
    if (!isPanoramaShape(image.naturalWidth, image.naturalHeight)) { stage.replaceChildren(image); return; }
    const canvas = document.createElement('canvas');
    canvas.className = 'viewer-canvas';
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', '360°-Aufnahme. Mit einem Finger drehen, mit zwei Fingern zoomen.');
    stage.replaceChildren(canvas);
    try { renderer = createPanorama(canvas, image, () => {}, onError); }
    catch (error) { stage.replaceChildren(image); onError(error); }
  }).catch(() => {
    if (!disposed) onError(new Error('Dieses Bildformat kann hier nicht angezeigt werden.'));
  });
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer?.dispose();
      URL.revokeObjectURL(url);
      stage.replaceChildren();
    }
  };
}
