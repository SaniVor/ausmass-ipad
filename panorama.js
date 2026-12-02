const radians = degrees => degrees * Math.PI / 180;
export const isPanoramaShape = (width, height) => width > 0 && height > 0 && Math.abs(width / height - 2) < .02;
export const clampView = ({ yaw = 0, pitch = 0, fov = 75 }) => ({
  yaw: ((yaw % 360) + 360) % 360,
  pitch: Math.max(-85, Math.min(85, pitch)),
  // Zoombereich wie der Android-Viewer (PanoramaView.kt: 20° bis 95°).
  fov: Math.max(20, Math.min(95, fov))
});

// CPU equivalent of the shader, used to verify orientation against image pixels.
export function panoramaUV(x, y, aspect, view) {
  const { yaw, pitch, fov } = clampView(view);
  const a = radians(yaw), b = radians(pitch), t = Math.tan(radians(fov) / 2);
  const dx = x * t, dy = y * t / aspect;
  const wx = Math.cos(a) * dx - Math.sin(a) * Math.sin(b) * dy + Math.sin(a) * Math.cos(b);
  const wy = Math.cos(b) * dy + Math.sin(b);
  const wz = -Math.sin(a) * dx - Math.cos(a) * Math.sin(b) * dy + Math.cos(a) * Math.cos(b);
  const length = Math.hypot(wx, wy, wz);
  return { u: ((.5 + Math.atan2(wx, wz) / (2 * Math.PI)) % 1 + 1) % 1,
    v: .5 - Math.asin(Math.max(-1, Math.min(1, wy / length))) / Math.PI };
}

const vertexSource = `attribute vec2 position; varying vec2 screen;
void main(){ screen=position; gl_Position=vec4(position,0.0,1.0); }`;
const fragmentSource = `precision highp float;
varying vec2 screen; uniform sampler2D panorama; uniform float aspect;
uniform float yaw; uniform float pitch; uniform float fov;
const float PI=3.141592653589793;
void main(){
  float t=tan(fov*0.5);
  vec3 ray=vec3(screen.x*t,screen.y*t/aspect,1.0);
  vec3 right=vec3(cos(yaw),0.0,-sin(yaw));
  vec3 up=vec3(-sin(yaw)*sin(pitch),cos(pitch),-cos(yaw)*sin(pitch));
  vec3 forward=vec3(sin(yaw)*cos(pitch),sin(pitch),cos(yaw)*cos(pitch));
  vec3 direction=normalize(right*ray.x+up*ray.y+forward*ray.z);
  vec2 uv=vec2(fract(0.5+atan(direction.x,direction.z)/(2.0*PI)),0.5-asin(clamp(direction.y,-1.0,1.0))/PI);
  gl_FragColor=texture2D(panorama,uv);
}`;

export function createPanorama(canvas, source, onChange, onError) {
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw new Error('360°-Grafik ist hier nicht verfügbar. Du kannst das Original weiterhin in der Bildansicht öffnen.');
  const resources = [], events = new AbortController();
  let observer, frame, disposed = false, view = clampView({}), pointers = new Map();
  function shader(type, text) {
    const shader = gl.createShader(type);
    resources.push(() => gl.deleteShader(shader));
    gl.shaderSource(shader, text); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Die 360°-Ansicht konnte auf diesem Gerät nicht gestartet werden.');
    return shader;
  }
  function dispose() {
    if (disposed) return;
    disposed = true; cancelAnimationFrame(frame); events.abort(); observer?.disconnect(); pointers.clear();
    resources.reverse().forEach(release => release());
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  try {
    const program = gl.createProgram(); resources.push(() => gl.deleteProgram(program));
    gl.attachShader(program, shader(gl.VERTEX_SHADER, vertexSource));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragmentSource));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('360°-Grafik konnte nicht initialisiert werden.');
    gl.useProgram(program);
    const buffer = gl.createBuffer(); resources.push(() => gl.deleteBuffer(buffer));
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,1,1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const texture = gl.createTexture(); resources.push(() => gl.deleteTexture(texture));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 4096);
    const scale = Math.min(1, max / source.width, max / source.height);
    const image = document.createElement('canvas');
    image.width = Math.max(1, Math.round(source.width * scale));
    image.height = Math.max(1, Math.round(source.height * scale));
    image.getContext('2d').drawImage(source, 0, 0, image.width, image.height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    image.width = image.height = 1;
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Das Panorama ist für die verfügbare Grafik zu gross. Bitte die Bildansicht verwenden.');
    const uniforms = Object.fromEntries(['aspect','yaw','pitch','fov'].map(key => [key, gl.getUniformLocation(program, key)]));
    gl.uniform1i(gl.getUniformLocation(program, 'panorama'), 0);
    function draw() {
      if (disposed || gl.isContextLost()) return;
      const rect = canvas.getBoundingClientRect(), density = Math.min(devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.round(rect.width * density)), height = Math.max(1, Math.round(rect.height * density));
      if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
      gl.viewport(0, 0, width, height);
      gl.uniform1f(uniforms.aspect, width / height);
      for (const key of ['yaw','pitch','fov']) gl.uniform1f(uniforms[key], radians(view[key]));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function update(next) {
      view = clampView({ ...view, ...next });
      onChange({ ...view });
      cancelAnimationFrame(frame); frame = requestAnimationFrame(draw);
    }
    const listen = (type, callback, options = {}) => canvas.addEventListener(type, callback, { ...options, signal: events.signal });
    listen('pointerdown', event => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      try { canvas.setPointerCapture(event.pointerId); } catch { /* Capture is best effort; keep in-canvas gestures usable. */ }
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      canvas.focus({ preventScroll: true });
    });
    listen('pointermove', event => {
      const previous = pointers.get(event.pointerId);
      if (!previous) return;
      const points = [...pointers.values()];
      const oldDistance = points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (points.length === 2) {
        const next = [...pointers.values()];
        const distance = Math.hypot(next[0].x - next[1].x, next[0].y - next[1].y);
        if (distance > 5 && oldDistance > 5) update({ fov: view.fov * oldDistance / distance });
      } else if (points.length === 1) {
        const factor = view.fov / Math.max(1, canvas.clientWidth);
        update({ yaw: view.yaw - (event.clientX - previous.x) * factor,
          pitch: view.pitch + (event.clientY - previous.y) * factor });
      }
    });
    const release = event => { pointers.delete(event.pointerId); };
    listen('pointerup', release); listen('pointercancel', release); listen('lostpointercapture', release);
    listen('wheel', event => { event.preventDefault(); update({ fov: view.fov * Math.exp(event.deltaY * .001) }); }, { passive: false });
    listen('keydown', event => {
      const step = event.shiftKey ? 15 : 5;
      const moves = { ArrowLeft: { yaw: view.yaw - step }, ArrowRight: { yaw: view.yaw + step },
        ArrowUp: { pitch: view.pitch + step }, ArrowDown: { pitch: view.pitch - step },
        '+': { fov: view.fov - 5 }, '=': { fov: view.fov - 5 }, '-': { fov: view.fov + 5 },
        Home: { yaw: 0, pitch: 0, fov: 75 } };
      if (moves[event.key]) { event.preventDefault(); update(moves[event.key]); }
    });
    listen('webglcontextlost', event => {
      event.preventDefault();
      if (!disposed) onError(new Error('Die Grafik wurde unterbrochen. Bitte zur Bildansicht wechseln und 360° erneut öffnen.'));
    });
    observer = new ResizeObserver(() => update({})); observer.observe(canvas);
    update({});
    return { update, reset: () => update({ yaw: 0, pitch: 0, fov: 75 }), dispose,
      get view() { return { ...view }; } };
  } catch (error) { dispose(); throw error; }
}
