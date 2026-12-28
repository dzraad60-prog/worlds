// Splat-friendly port of the "Quest XR effects" realism code.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

// ---- replaces visuals.js: lights + the demo's composite pass, in VR too ----
export function createVisuals({ renderer, scene, camera }) {
  renderer.toneMapping = THREE.NoToneMapping; // keeps splat colours true
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.xr.setFramebufferScaleFactor(0.8); // big speed win in the headset
  renderer.shadowMap.autoUpdate = false;
  const sunDir = new THREE.Vector3(-0.55, 0.22, -0.8).normalize();
  const sky = new THREE.Mesh(new THREE.SphereGeometry(60, 24, 12), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, uniforms: { s: { value: sunDir } },
    vertexShader: `varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 d;uniform vec3 s;void main(){vec3 n=normalize(d);float a=max(dot(n,s),0.);
vec3 c=mix(vec3(.75,.5,.32),vec3(.09,.17,.36),pow(clamp(n.y,0.,1.),.45));
c+=vec3(1.,.6,.25)*(pow(a,12.)*.7+smoothstep(.9992,.9996,a)*3.);gl_FragColor=vec4(c,1.);
#include <colorspace_fragment>
}`
  }));
  sky.renderOrder = -50;
  const envScene = new THREE.Scene(); envScene.add(sky.clone());
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(envScene, 0, 0.1, 100).texture;
  pmrem.dispose();

  // wet stone tiles: colour, gloss (puddles) and normal maps from one height field
  const N = 256, h = new Float32Array(N * N);
  const noise = (x, y, p) => { const r = (i, j) => { const v = Math.sin((i % (N / p)) * 127.1 + (j % (N / p)) * 311.7 + p) * 43758.5; return v - Math.floor(v); };
    const i = Math.floor(x / p), j = Math.floor(y / p), a = x / p - i, b = y / p - j;
    return THREE.MathUtils.lerp(THREE.MathUtils.lerp(r(i, j), r(i + 1, j), a), THREE.MathUtils.lerp(r(i, j + 1), r(i + 1, j + 1), a), b); };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++)
    h[y * N + x] = (x % 128 < 3 || y % 64 < 3) ? 0 : 0.5 + noise(x, y, 32) * 0.3 + noise(x, y, 4) * 0.2;
  function map(fn, srgb) {
    const c = document.createElement('canvas'); c.width = c.height = N;
    const g = c.getContext('2d'), img = g.createImageData(N, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) img.data.set([...fn(x, y), 255], (y * N + x) * 4);
    g.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(12, 12); t.anisotropy = 4;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }
  const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({
    map: map((x, y) => { const v = 40 + at(x, y) * 90; return [v, v * 0.94, v * 0.86]; }, true),
    roughnessMap: map((x, y) => { const v = noise(x, y, 64) > 0.55 ? 25 : 140; return [v, v, v]; }),
    normalMap: map((x, y) => [128 + (at(x - 1, y) - at(x + 1, y)) * 200, 128 + (at(x, y + 1) - at(x, y - 1)) * 200, 255]),
    roughness: 1, metalness: 0.15
  }));
  ground.receiveShadow = true;
  const catcher = new THREE.Mesh(new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2),
    new THREE.ShadowMaterial({ opacity: 0.4, depthWrite: false }));
  catcher.position.y = 0.005; catcher.receiveShadow = true; catcher.visible = false;
  const sun = new THREE.DirectionalLight(0xffc48a, 2.6);
  sun.position.copy(sunDir).multiplyScalar(8); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024); sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.5, far: 20 });
  scene.add(sky, ground, catcher, sun, new THREE.HemisphereLight(0xaec4ff, 0x4a3626, 0.5));
  const post = {
    dof: { n: 'Depth of field', on: true, v: 0.5 },
    mb:  { n: 'Motion blur', on: true, v: 0.6 },
    ao:  { n: 'Ambient occlusion', on: true, v: 0.5 },
    fog: { n: 'Fog', on: true, v: 0.5 },
    ray: { n: 'Light shafts', on: true, v: 0.5 }
  };
  let spark = null, vsplat = null, isAR = false, fast = 0, goal = 2;
  const eye = new THREE.Vector3(), fwd = new THREE.Vector3(), lastEye = new THREE.Vector3();
  const q = new THREE.Quaternion(), lastQ = new THREE.Quaternion(), size = new THREE.Vector2();

// ---- single-pass composite, drawn once per eye by three's XR ArrayCamera ----
let rt;
const u={tColor:{value:null},tDepth:{value:null},res:{value:new THREE.Vector2()},vp:{value:new THREE.Vector4()},
 proj:{value:new THREE.Matrix4()},invProj:{value:new THREE.Matrix4()},reproj:{value:new THREE.Matrix4()},
 focus:{value:2.5},camW:{value:new THREE.Matrix4()},fog:{value:0},rays:{value:0},skyDof:{value:1},mb:{value:0},dof:{value:0},ao:{value:0},bloom:{value:0}};
const quadMat=new THREE.ShaderMaterial({uniforms:u,depthTest:false,depthWrite:false,
vertexShader:`void main(){gl_Position=vec4(position.xy,0.,1.);}`,
fragmentShader:`
uniform sampler2D tColor,tDepth; uniform vec2 res; uniform vec4 vp;
uniform mat4 proj,invProj,reproj; uniform float mb,dof,ao,bloom,focus;
vec2 lo,hi;
vec2 safe(vec2 p){return clamp(p,lo,hi);}
vec3 viewPos(vec2 p){
 float d=texture2D(tDepth,p).x;
 vec4 v=invProj*vec4(vec3((p*res-vp.xy)/vp.zw,d)*2.-1.,1.);
 return v.xyz/v.w;
}
float coc(float d){return clamp(max(1.-smoothstep(.25,.6,d),smoothstep(8.,20.,d))*dof*1.6,0.,1.);}
const vec3 SUN=normalize(vec3(-.55,.22,-.8));
uniform mat4 camW; uniform float fog,rays,skyDof;
void main(){
 lo=(vp.xy+.5)/res; hi=(vp.xy+vp.zw-.5)/res;
 vec2 uv=gl_FragCoord.xy/res;
 vec3 P=viewPos(uv);
 vec4 base=texture2D(tColor,uv); vec3 col=base.rgb; float alpha=base.a;
 float ang=fract(52.98*fract(dot(gl_FragCoord.xy,vec2(.0671,.0058))))*6.2832;
 if(dof>0.){
  float d=-P.z, c=coc(d)*max(skyDof,step(texture2D(tDepth,uv).x,.99999));
  if(c>.02){
   vec3 sum=col; float n=1., sa=alpha;
   for(int i=0;i<8;i++){
    float a=float(i)*2.39996+ang, r=sqrt((float(i)+.5)/8.);
    vec2 q=safe(uv+vec2(cos(a),sin(a))*r*c*vp.w*.018/res);
    float sd=-viewPos(q).z, wt=sd<d-.15?clamp(coc(sd)/c,0.,1.):1.;
    vec4 t=texture2D(tColor,q); sum+=t.rgb*wt; sa+=t.a*wt; n+=wt;
   }
   col=sum/n; alpha=sa/n;
  }
 }
 if(mb>0.){
  vec2 ndc=(uv*res-vp.xy)/vp.zw*2.-1.;
  vec4 q=reproj*vec4(ndc,texture2D(tDepth,uv).x*2.-1.,1.);
  vec2 vel=(ndc-q.xy/q.w)*.5*vp.zw/res*mb;
  vel*=min(1.,.03/max(length(vel),1e-5));
  vec3 s=col;
  for(int i=1;i<=6;i++) s+=texture2D(tColor,safe(uv-vel*float(i)/6.)).rgb;
  col=s/7.;
 }
 if(ao>0.&&-P.z<15.){
  vec2 px=vec2(1./res.x,0.), py=vec2(0.,1./res.y);
  vec3 a1=viewPos(safe(uv+px))-P, b1=P-viewPos(safe(uv-px)), a2=viewPos(safe(uv+py))-P, b2=P-viewPos(safe(uv-py));
  vec3 N=normalize(cross(abs(a1.z)<abs(b1.z)?a1:b1, abs(a2.z)<abs(b2.z)?a2:b2));
  float turn=mod(gl_FragCoord.x+2.*gl_FragCoord.y,4.)*1.5708;
  float rad=min(.25*proj[1][1]*.5*vp.w/-P.z,60.),occ=0.;
  for(int i=0;i<5;i++){float a=turn+float(i)*2.4,r=rad*(float(i)+1.)/5.;
   vec3 D=viewPos(safe(uv+vec2(cos(a),sin(a))*r/res))-P; float l=length(D);
   occ+=max(dot(N,D/max(l,1e-4))-.25,0.)*(1.-smoothstep(.2,.5,l));}
  col*=1.-clamp(occ/5.*2.*ao,0.,.85);
 }
 vec3 wd=normalize(mat3(camW)*P);
 float sunAmt=max(dot(wd,SUN),0.), sky=step(.99999,texture2D(tDepth,uv).x);
 vec3 glow=mix(vec3(.55,.56,.62),vec3(1.,.72,.42),pow(sunAmt,4.));
 if(fog>0.){
  float wy=camW[3].y+wd.y*length(P);
  float f=1.-exp(-max(length(P)-1.5,0.)*.09*fog*exp(-max(wy,0.)*.45));
  col=mix(col,glow,min(f,.75)*(1.-sky));
 }
 if(rays>0.&&sunAmt>.3){
  vec4 sc=proj*vec4(transpose(mat3(camW))*SUN,0.);
  if(sc.w>0.){
   vec2 su=(vp.xy+(sc.xy/sc.w*.5+.5)*vp.zw)/res, stp=(su-uv)/10.;
   vec2 q=uv+stp*fract(ang); float acc=0.;
   for(int i=0;i<9;i++){q+=stp; vec2 c2=safe(q);
    float lum=dot(texture2D(tColor,c2).rgb,vec3(.3,.6,.1));
    acc+=max(step(.99999,texture2D(tDepth,c2).x)*.5,smoothstep(.65,1.,lum));}
   col+=vec3(1.,.7,.4)*acc/9.*pow(sunAmt,5.)*rays;
  }
 }
 if(bloom>0.){
  vec3 b=vec3(0.);
  for(int m=2;m<=5;m++){
   vec2 o=exp2(float(m))/res*.6;
   for(int i=0;i<4;i++){vec2 d=vec2(i<2?-1.:1.,mod(float(i),2.)<1.?-1.:1.);
    b+=max(textureLod(tColor,safe(uv+d*o),float(m)).rgb-1.2,0.);}
  }
  col+=b*.25*bloom;
 }
 gl_FragColor=vec4(col,alpha);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
}`});
const quad=new THREE.Mesh(new THREE.PlaneGeometry(2,2),quadMat); quad.frustumCulled=false;
const quadScene=new THREE.Scene(); quadScene.add(quad);
const prev=new Map(), vpNow=new THREE.Matrix4(); let frame=0;
quad.onBeforeRender=(r,s,cam)=>{
 if(cam.viewport) u.vp.value.copy(cam.viewport); else u.vp.value.set(0,0,rt.width,rt.height);
 u.proj.value.copy(cam.projectionMatrix); u.invProj.value.copy(cam.projectionMatrixInverse);
 u.camW.value.copy(cam.matrixWorld);
 vpNow.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse);
 let e=prev.get(cam); if(!e) prev.set(cam,e={m:new THREE.Matrix4(),f:-9});
 if(frame-e.f>1) e.m.copy(vpNow); e.f=frame; const last=e.m;
 u.reproj.value.copy(vpNow).invert().premultiply(last); // current NDC -> previous clip
 last.copy(vpNow); quadMat.uniformsNeedUpdate=true;
};
function target(w,h){
 if(rt&&rt.width===w&&rt.height===h) return;
 if(rt){rt.dispose();rt.depthTexture.dispose();}
 rt=new THREE.WebGLRenderTarget(w,h,{type:THREE.HalfFloatType,samples:0,
  generateMipmaps:false,minFilter:THREE.LinearFilter,
  depthTexture:new THREE.DepthTexture(w,h,THREE.UnsignedIntType)});
 u.tColor.value=rt.texture; u.tDepth.value=rt.depthTexture; u.res.value.set(w,h);
}


  // splats skip the depth buffer by default; the effects need it
  function depth(on) {
    if (spark?.material) spark.material.depthWrite = on;
    vsplat?.traverse((o) => { for (const m of [].concat(o.material || [])) m.depthWrite = on; });
  }

  return {
    post,
    settings: { depthBlur: true, motionBlur: true, shadows: true, exposure: 1 },
    bind(importer) { this.importer = importer; },
    enhanceObject(root) { root?.traverse((o) => { if (o.isMesh) o.castShadow = o.receiveShadow = true; }); return root; },
    setHasSpzScene(has) { this.has = has; ground.visible = sky.visible = !has && !isAR; catcher.visible = !!has || isAR; },
    setARMode(on) { isAR = !!on; this.setHasSpzScene(this.has); },
    setShadowsEnabled(v) { sun.castShadow = !!v; },
    setDepthBlurEnabled(v) { post.dof.on = !!v; },
    setMotionBlurEnabled(v) { post.mb.on = !!v; },
    setExposure() {},
    resize() {},
    update(dt, headPos, headFwd, entities = []) {
      spark = this.importer?.spark; vsplat = this.importer?.vsplatModel;
      camera.getWorldPosition(eye); camera.getWorldQuaternion(q); camera.getWorldDirection(fwd);
      const turn = q.angleTo(lastQ) / dt, walk = eye.distanceTo(lastEye) / dt;
      lastQ.copy(q); lastEye.copy(eye);
      const want = frame < 10 ? 0 : THREE.MathUtils.clamp(Math.max((turn - 0.9) / 1.5, (walk - 0.7) / 0.8), 0, 1);
      fast += (want - fast) * Math.min(1, dt * 15);
    },
    render() {
      frame++;
      renderer.shadowMap.needsUpdate = frame % 3 === 0;
      u.fog.value = post.fog.on && !isAR ? post.fog.v : 0;
      u.rays.value = post.ray.on && !isAR ? post.ray.v : 0;
      u.mb.value = post.mb.on && fast > 0.03 ? Math.min(1, post.mb.v * fast * 1.6) : 0;
      u.dof.value = post.dof.on ? post.dof.v : 0;
      u.ao.value = post.ao.on ? post.ao.v : 0;
      u.skyDof.value = !this.has && !isAR ? 1 : 0;
      const use = (u.mb.value || u.dof.value || u.ao.value || u.fog.value || u.rays.value);
      depth(!!use);
      if (spark && 'encodeLinear' in spark) spark.encodeLinear = !!use;
      if (!use) { renderer.render(scene, camera); return; }
      const out = renderer.getRenderTarget();
      if (out) target(out.width, out.height);
      else { renderer.getDrawingBufferSize(size); target(size.x, size.y); }
      renderer.setRenderTarget(rt); renderer.render(scene, camera);
      renderer.setRenderTarget(out); renderer.render(quadScene, camera);
    }
  };
}

export function initRealism(APP, importer) {
  const { scene, camera, renderer } = APP;
  APP.visuals.bind(importer);
  const fx = {
    look:    { n: 'Camera look (grain, vignette)', on: true,  v: 0.4 },
    light:   { n: 'Warm window light on splat',    on: true,  v: 0.5 },
    shadow:  { n: 'Contact shadows',               on: true,  v: 0.6 },
    ...APP.visuals.post,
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
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 683;
  const g = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.48, 0.64),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, depthTest: false, transparent: true }));
  panel.renderOrder = 10000; panel.visible = false;
  uiScene.add(panel);
  const list = Object.values(fx);
  function draw() {
    g.fillStyle = '#111a2b'; g.fillRect(0, 0, 512, 683);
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
      const f = hit && list[Math.floor(((1 - hit.uv.y) * 683 - 8) / 75)];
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
    const f = [fx.ao, fx.dof, fx.mb].find((e) => e.on);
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
    updatePanel();
  });
  return fx;
}
