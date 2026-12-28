// Splat-friendly port of the "Quest XR effects" realism code.
import * as THREE from 'three';

export function initRealism(APP, importer) {
  const { scene, camera, renderer } = APP;
  const fx = {
    look:    { n: 'Camera look (grain, vignette)', on: true,  v: 0.4 },
    light:   { n: 'Warm window light on splat',    on: true,  v: 0.5 },
    shadow:  { n: 'Contact shadows',               on: true,  v: 0.6 },
    dof:     { n: 'Depth of field (splats)',       on: false, v: 0.3 },
    guard:   { n: 'Auto FPS guard',                on: false }
  };

  // ---- film grain + vignette: a screen-space layer, so it covers splats too ----
  const filmMat = new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { vp: { value: new THREE.Vector4() }, time: { value: 0 }, amt: { value: 0.4 } },
    vertexShader: `void main(){gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `uniform vec4 vp;uniform float time,amt;
float hash(vec2 q){vec3 p=fract(vec3(q.xyx)*.1031);p+=dot(p,p.yzx+33.33);return fract((p.x+p.y)*p.z);}
void main(){vec2 p=gl_FragCoord.xy-vp.xy,c=p/vp.zw-.5;
 vec2 q=floor(p/1.3)+mod(floor(time*30.),64.)*17.3;
 float g=hash(q)+hash(q+41.7)-1.;
 float v=smoothstep(.1,.5,dot(c,c))*.55*amt,a=abs(g)*.09*amt;
 gl_FragColor=vec4(vec3(step(0.,g))*a/max(a+v,1e-4),a+v);}`
  });
  const film = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), filmMat);
  film.frustumCulled = false;
  film.renderOrder = 9999;
  const size = new THREE.Vector2();
  film.onBeforeRender = (r, s, cam) => {
    if (cam.viewport) filmMat.uniforms.vp.value.copy(cam.viewport);
    else { r.getDrawingBufferSize(size); filmMat.uniforms.vp.value.set(0, 0, size.x, size.y); }
    filmMat.uniformsNeedUpdate = true;
  };
  const filmScene = new THREE.Scene(); filmScene.add(film);
  const uiScene = new THREE.Scene();

  // ---- soft contact shadows under objects and the VSplat character ----
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  const gr = x.createRadialGradient(64, 64, 8, 64, 64, 64);
  gr.addColorStop(0, '#000c'); gr.addColorStop(1, '#0000');
  x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
  const blobMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false });
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const blobs = new Map();
  const pos = new THREE.Vector3();

  function updateShadows() {
    const items = APP.entities.map((e) => {
      const h = e.collider?.half, s = e.group.scale.x;
      const w = h ? Math.max(h.x, h.z) * 2 : (e.collider?.radius || e.collider?.majorR || 0.1) * 2;
      return [e.group, w * s * 1.6];
    });
    if (importer.vsplatModel) items.push([importer.vsplatGroup, 0.8 * importer.vsplatGroup.scale.x]);
    const live = new Set();
    for (const [obj, w] of items) {
      if (!obj.parent) continue;
      live.add(obj);
      let b = blobs.get(obj);
      if (!b) { b = new THREE.Mesh(blobGeo, blobMat.clone()); b.renderOrder = 1; scene.add(b); blobs.set(obj, b); }
      obj.getWorldPosition(pos);
      const floor = APP.getFloorYAt(pos.x, pos.z);
      const fade = obj === importer.vsplatGroup ? 1 : THREE.MathUtils.clamp(1 - (pos.y - floor) / 1.8, 0, 1);
      b.position.set(pos.x, floor + 0.006, pos.z);
      b.scale.setScalar(w);
      b.material.opacity = fx.shadow.v * fade;
      b.visible = fx.shadow.on;
    }
    for (const [obj, b] of blobs) if (!live.has(obj)) { scene.remove(b); b.material.dispose(); blobs.delete(obj); }
  }

  // ---- splat lighting: splats ignore three.js lights, so tint them directly ----
  const fwd = new THREE.Vector3(), white = new THREE.Color(1, 1, 1), warm = new THREE.Color(1.12, 1.0, 0.84);
  const tint = new THREE.Color();
  let exposure = 1;
  function updateLight(dt) {
    const splat = importer.activeSpz;
    if (!splat?.recolor) return;
    camera.getWorldDirection(fwd);
    // "window" is to the right: looking at it dims slightly, looking away brightens
    const goal = fx.light.on ? 1 - 0.18 * Math.max(fwd.x, 0) + 0.1 * Math.max(-fwd.x, 0) : 1;
    exposure += (goal - exposure) * Math.min(1, dt * 2);
    tint.copy(white).lerp(warm, fx.light.on ? fx.light.v : 0).multiplyScalar(exposure);
    splat.recolor.copy(tint);
  }

  // ---- depth of field using Spark's own splat blur ----
  let focus = 2;
  function updateDof(dt) {
    const spark = importer.spark;
    if (!spark || !('apertureAngle' in spark)) return;
    if (!fx.dof.on) { spark.apertureAngle = 0; return; }
    const target = importer.getSelectedItem()?.object;
    let want = 2;
    if (target && target !== importer.activeSpz) want = camera.getWorldPosition(pos).distanceTo(target.getWorldPosition(fwd));
    focus += (THREE.MathUtils.clamp(want, 0.4, 8) - focus) * Math.min(1, dt * 6);
    spark.focalDistance = focus;
    spark.apertureAngle = 2 * Math.atan(0.5 * fx.dof.v * 0.08 / focus);
  }

  // ---- small settings panel ----
  const ui = document.createElement('details');
  ui.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:50;background:#111a2bee;color:#fff;padding:8px 10px;border-radius:8px;font:13px sans-serif';
  ui.innerHTML = '<summary>Realism</summary>';
  for (const f of Object.values(fx)) {
    const row = document.createElement('label');
    row.style.cssText = 'display:block;margin-top:6px';
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = f.on;
    box.onchange = () => { f.on = box.checked; };
    f.box = box;
    row.append(box, ' ' + f.n);
    if (f.v !== undefined) {
      const r = document.createElement('input'); r.type = 'range'; r.min = 0; r.max = 1; r.step = 0.1; r.value = f.v;
      r.style.display = 'block';
      r.oninput = () => { f.v = Number(r.value); };
      row.append(r);
    }
    ui.append(row);
  }
  document.body.append(ui);

  // ---- in-headset panel: point and pinch / pull trigger to toggle ----
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 384;
  const g = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.36),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, depthTest: false, transparent: true }));
  panel.renderOrder = 10000; panel.visible = false;
  uiScene.add(panel);
  const list = Object.values(fx);
  function draw() {
    g.fillStyle = '#111a2b'; g.fillRect(0, 0, 512, 384);
    g.font = '24px sans-serif';
    list.forEach((f, i) => {
      const y = 8 + i * 75;
      g.fillStyle = f.on ? '#2a9d8f' : '#444'; g.fillRect(8, y, 496, 65);
      g.fillStyle = '#fff'; g.fillText(`${f.n}: ${f.on ? 'ON' : 'OFF'}`, 20, y + 42);
    });
    tex.needsUpdate = true;
  }
  const ray = new THREE.Raycaster();
  for (let i = 0; i < 2; i++) {
    const c = renderer.xr.getController(i);
    c.addEventListener('select', () => {
      if (!panel.visible) return;
      c.updateWorldMatrix(true, false);
      ray.ray.origin.setFromMatrixPosition(c.matrixWorld);
      ray.ray.direction.set(0, 0, -1).transformDirection(c.matrixWorld);
      const hit = ray.intersectObject(panel)[0];
      const f = hit && list[Math.floor(((1 - hit.uv.y) * 384 - 8) / 75)];
      if (f) { f.on = !f.on; f.box.checked = f.on; draw(); }
    });
  }
  let placed = 0;
  const eye = new THREE.Vector3(), dir = new THREE.Vector3();
  renderer.xr.addEventListener('sessionstart', () => { placed = 0; });
  renderer.xr.addEventListener('sessionend', () => { panel.visible = false; });
  function updatePanel() {
    // wait a few frames so head tracking is valid before placing
    if (!renderer.xr.isPresenting || ++placed !== 10) return;
    camera.getWorldPosition(eye); camera.getWorldDirection(dir).setY(0).normalize();
    panel.position.copy(eye).addScaledVector(dir, 0.9).add(new THREE.Vector3(dir.z * 0.45, -0.2, -dir.x * 0.45));
    panel.lookAt(eye);
    panel.visible = true;
    draw();
  }

  // ---- draw overlays in their own passes, after the app's frame ----
  const baseRender = APP.visuals.render.bind(APP.visuals);
  APP.visuals.render = () => {
    baseRender();
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    if (film.visible) renderer.render(filmScene, camera);
    if (panel.visible) { renderer.clearDepth(); renderer.render(uiScene, camera); }
    renderer.autoClear = auto;
  };

  // ---- FPS guard: drop one effect after two slow 2 s windows ----
  let frames = 0, time = 0, slow = 0;
  function guard(dt) {
    frames++; time += dt;
    if (time < 2) return;
    const goal = renderer.xr.isPresenting ? 72 : 60;
    slow = frames / time < goal * 0.8 ? slow + 1 : 0;
    frames = 0; time = 0;
    if (!fx.guard.on || slow < 2) return;
    const f = [fx.dof, fx.look, fx.shadow].find((e) => e.on);
    if (f) { f.on = false; f.box.checked = false; draw(); APP.ui.toast('Auto off: ' + f.n); }
    slow = 0;
  }

  APP.onUpdate((dt, elapsed) => {
    guard(dt);
    film.visible = fx.look.on;
    filmMat.uniforms.amt.value = fx.look.v;
    filmMat.uniforms.time.value = elapsed;
    updateShadows();
    updateLight(dt);
    updateDof(dt);
    updatePanel();
  });
  return fx;
}
