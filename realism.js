// Splat-safe realism: reflections and light taken from the SPZ, contact shadows, chrome sphere, camera look.
import * as THREE from 'three';
import { createSplatLight } from './splatlight.js';

export function initRealism(APP, importer) {
  const { scene, renderer } = APP;
  let enabled = true, captured = null, pendingKey = '', stableFor = 0, busy = false;
  const relight = createSplatLight();
  const originalEnv = scene.environment;

  // Camera look: vignette + grain drawn over everything, per eye in XR
  const film = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false,
    uniforms: { time: { value: 0 }, amt: { value: 0.4 } },
    vertexShader: `varying vec2 v; void main(){ v=uv; gl_Position=vec4(position.xy,0.,1.); }`,
    fragmentShader: `uniform float time, amt; varying vec2 v;
      float hash(vec2 q){ vec3 p=fract(vec3(q.xyx)*.1031); p+=dot(p,p.yzx+33.33); return fract((p.x+p.y)*p.z); }
      void main(){ vec2 c=v-.5; vec2 q=floor(v*900.)+mod(floor(time*30.),64.)*17.3;
        float g=hash(q)+hash(q+41.7)-1.;
        float s=smoothstep(.1,.5,dot(c,c))*.55*amt, a=abs(g)*.09*amt;
        gl_FragColor=vec4(vec3(step(0.,g))*a/max(a+s,1e-4), a+s); }`
  }));
  film.frustumCulled = false; film.renderOrder = 10000; scene.add(film);

  // Chrome sphere that mirrors the splat world
  const mirror = new THREE.Mesh(new THREE.SphereGeometry(0.22, 48, 32),
    new THREE.MeshPhysicalMaterial({ metalness: 1, roughness: 0.04, iridescence: 0.5 }));
  mirror.position.set(-0.55, 0.9, -1.5); mirror.visible = false; scene.add(mirror);

  // Soft contact shadows ground objects on the splat floor
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 6, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,.75)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const blobTex = new THREE.CanvasTexture(c);
  const blobs = new Map();
  const box = new THREE.Box3(), size = new THREE.Vector3(), mid = new THREE.Vector3();

  function updateBlobs() {
    const targets = APP.entities.map(e => e.group);
    if (importer.vsplatModel) targets.push(importer.vsplatGroup);
    targets.push(mirror);
    const live = new Set(targets);
    for (const [obj, b] of blobs) if (!live.has(obj)) { scene.remove(b); b.material.dispose(); blobs.delete(obj); }
    for (const obj of live) {
      if (!obj) continue;
      let b = blobs.get(obj);
      if (!b) {
        b = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
        b.renderOrder = -5; blobs.set(obj, b); scene.add(b);
      }
      let w = 0.6, d = 0.6, height = 0;
      obj.getWorldPosition(mid);
      if (obj !== importer.vsplatGroup) {
        box.setFromObject(obj);
        if (!box.isEmpty()) {
          box.getSize(size); box.getCenter(mid);
          w = size.x * 1.5; d = size.z * 1.5; height = box.min.y;
        }
      }
      const floor = APP.getFloorYAt(mid.x, mid.z);
      const lift = Math.max(0, height - floor);
      b.visible = enabled && obj.visible;
      b.position.set(mid.x, floor + 0.006, mid.z);
      b.scale.set(w * (1 + lift), 1, d * (1 + lift));
      b.material.opacity = Math.max(0, 0.8 - lift * 0.7);
    }
  }

  // Capture the splat as an environment map (once per load/move, never every frame)
  async function capture(splat) {
    if (!importer.spark?.renderEnvMap) return;
    busy = true;
    try {
      const hide = [film, panel, mirror, importer.vsplatGroup, ...blobs.values(), ...APP.entities.map(e => e.group)];
      const tex = await importer.spark.renderEnvMap({
        renderer, scene, worldCenter: APP.headPos.clone(), hideObjects: hide
      });
      if (tex && importer.activeSpz === splat) {
        captured = tex;
        if (enabled) { scene.environment = tex; mirror.visible = true; }
      }
    } catch (err) {
      console.warn('Splat reflection capture failed', err);
      APP.ui.toast('Splat reflections unavailable');
    } finally { busy = false; }
  }

  // Same VR settings as the working demo
  renderer.xr.setFramebufferScaleFactor(0.85);
  renderer.xr.setFoveation(1);

  // In-headset panel: point and trigger (or pinch)
  const cv = document.createElement('canvas'); cv.width = cv.height = 512;
  const cx = cv.getContext('2d'), tex2 = new THREE.CanvasTexture(cv);
  tex2.colorSpace = THREE.SRGBColorSpace;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.5),
    new THREE.MeshBasicMaterial({ map: tex2, toneMapped: false, transparent: true, depthTest: false, depthWrite: false }));
  panel.renderOrder = 10001; panel.visible = false; scene.add(panel);
  const names = ['Splat light', 'Splat shadow', 'Splat gloss'];
  let panelAge = 0;

  function draw() {
    cx.fillStyle = '#111a2b'; cx.fillRect(0, 0, 512, 512);
    cx.font = '30px sans-serif';
    for (let i = 0; i < 4; i++) {
      const y = 40 + i * 110;
      cx.fillStyle = i ? '#26415e' : enabled ? '#2a9d8f' : '#555'; cx.fillRect(12, y, 488, 88);
      cx.fillStyle = '#fff';
      if (!i) { cx.fillText(`Realism: ${enabled ? 'ON' : 'OFF'}`, 30, y + 55); continue; }
      cx.fillText(names[i - 1], 30, y + 55);
      cx.fillText('−', 310, y + 55); cx.fillText(Number(sliders[i - 1].value).toFixed(2), 360, y + 55); cx.fillText('+', 460, y + 55);
    }
    tex2.needsUpdate = true;
  }

  const ray = new THREE.Raycaster();
  for (let i = 0; i < 2; i++) {
    const ctl = renderer.xr.getController(i);
    ctl.addEventListener('select', () => {
      if (!panel.visible) return;
      ray.ray.origin.setFromMatrixPosition(ctl.matrixWorld);
      ray.ray.direction.set(0, 0, -1).transformDirection(ctl.matrixWorld);
      const hit = ray.intersectObject(panel)[0]; if (!hit) return;
      const x = hit.uv.x * 512, row = Math.floor(((1 - hit.uv.y) * 512 - 40) / 110);
      if (row === 0) label.firstChild.click();
      else if (row > 0 && row < 4 && x > 280) {
        const el = sliders[row - 1];
        el.value = Number(el.value) + (x > 420 ? 0.1 : x < 350 ? -0.1 : 0);
      }
      draw();
    });
  }

  function updatePanel(dt) {
    if (!renderer.xr.isPresenting) { panel.visible = false; panelAge = 0; return; }
    if (panel.visible) return;
    panelAge += dt;
    if (panelAge < 1) return; // wait for head tracking
    const f = APP.headFwd.clone().setY(0).normalize();
    panel.position.copy(APP.headPos).addScaledVector(f, 1);
    panel.position.x += -f.z * 0.55; panel.position.z += f.x * 0.55; panel.position.y -= 0.2;
    panel.lookAt(APP.headPos);
    panel.visible = true; draw();
  }

  APP.onUpdate((dt, elapsed) => {
    film.material.uniforms.time.value = performance.now() * 0.001;
    film.visible = enabled;
    updatePanel(dt);
    updateBlobs();
    const splat = importer.activeSpz;
    const u = relight.u;
    const casters = [...blobs.keys()].filter(o => o && o.visible).slice(0, 4);
    for (let i = 0; i < 4; i++) {
      const o = casters[i], v = u['o' + i].value;
      if (!o) { v.set(0, 0, 0, 0); continue; }
      if (o === importer.vsplatGroup) { o.getWorldPosition(mid); v.set(mid.x, mid.y + 0.8, mid.z, 0.4); continue; }
      box.setFromObject(o);
      if (box.isEmpty()) { v.set(0, 0, 0, 0); continue; }
      box.getCenter(mid); box.getSize(size);
      v.set(mid.x, mid.y, mid.z, Math.max(size.x, size.y, size.z) * 0.5);
    }
    u.eye.value.copy(APP.headPos);
    const hand = APP.hands.right;
    if (enabled && renderer.xr.isPresenting && hand.active) u.lamp.value.set(hand.pos.x, hand.pos.y, hand.pos.z, 1);
    else u.lamp.value.set(0, 0, 0, 0);
    if (!enabled) { u.k.value.set(0, 0, 0); for (let i = 0; i < 4; i++) u['o' + i].value.w = 0; }
    else u.k.value.set(...sliders.map(el => Number(el.value)));
    relight.update(splat, dt);
    if (!splat) { captured = null; pendingKey = ''; mirror.visible = false; scene.environment = originalEnv; return; }
    const key = splat.uuid + splat.matrixWorld.elements.map(n => n.toFixed(2)).join();
    if (key !== pendingKey) { pendingKey = key; stableFor = 0; return; }
    // wait until the scene settles, then capture once (also inside VR)
    if (stableFor < 1.5 && !busy) {
      stableFor += dt;
      if (stableFor >= 1.5) capture(splat);
    }
  });

  const label = document.createElement('label');
  label.className = 'checkRow';
  label.innerHTML = '<input type="checkbox" checked> Splat Realism (reflections, contact shadows, camera look)';
  label.firstChild.onchange = (e) => {
    enabled = e.target.checked;
    mirror.visible = enabled && !!captured;
    scene.environment = enabled && captured ? captured : originalEnv;
  };
  document.getElementById('exposureSlider').closest('.rangeRow').after(label);
  let previous = label;
  const sliders = [['Splat light', 0.6], ['Splat shadow', 0.7], ['Splat gloss', 0.35]].map(([name, value]) => {
    const row = document.createElement('div');
    row.className = 'rangeRow';
    row.innerHTML = `<span>${name}</span><input type="range" min="0" max="1" step="0.05" value="${value}">`;
    previous.after(row); previous = row;
    return row.querySelector('input');
  });
}
