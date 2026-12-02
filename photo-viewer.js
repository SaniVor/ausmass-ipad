import { createPanorama, isPanoramaShape } from './panorama.js';

export function createPhotoViewer(dialog) {
  const $ = selector => dialog.querySelector(selector);
  let renderer, image, photoURL, generation = 0;
  const flatButton = $('[data-mode="flat"]'), panoramaButton = $('[data-mode="panorama"]');

  function cleanup() {
    generation++;
    renderer?.dispose(); renderer = null;
    if (photoURL) URL.revokeObjectURL(photoURL);
    photoURL = null; image = null;
    $('#viewer-image').removeAttribute('src');
    $('#viewer-stage').querySelector('canvas')?.remove();
  }
  function status(view) {
    $('#viewer-position').textContent = `Richtung ${Math.round(view.yaw)}° · Neigung ${Math.round(view.pitch)}°`;
    $('#viewer-fov').value = Math.round(view.fov);
    $('#viewer-fov-value').textContent = `${Math.round(view.fov)}°`;
  }
  function mode(next) {
    if (!image) return;
    renderer?.dispose(); renderer = null;
    $('#viewer-stage').querySelector('canvas')?.remove();
    const panoramic = next === 'panorama';
    flatButton.setAttribute('aria-pressed', String(!panoramic));
    panoramaButton.setAttribute('aria-pressed', String(panoramic));
    $('#viewer-image').hidden = panoramic;
    $('#panorama-controls').hidden = !panoramic;
    $('#viewer-error').textContent = '';
    if (panoramic) {
      const canvas = document.createElement('canvas');
      canvas.id = 'panorama-canvas'; canvas.tabIndex = 0;
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', '360°-Panorama. Mit einem Finger oder Pfeiltasten drehen; mit zwei Fingern oder Plus und Minus zoomen.');
      $('#viewer-stage').append(canvas);
      try {
        renderer = createPanorama(canvas, image, status, error => { $('#viewer-error').textContent = error.message; });
      } catch (error) {
        canvas.remove(); $('#viewer-image').hidden = false; $('#panorama-controls').hidden = true;
        flatButton.setAttribute('aria-pressed', 'true'); panoramaButton.setAttribute('aria-pressed', 'false');
        $('#viewer-error').textContent = error.message;
      }
    }
  }
  flatButton.onclick = () => mode('flat');
  panoramaButton.onclick = () => mode('panorama');
  $('#viewer-reset').onclick = () => renderer?.reset();
  $('#viewer-fov').oninput = event => renderer?.update({ fov: Number(event.target.value) });
  $('#viewer-zoom-in').onclick = () => renderer && renderer.update({ fov: renderer.view.fov - 10 });
  $('#viewer-zoom-out').onclick = () => renderer && renderer.update({ fov: renderer.view.fov + 10 });
  dialog.querySelectorAll('[data-turn]').forEach(button => button.onclick = () => {
    if (!renderer) return;
    const direction = button.dataset.turn;
    renderer.update(direction === 'left' || direction === 'right'
      ? { yaw: renderer.view.yaw + (direction === 'left' ? -15 : 15) }
      : { pitch: renderer.view.pitch + (direction === 'up' ? 10 : -10) });
  });
  $('#viewer-large').onclick = () => {
    const large = dialog.classList.toggle('large-view');
    $('#viewer-large').setAttribute('aria-pressed', String(large));
    $('#viewer-large').textContent = large ? 'Kompaktansicht' : 'Grossansicht';
  };
  dialog.addEventListener('close', cleanup);
  return {
    async open(photo) {
      cleanup();
      const token = generation;
      dialog.classList.remove('large-view');
      $('#viewer-large').textContent = 'Grossansicht'; $('#viewer-large').setAttribute('aria-pressed', 'false');
      $('#viewer-title').textContent = photo.name;
      $('#viewer-error').textContent = '';
      $('#viewer-info').textContent = 'Originalbild wird geladen …';
      flatButton.disabled = panoramaButton.disabled = true;
      flatButton.setAttribute('aria-pressed', 'true'); panoramaButton.setAttribute('aria-pressed', 'false');
      $('#panorama-controls').hidden = true; $('#viewer-image').hidden = false;
      photoURL = URL.createObjectURL(photo.data);
      const preview = $('#viewer-image'); preview.alt = photo.name; preview.src = photoURL;
      if (!dialog.open) dialog.showModal();
      try {
        const decoded = new Image();
        decoded.src = photoURL;
        await decoded.decode();
        if (token !== generation || !dialog.open) return;
        image = decoded;
        flatButton.disabled = false;
        panoramaButton.disabled = !isPanoramaShape(image.naturalWidth, image.naturalHeight);
        $('#viewer-info').textContent = `${image.naturalWidth} × ${image.naturalHeight} Pixel · ${panoramaButton.disabled ? 'Normales Bildformat. 360° benötigt ein vollständiges 2:1-Panorama.' : '2:1-Format: Für vollständige Panoramen «360°» wählen.'} Das Original bleibt unverändert.`;
      } catch {
        if (token !== generation) return;
        preview.removeAttribute('src');
        $('#viewer-info').textContent = 'Keine Bildvorschau verfügbar.';
        $('#viewer-error').textContent = 'Dieses Bildformat kann hier nicht angezeigt werden. Das gespeicherte Original kannst du in der Fotoliste weiterhin öffnen oder teilen.';
      }
    }
  };
}
