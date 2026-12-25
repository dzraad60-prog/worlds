import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import * as SparkMod from '@sparkjsdev/spark';
import * as SplatEngine from '@viggle/splat-engine-three';

const { SparkRenderer, SplatMesh } = SparkMod;

export const LITE_PRESETS = {
  'ultra-lite': {
    minSortIntervalMs: 55,
    maxStdDev: Math.sqrt(1.9),
    maxPixelRadius: 42,
    minAlpha: 10 / 255,
    clipXY: 1.08,
    lodSplatCount: 140000,
    lodSplatScale: 1.0,
    lodRenderScale: 0.9,
    coneFov0: 64,
    coneFov: 96,
    coneFoveate: 1.0,
    outsideFoveate: 0.28,
    behindFoveate: 0.08,
    focalAdjustment: 1.0,
    pagedExtSplats: true,
    maxSh: 0
  },
  lite: {
    minSortIntervalMs: 36,
    maxStdDev: Math.sqrt(2.2),
    maxPixelRadius: 56,
    minAlpha: 6 / 255,
    clipXY: 1.16,
    lodSplatCount: 260000,
    lodSplatScale: 1.0,
    lodRenderScale: 1.0,
    coneFov0: 76,
    coneFov: 112,
    coneFoveate: 1.0,
    outsideFoveate: 0.4,
    behindFoveate: 0.14,
    focalAdjustment: 1.0,
    pagedExtSplats: true,
    maxSh: 1
  },
  balanced: {
    minSortIntervalMs: 24,
    maxStdDev: Math.sqrt(2.4),
    maxPixelRadius: 72,
    minAlpha: 4 / 255,
    clipXY: 1.22,
    lodSplatCount: 420000,
    lodSplatScale: 1.0,
    lodRenderScale: 1.0,
    coneFov0: 82,
    coneFov: 120,
    coneFoveate: 0.85,
    outsideFoveate: 0.5,
    behindFoveate: 0.18,
    focalAdjustment: 1.0,
    pagedExtSplats: true,
    maxSh: 1
  }
};

// ============================================================================
// BONE NORMALIZATION & RETARGETING HELPERS
// ============================================================================
const BONE_ALIASES = [
  ['hips', /^(hips|pelvis|root_?hip|j_bip_c_hips|hip)$/],
  ['spine', /^(spine|spine0?1|spine_?01|j_bip_c_spine|torso)$/],
  ['spine1', /^(spine1|spine0?2|spine_?02|j_bip_c_chest|chest_?lower)$/],
  ['spine2', /^(spine2|spine0?3|spine_?03|chest|upperchest|j_bip_c_upperchest)$/],
  ['neck', /^(neck|neck0?1|neck_?01|j_bip_c_neck)$/],
  ['head', /^(head|j_bip_c_head)$/],
  ['leftShoulder', /^(leftshoulder|shoulder_?l|clavicle_?l|l_?clavicle|j_bip_l_shoulder)$/],
  ['leftUpperArm', /^(leftarm|leftupperarm|upperarm_?l|upper_?arm_?l|l_?upperarm|arm_?l|j_bip_l_upperarm)$/],
  ['leftLowerArm', /^(leftforearm|leftlowerarm|lowerarm_?l|forearm_?l|l_?forearm|j_bip_l_lowerarm)$/],
  ['leftHand', /^(lefthand|hand_?l|l_?hand|wrist_?l|j_bip_l_hand)$/],
  ['rightShoulder', /^(rightshoulder|shoulder_?r|clavicle_?r|r_?clavicle|j_bip_r_shoulder)$/],
  ['rightUpperArm', /^(rightarm|rightupperarm|upperarm_?r|upper_?arm_?r|r_?upperarm|arm_?r|j_bip_r_upperarm)$/],
  ['rightLowerArm', /^(rightforearm|rightlowerarm|lowerarm_?r|forearm_?r|r_?forearm|j_bip_r_lowerarm)$/],
  ['rightHand', /^(righthand|hand_?r|r_?hand|wrist_?r|j_bip_r_hand)$/],
  ['leftUpperLeg', /^(leftupleg|leftupperleg|thigh_?l|l_?thigh|upleg_?l|j_bip_l_upperleg)$/],
  ['leftLowerLeg', /^(leftleg|leftlowerleg|calf_?l|shin_?l|l_?calf|leg_?l|j_bip_l_lowerleg)$/],
  ['leftFoot', /^(leftfoot|foot_?l|l_?foot|j_bip_l_foot)$/],
  ['leftToe', /^(lefttoebase|lefttoe|toe_?l|l_?toe|ball_?l|j_bip_l_toebase)$/],
  ['rightUpperLeg', /^(rightupleg|rightupperleg|thigh_?r|r_?thigh|upleg_?r|j_bip_r_upperleg)$/],
  ['rightLowerLeg', /^(rightleg|rightlowerleg|calf_?r|shin_?r|r_?calf|leg_?r|j_bip_r_lowerleg)$/],
  ['rightFoot', /^(rightfoot|foot_?r|r_?foot|j_bip_r_foot)$/],
  ['rightToe', /^(righttoebase|righttoe|toe_?r|r_?toe|ball_?r|j_bip_r_toebase)$/]
];

function canonicalBoneKey(rawName) {
  let s = String(rawName || '').toLowerCase().trim()
    .replace(/^.*\|/, '')
    .replace(/^mixamorig\d*[:_]?/, '')
    .replace(/^cc_base_/, '')
    .replace(/^def[-_]/, '')
    .replace(/^valvebiped_bip01_/, '')
    .replace(/^armature[:_|\/]/, '')
    .replace(/[\.\-\s]+/g, '_');

  for (const [key, re] of BONE_ALIASES) {
    if (re.test(s)) return key;
  }
  const fingerSide = /(^|_)(left|l)(_|$)/.test(s) ? 'left' : (/(^|_)(right|r)(_|$)/.test(s) ? 'right' : null);
  if (fingerSide) {
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky', 'little']) {
      if (s.includes(f)) {
        const idxMatch = s.match(/([1-4])(?:_?end)?$/);
        const fNorm = f === 'little' ? 'pinky' : f;
        return `${fingerSide}_${fNorm}_${idxMatch ? idxMatch[1] : '1'}`;
      }
    }
  }
  return s;
}

function captureRestPose(root) {
  root.updateMatrixWorld(true);
  const byKey = new Map();
  const byName = new Map();
  const bones = [];

  root.traverse((obj) => {
    if (!obj.isBone) return;
    const key = canonicalBoneKey(obj.name);
    const wq = new THREE.Quaternion();
    const wp = new THREE.Vector3();
    obj.getWorldQuaternion(wq);
    obj.getWorldPosition(wp);
    const entry = {
      bone: obj,
      name: obj.name,
      key,
      restLocalPos: obj.position.clone(),
      restLocalQuat: obj.quaternion.clone(),
      restWorldQuat: wq,
      restWorldQuatInv: wq.clone().invert(),
      restWorldPos: wp,
      parentWorldQuatInv: obj.parent
        ? obj.parent.getWorldQuaternion(new THREE.Quaternion()).invert()
        : new THREE.Quaternion()
    };
    bones.push(entry);
    byName.set(obj.name, entry);
    if (!byKey.has(key)) byKey.set(key, entry);
  });

  const hips = byKey.get('hips');
  const hipsHeight = hips ? Math.max(0.2, hips.restWorldPos.y) : 1.0;
  return { bones, byKey, byName, hipsHeight };
}

function createCheckeredSphereTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 512, 256);
  grad.addColorStop(0, '#0ea5e9');
  grad.addColorStop(0.5, '#38bdf8');
  grad.addColorStop(1, '#14b8a6');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 256);

  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 5;
  for (let x = 0; x <= 512; x += 64) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 256); ctx.stroke();
  }
  for (let y = 0; y <= 256; y += 64) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(512, y); ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillRect(0, 122, 512, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ============================================================================
// IMPORT MANAGER (SPZ + VSPLAT RETARGETING + SELECTABLE SCENE REGISTRY)
// ============================================================================
export class ImportManager {
  constructor({
    scene,
    renderer,
    camera,
    isQuest = false,
    onStatus = () => {},
    onError = () => {},
    onCatalogChange = () => {},
    onSceneChange = () => {},
    onDiag = () => {}
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.isQuest = isQuest;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onCatalogChange = onCatalogChange;
    this.onSceneChange = onSceneChange;
    this.onDiag = onDiag;

    this.gltfLoader = new GLTFLoader();
    this.fbxLoader = new FBXLoader();
    this.sphereTex = createCheckeredSphereTexture();

    // ---- SPZ / Spark Lite Performance State ----
    this.spark = null;
    this.activeSpz = null;
    this.activeSpzName = '';
    this.sparkPreset = isQuest ? 'ultra-lite' : 'lite';
    this.sparkConfig = { ...LITE_PRESETS[this.sparkPreset] };
    this.spzTransform = {
      x: 0,
      y: 0,
      z: 0,
      rotYDeg: 0,
      scale: 1,
      flipped: false
    };

    // ---- VSplat + Skeleton Retargeting State ----
    this.vsplatGroup = new THREE.Group();
    this.vsplatGroup.name = 'VSPLAT_RETARGET_ROOT';
    this.vsplatGroup.position.set(0, 0, -1.75);
    this.scene.add(this.vsplatGroup);

    this.skeletonRoot = null;
    this.skeletonRest = null;
    this.skeletonVisible = true;
    this.skeletonYawOffset = 0;

    this.vsplatInstance = null;
    this.vsplatKind = null;
    this.vsplatMixer = null;
    this.activeAction = null;
    this.retargetedClips = [];
    this.animPlaying = true;
    this.animSpeed = 1.0;
    this.sourceAnimUrl = null;
    this.vsplatBytes = null;
    this.vsplatName = '';
    this._vsplatBlobUrl = null;
    this.lastVsplatDiag = '';

    // ---- Spawnable GLB Catalog & Scene Selection ----
    this.modelCatalog = new Map();
    this.sceneItems = new Map(); // id -> { id, label, type, object, defaultPos, defaultQuat, defaultScale, entity? }
    this.selectedId = null;
    this.moveSelectedMode = false;
    this._entitySeq = 1;

    // Selection wireframe helper
    this._selBox = new THREE.Box3();
    this._selHelper = new THREE.Box3Helper(this._selBox, 0x38bdf8);
    this._selHelper.visible = false;
    this._selHelper.renderOrder = 990;
    this.scene.add(this._selHelper);

    this._initSparkRenderer();
  }

  // --------------------------------------------------------------------------
  // 0. DIAGNOSTICS FOR @viggle/splat-engine-three
  // --------------------------------------------------------------------------
  inspectSplatEngine() {
    const keys = Object.keys(SplatEngine || {});
    const details = keys.map((k) => {
      const val = SplatEngine[k];
      if (typeof val === 'function') {
        const sig = val.toString().replace(/\s+/g, ' ').slice(0, 140);
        const statics = Object.getOwnPropertyNames(val)
          .filter((p) => !['length', 'name', 'prototype', 'arguments', 'caller'].includes(p));
        return `• ${k} (fn/class) statics=[${statics.join(',')}] :: ${sig}`;
      }
      if (val && typeof val === 'object') {
        return `• ${k} (obj) keys=[${Object.keys(val).slice(0, 12).join(',')}]`;
      }
      return `• ${k} (${typeof val})`;
    });
    const report = `@viggle/splat-engine-three exports (${keys.length}):\n` + details.join('\n');
    this.lastVsplatDiag = report;
    console.info('[VSplat Engine Inspect]\n' + report);
    this.onDiag(report);
    return report;
  }

  // --------------------------------------------------------------------------
  // 1. SPARK RENDERER (CUSTOMIZED LITE PERFORMANCE)
  // --------------------------------------------------------------------------
  _initSparkRenderer() {
    if (!SparkRenderer) {
      this.onError(new Error('SparkRenderer unavailable from @sparkjsdev/spark'));
      return;
    }
    try {
      this.spark = new SparkRenderer({
        renderer: this.renderer,
        preUpdate: true,
        sortRadial: true,
        focalAdjustment: 1,
        preBlurAmount: 0,
        blurAmount: 0,
        ...this.sparkConfig
      });
      this.spark.renderOrder = -10;
      this.scene.add(this.spark);
    } catch (err) {
      this.onError(err);
    }
  }

  applyLitePreset(presetName) {
    const preset = LITE_PRESETS[presetName];
    if (!preset) return;
    this.sparkPreset = presetName;
    Object.assign(this.sparkConfig, preset);
    this._syncSparkProps();
    this.onStatus(`SPZ preset: ${presetName}`);
  }

  setSparkParam(key, value) {
    if (!Number.isFinite(Number(value))) return;
    this.sparkConfig[key] = Number(value);
    this._syncSparkProps();
  }

  _syncSparkProps() {
    if (!this.spark) return;
    for (const [k, v] of Object.entries(this.sparkConfig)) {
      if (k in this.spark) {
        try { this.spark[k] = v; } catch (_) {}
      }
    }
  }

  // --------------------------------------------------------------------------
  // 2. SPZ / PLY / SPLAT IMPORTER
  // --------------------------------------------------------------------------
  async loadSpzFromFile(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    return this.loadSpzFromBytes(bytes, file.name);
  }

  async loadSpzFromBytes(bytes, fileName = 'scene.spz') {
    if (!SplatMesh) throw new Error('SplatMesh unavailable from @sparkjsdev/spark');
    this.onStatus(`Parsing SPZ (${fileName})...`);
    const splat = new SplatMesh({ fileBytes: bytes, fileName, lod: true });
    await splat.initialized;
    splat.frustumCulled = false;
    splat.renderOrder = -10;
    splat.traverse?.((n) => {
      n.renderOrder = -10;
      const mats = Array.isArray(n.material) ? n.material : (n.material ? [n.material] : []);
      for (const m of mats) {
        if (m) m.depthWrite = false;
      }
    });

    this.unloadSpz();
    this.activeSpz = splat;
    this.activeSpzName = fileName;
    this.scene.add(splat);
    this.applySpzTransform();
    this.snapSpzFloorToZero();

    this.registerSceneItem({
      id: 'scene_spz',
      label: `SPZ: ${fileName.replace(/\.[^.]+$/, '').slice(0, 14)}`,
      type: 'spz',
      object: splat
    });
    this.selectItem('scene_spz');

    this.onStatus(`SPZ loaded (${fileName}) — ${this.sparkPreset}`);
    return splat;
  }

  unloadSpz() {
    if (this.activeSpz) {
      this.scene.remove(this.activeSpz);
      this.activeSpz.dispose?.();
      this.activeSpz = null;
      this.activeSpzName = '';
      this.unregisterSceneItem('scene_spz');
    }
  }

  applySpzTransform() {
    if (!this.activeSpz) return;
    const t = this.spzTransform;
    this.activeSpz.position.set(t.x, t.y, t.z);
    this.activeSpz.rotation.set(t.flipped ? Math.PI : 0, THREE.MathUtils.degToRad(t.rotYDeg), 0);
    this.activeSpz.scale.setScalar(t.scale);
    this.activeSpz.updateMatrixWorld(true);
  }

  syncSpzTransformFromObject() {
    if (!this.activeSpz) return;
    this.spzTransform.x = Number(this.activeSpz.position.x.toFixed(2));
    this.spzTransform.y = Number(this.activeSpz.position.y.toFixed(2));
    this.spzTransform.z = Number(this.activeSpz.position.z.toFixed(2));
    this.spzTransform.rotYDeg = Math.round(THREE.MathUtils.radToDeg(this.activeSpz.rotation.y));
    this.spzTransform.scale = Number(this.activeSpz.scale.x.toFixed(2));
  }

  flipSpz() {
    this.spzTransform.flipped = !this.spzTransform.flipped;
    this.applySpzTransform();
    this.snapSpzFloorToZero();
    return this.spzTransform;
  }

  snapSpzFloorToZero() {
    if (!this.activeSpz) return this.spzTransform;
    this.activeSpz.position.y = 0;
    this.activeSpz.updateMatrixWorld(true);
    let box = null;
    try {
      if (typeof this.activeSpz.getBoundingBox === 'function') box = this.activeSpz.getBoundingBox();
    } catch (_) {}
    if (!box || box.isEmpty()) box = new THREE.Box3().setFromObject(this.activeSpz);
    if (box && !box.isEmpty() && Number.isFinite(box.min.y)) {
      this.spzTransform.y = Number((-box.min.y * this.spzTransform.scale).toFixed(2));
      this.applySpzTransform();
      this.onStatus(`SPZ floor snapped to Y=0 (${this.spzTransform.y.toFixed(2)}m)`);
    }
    return this.spzTransform;
  }

  // --------------------------------------------------------------------------
  // 3. SKELETON.GLB LOADER & ROBUST VSPLAT LOADER
  // --------------------------------------------------------------------------
  async loadSkeletonFromUrl(url = './assets/models/skeleton.glb') {
    this.onStatus(`Loading skeleton: ${url}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Skeleton not found (${res.status}): ${url}`);
    return this.loadSkeletonFromBytes(await res.arrayBuffer(), url.split('/').pop() || 'skeleton.glb');
  }

  async loadSkeletonFromFile(file) {
    if (!file) return null;
    return this.loadSkeletonFromBytes(await file.arrayBuffer(), file.name);
  }

  async loadSkeletonFromBytes(bytes, name = 'skeleton.glb') {
    const gltf = await new Promise((resolve, reject) => {
      this.gltfLoader.parse(bytes.slice(0), '', resolve, reject);
    });

    if (this.skeletonRoot) {
      this.vsplatGroup.remove(this.skeletonRoot);
      this.skeletonRoot = null;
      this.skeletonRest = null;
      if (this.vsplatMixer) {
        this.vsplatMixer.stopAllAction();
        this.vsplatMixer = null;
      }
    }

    const root = gltf.scene;
    root.name = 'TARGET_SKELETON_ROOT';
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) {
      const sz = new THREE.Vector3();
      box.getSize(sz);
      if (sz.y > 0.01 && (sz.y < 0.7 || sz.y > 3.0)) root.scale.multiplyScalar(1.7 / sz.y);
      root.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(root);
      if (Number.isFinite(box2.min.y)) root.position.y -= box2.min.y;
    }

    root.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          m.transparent = true;
          m.opacity = this.vsplatInstance ? 0.14 : 0.85;
        }
      }
    });
    root.visible = this.skeletonVisible;

    this.vsplatGroup.add(root);
    this.skeletonRoot = root;
    this.skeletonRest = captureRestPose(root);
    this.vsplatMixer = new THREE.AnimationMixer(root);

    if (gltf.animations?.length) {
      this.retargetedClips = gltf.animations.slice();
      this.playClip(0);
    }

    if (this.vsplatInstance) this._bindVsplatToSkeleton();

    this.onStatus(`Skeleton loaded: ${name} (${this.skeletonRest.bones.length} bones)`);
    return this.skeletonRest;
  }

  setSkeletonVisible(visible) {
    this.skeletonVisible = !!visible;
    if (this.skeletonRoot) this.skeletonRoot.visible = this.skeletonVisible;
  }

  rotateVsplatYaw90() {
    this.skeletonYawOffset += Math.PI * 0.5;
    this.vsplatGroup.rotation.y = this.skeletonYawOffset;
  }

  async loadVsplatFromFile(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    return this.loadVsplatFromBytes(bytes, file.name);
  }

  async loadVsplatFromBytes(bytes, name = 'character.vsplat') {
    this.vsplatBytes = bytes;
    this.vsplatName = name;
    this.onStatus(`Loading VSplat (${name})...`);

    const mod = SplatEngine || {};
    const exportKeys = Object.keys(mod);
    const diag = this.inspectSplatEngine();
    const errors = [];

    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const blobUrl = URL.createObjectURL(blob);

    // Helper: try each candidate factory cleanly without passing bogus options
    // that trigger internal undefined bodyParts / skeleton errors.
    let instance = null;
    let kind = '';

    const tryAttempt = async (label, fn) => {
      if (instance) return;
      try {
        const res = await fn();
        if (res) {
          instance = res;
          kind = label;
        }
      } catch (err) {
        errors.push(`${label}: ${err?.message || err}`);
        console.warn(`[VSplat attempt "${label}" failed]`, err);
      }
    };

    // Pattern 1: Viggle Character API (note: expects THREE.Scene or Viggle Scene, NOT a plain THREE.Group with {fileName})
    if (mod.Character) {
      if (typeof mod.Character.load === 'function') {
        await tryAttempt('Character.load(scene, url)', () => mod.Character.load(this.scene, blobUrl));
        await tryAttempt('Character.load(url)', () => mod.Character.load(blobUrl));
      }
      if (typeof mod.Character.fromBytes === 'function') {
        await tryAttempt('Character.fromBytes(bytes)', () => mod.Character.fromBytes(bytes));
      }
      if (typeof mod.Character.fromUrl === 'function') {
        await tryAttempt('Character.fromUrl(url)', () => mod.Character.fromUrl(blobUrl));
      }
    }

    // Pattern 2: Vsplat / VsplatModel / SplatCharacter / VsplatCharacter
    for (const clsName of ['Vsplat', 'VsplatModel', 'VsplatMesh', 'SplatCharacter', 'VsplatCharacter', 'ViggleSplat', 'GaussianCharacter']) {
      const Cls = mod[clsName];
      if (!Cls) continue;
      if (typeof Cls.load === 'function') {
        await tryAttempt(`${clsName}.load(url)`, () => Cls.load(blobUrl));
        await tryAttempt(`${clsName}.load(bytes)`, () => Cls.load(bytes));
        await tryAttempt(`${clsName}.load(scene, url)`, () => Cls.load(this.scene, blobUrl));
      }
      if (typeof Cls.fromBuffer === 'function') {
        await tryAttempt(`${clsName}.fromBuffer(bytes)`, () => Cls.fromBuffer(bytes));
      }
      if (typeof Cls.parse === 'function') {
        await tryAttempt(`${clsName}.parse(bytes)`, () => Cls.parse(bytes));
      }
      if (typeof Cls === 'function') {
        await tryAttempt(`new ${clsName}(bytes)`, async () => {
          const obj = new Cls(bytes);
          await obj.ready; await obj.initialized;
          return obj;
        });
        await tryAttempt(`new ${clsName}({ url })`, async () => {
          const obj = new Cls({ url: blobUrl, renderer: this.renderer });
          await obj.ready; await obj.initialized;
          return obj;
        });
      }
    }

    // Pattern 3: Standalone loader/parser functions
    for (const fnName of ['loadVsplat', 'parseVsplat', 'loadCharacter', 'createVsplat', 'createCharacter', 'readVsplat']) {
      const fn = mod[fnName];
      if (typeof fn !== 'function') continue;
      await tryAttempt(`${fnName}(bytes)`, () => fn(bytes));
      await tryAttempt(`${fnName}(Uint8Array)`, () => fn(new Uint8Array(bytes)));
      await tryAttempt(`${fnName}(url)`, () => fn(blobUrl));
      await tryAttempt(`${fnName}(scene, url)`, () => fn(this.scene, blobUrl));
    }

    // Pattern 4: Fallback — try Spark SplatMesh ONLY if file is actually a standard SPZ/PLY/SPLAT renamed to .vsplat
    if (!instance && SplatMesh && /\.spz$|\.ply$|\.splat$/i.test(name)) {
      await tryAttempt('Spark.SplatMesh', async () => {
        const s = new SplatMesh({ fileBytes: bytes, fileName: name, lod: true });
        await s.initialized;
        return s;
      });
    }

    if (!instance) {
      URL.revokeObjectURL(blobUrl);
      const summary = [
        `Could not load "${name}" with @viggle/splat-engine-three.`,
        errors.length ? `Attempt errors:\n  - ${errors.slice(0, 6).join('\n  - ')}` : 'No compatible loader method matched.',
        `Export keys: [${exportKeys.join(', ')}]`,
        `Tip: Check the VSplat Diagnostics box in the Tools panel (or paste the VSplat loader lines from your old teacher.js so we match the exact call).`
      ].join('\n');
      this.onDiag(summary + '\n\n' + diag);
      throw new Error(`VSplat load failed. Exports: ${exportKeys.slice(0, 8).join(', ')}. See Tools > Diagnostics.`);
    }

    this.unloadVsplat();
    this.vsplatInstance = instance;
    this.vsplatKind = kind;
    this._vsplatBlobUrl = blobUrl;

    // Attach rendered object into our movable/resizable vsplatGroup
    const obj3d = instance.object3D || instance.mesh || instance.group || instance.root || (instance.isObject3D ? instance : null);
    if (obj3d && obj3d !== this.vsplatGroup) {
      if (obj3d.parent && obj3d.parent !== this.vsplatGroup) obj3d.parent.remove(obj3d);
      this.vsplatGroup.add(obj3d);
    }

    try {
      this._bindVsplatToSkeleton();
    } catch (bindErr) {
      console.warn('[VSplat] Loaded, but skeleton bind skipped:', bindErr);
    }

    this.registerSceneItem({
      id: 'scene_vsplat',
      label: `VSplat: ${name.replace(/\.[^.]+$/, '').slice(0, 12)}`,
      type: 'vsplat',
      object: this.vsplatGroup
    });
    this.selectItem('scene_vsplat');

    this.onStatus(`VSplat loaded (${name}) via ${kind}`);
    return instance;
  }

  _bindVsplatToSkeleton() {
    if (!this.vsplatInstance || !this.skeletonRoot) return;
    this.skeletonRoot.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) { m.transparent = true; m.opacity = 0.14; }
      }
    });
    if (typeof this.vsplatInstance.bindSkeleton === 'function') {
      this.vsplatInstance.bindSkeleton(this.skeletonRoot);
    } else if (typeof this.vsplatInstance.setSkeleton === 'function') {
      this.vsplatInstance.setSkeleton(this.skeletonRest?.bones?.map((b) => b.bone) || []);
    }
  }

  unloadVsplat() {
    if (this.vsplatInstance) {
      const obj3d = this.vsplatInstance.object3D || this.vsplatInstance.mesh || this.vsplatInstance.group || this.vsplatInstance.root || (this.vsplatInstance.isObject3D ? this.vsplatInstance : null);
      if (obj3d?.parent) obj3d.parent.remove(obj3d);
      this.vsplatInstance.dispose?.();
      this.vsplatInstance = null;
      this.unregisterSceneItem('scene_vsplat');
    }
    if (this._vsplatBlobUrl) {
      URL.revokeObjectURL(this._vsplatBlobUrl);
      this._vsplatBlobUrl = null;
    }
  }

  // --------------------------------------------------------------------------
  // 4. FBX / GLB ANIMATION RETARGETING
  // --------------------------------------------------------------------------
  async loadAnimationFromFile(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    return this.loadAnimationFromBytes(bytes, file.name);
  }

  async loadAnimationFromBytes(bytes, fileName = 'anim.fbx') {
    if (!this.skeletonRoot || !this.skeletonRest) {
      throw new Error('Load skeleton.glb before importing an animation.');
    }
    const lower = fileName.toLowerCase();
    let srcRoot = null;
    let clips = [];

    if (lower.endsWith('.fbx')) {
      srcRoot = this.fbxLoader.parse(bytes.slice(0), '');
      clips = srcRoot.animations || [];
    } else {
      const gltf = await new Promise((resolve, reject) => {
        this.gltfLoader.parse(bytes.slice(0), '', resolve, reject);
      });
      srcRoot = gltf.scene;
      clips = gltf.animations || [];
    }

    if (!clips.length) throw new Error(`No animation clips found inside ${fileName}`);

    if (this.sourceAnimUrl) URL.revokeObjectURL(this.sourceAnimUrl);
    this.sourceAnimUrl = URL.createObjectURL(new Blob([bytes]));
    if (typeof this.vsplatInstance?.loadAnimation === 'function') {
      try { await this.vsplatInstance.loadAnimation(this.sourceAnimUrl, fileName); } catch (_) {}
    }

    this.retargetedClips = clips.map((clip) => this.retargetClipToSkeleton(clip, srcRoot));
    this.playClip(0);
    this.onStatus(`Retargeted ${this.retargetedClips.length} clip(s) from ${fileName}`);
    return this.retargetedClips;
  }

  retargetClipToSkeleton(clip, srcRoot) {
    const srcRest = captureRestPose(srcRoot);
    const dstRest = this.skeletonRest;
    const scaleFactor = THREE.MathUtils.clamp(dstRest.hipsHeight / Math.max(0.1, srcRest.hipsHeight), 0.001, 20.0);

    const tracksBySrc = new Map();
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot < 0) continue;
      const nodeName = track.name.slice(0, dot);
      if (!tracksBySrc.has(nodeName)) tracksBySrc.set(nodeName, true);
    }

    const pairs = [];
    for (const [srcName, srcEntry] of srcRest.byName.entries()) {
      const dstEntry = dstRest.byKey.get(srcEntry.key) || dstRest.byName.get(srcName);
      if (dstEntry && tracksBySrc.has(srcName)) pairs.push({ srcEntry, dstEntry });
    }

    const sampleRate = 30;
    const duration = Math.max(0.033, clip.duration);
    const frameCount = Math.min(900, Math.max(2, Math.ceil(duration * sampleRate) + 1));
    const sampleTimes = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) sampleTimes[i] = (i / (frameCount - 1)) * duration;

    const srcMixer = new THREE.AnimationMixer(srcRoot);
    srcMixer.clipAction(clip).play();

    const rotBuffers = pairs.map(() => new Float32Array(frameCount * 4));
    const hipsPair = pairs.find((p) => p.dstEntry.key === 'hips') || null;
    const hipsPosBuf = hipsPair ? new Float32Array(frameCount * 3) : null;

    const srcAnimQ = new THREE.Quaternion();
    const srcWorldDelta = new THREE.Quaternion();
    const dstNewWorldQ = new THREE.Quaternion();
    const dstNewLocalQ = new THREE.Quaternion();
    const tmpPos = new THREE.Vector3();

    for (let fi = 0; fi < frameCount; fi++) {
      srcMixer.setTime(sampleTimes[fi]);
      srcRoot.updateMatrixWorld(true);
      for (let pi = 0; pi < pairs.length; pi++) {
        const { srcEntry, dstEntry } = pairs[pi];
        srcEntry.bone.getWorldQuaternion(srcAnimQ);
        srcWorldDelta.copy(srcAnimQ).multiply(srcEntry.restWorldQuatInv);
        dstNewWorldQ.copy(srcWorldDelta).multiply(dstEntry.restWorldQuat);
        dstNewLocalQ.copy(dstEntry.parentWorldQuatInv).multiply(dstNewWorldQ).normalize();
        const off = fi * 4;
        rotBuffers[pi][off] = dstNewLocalQ.x;
        rotBuffers[pi][off + 1] = dstNewLocalQ.y;
        rotBuffers[pi][off + 2] = dstNewLocalQ.z;
        rotBuffers[pi][off + 3] = dstNewLocalQ.w;
      }
      if (hipsPair && hipsPosBuf) {
        hipsPair.srcEntry.bone.getWorldPosition(tmpPos);
        tmpPos.sub(hipsPair.srcEntry.restWorldPos).multiplyScalar(scaleFactor).add(hipsPair.dstEntry.restLocalPos);
        const off = fi * 3;
        hipsPosBuf[off] = tmpPos.x; hipsPosBuf[off + 1] = tmpPos.y; hipsPosBuf[off + 2] = tmpPos.z;
      }
    }

    srcMixer.stopAllAction();
    srcMixer.uncacheRoot(srcRoot);

    const outTracks = pairs.map((p, pi) =>
      new THREE.QuaternionKeyframeTrack(`${p.dstEntry.name}.quaternion`, sampleTimes, rotBuffers[pi])
    );
    if (hipsPair && hipsPosBuf) {
      outTracks.push(new THREE.VectorKeyframeTrack(`${hipsPair.dstEntry.name}.position`, sampleTimes, hipsPosBuf));
    }
    return new THREE.AnimationClip(clip.name + '_retargeted', duration, outTracks);
  }

  playClip(index = 0) {
    if (!this.vsplatMixer || !this.retargetedClips[index]) return;
    if (this.activeAction) this.activeAction.fadeOut(0.2);
    const clip = this.retargetedClips[index];
    this.activeAction = this.vsplatMixer.clipAction(clip);
    this.activeAction.reset().fadeIn(0.2).play();
    this.animPlaying = true;
    if (typeof this.vsplatInstance?.playAnimation === 'function') {
      try { this.vsplatInstance.playAnimation(clip.name, { loop: true }); } catch (_) {}
    }
  }

  setAnimPlaying(playing) {
    this.animPlaying = !!playing;
    if (this.activeAction) this.activeAction.paused = !this.animPlaying;
  }

  resetCharacterPose() {
    if (!this.skeletonRest) return;
    if (this.vsplatMixer) this.vsplatMixer.stopAllAction();
    this.activeAction = null;
    for (const entry of this.skeletonRest.bones) {
      entry.bone.position.copy(entry.restLocalPos);
      entry.bone.quaternion.copy(entry.restLocalQuat);
    }
    this.skeletonRoot.updateMatrixWorld(true);
    this._pushBonePoseToVsplat();
  }

  _pushBonePoseToVsplat() {
    if (!this.vsplatInstance || !this.skeletonRest) return;
    const boneList = this.skeletonRest.bones.map((b) => b.bone);
    try {
      if (typeof this.vsplatInstance.updateSkeleton === 'function') this.vsplatInstance.updateSkeleton(boneList);
      else if (typeof this.vsplatInstance.syncSkeleton === 'function') this.vsplatInstance.syncSkeleton(boneList);
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // 5. UNIFIED SCENE ITEM SELECTION / RESIZE / ROTATE / DELETE
  // --------------------------------------------------------------------------
  registerSceneItem({ id, label, type, object, entity = null }) {
    this.sceneItems.set(id, {
      id,
      label,
      type,
      object,
      entity,
      defaultPos: object.position.clone(),
      defaultQuat: object.quaternion.clone(),
      defaultScale: object.scale.clone()
    });
    this.onSceneChange();
  }

  unregisterSceneItem(id) {
    if (!this.sceneItems.has(id)) return;
    this.sceneItems.delete(id);
    if (this.selectedId === id) {
      this.selectedId = null;
      this.moveSelectedMode = false;
      this._selHelper.visible = false;
    }
    this.onSceneChange();
  }

  getSelectableItems() {
    return Array.from(this.sceneItems.values());
  }

  selectItem(id) {
    if (id && !this.sceneItems.has(id)) id = null;
    this.selectedId = id;
    if (!id) this.moveSelectedMode = false;
    this.onSceneChange();
    return this.getSelectedItem();
  }

  getSelectedItem() {
    return this.selectedId ? this.sceneItems.get(this.selectedId) || null : null;
  }

  setMoveSelectedMode(enabled) {
    this.moveSelectedMode = !!enabled && !!this.getSelectedItem();
    this.onSceneChange();
    return this.moveSelectedMode;
  }

  scaleSelected(factor) {
    const item = this.getSelectedItem();
    if (!item?.object) return false;
    const next = THREE.MathUtils.clamp(item.object.scale.x * factor, 0.12, 6.0);
    item.object.scale.setScalar(next);
    item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.entity?.group?.userData) item.entity.group.userData._handCol = null;
    return true;
  }

  rotateSelectedY(deg) {
    const item = this.getSelectedItem();
    if (!item?.object) return false;
    item.object.rotateY(THREE.MathUtils.degToRad(deg));
    item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.type === 'vsplat') this.skeletonYawOffset = item.object.rotation.y;
    return true;
  }

  resetSelected() {
    const item = this.getSelectedItem();
    if (!item?.object) return false;
    item.object.position.copy(item.defaultPos);
    item.object.quaternion.copy(item.defaultQuat);
    item.object.scale.copy(item.defaultScale);
    item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.entity) {
      item.entity.floatingUntilGrab = true;
      item.entity.physics.vel.set(0, 0, 0);
      item.entity.physics.angVel.set(0, 0, 0);
    }
    return true;
  }

  deleteSelected(onRemoveEntity) {
    const item = this.getSelectedItem();
    if (!item) return false;
    if (item.type === 'spz') {
      this.unloadSpz();
      return true;
    }
    if (item.type === 'vsplat') {
      this.unloadVsplat();
      return true;
    }
    if (item.entity) {
      if (item.entity.group?.parent) item.entity.group.parent.remove(item.entity.group);
      onRemoveEntity?.(item.entity);
      this.unregisterSceneItem(item.id);
      return true;
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // 6. GLB MODEL IMPORTER & SPAWNABLE CATALOG (WITH FAST ANALYTIC COLLIDERS!)
  // --------------------------------------------------------------------------
  async importGlbToCatalog(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    const gltf = await new Promise((resolve, reject) => {
      this.gltfLoader.parse(bytes, '', resolve, reject);
    });
    const template = gltf.scene;
    const cleanLabel = file.name.replace(/\.glb$/i, '').slice(0, 16);
    const id = 'glb_' + cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + this.modelCatalog.size;

    this.modelCatalog.set(id, { id, label: cleanLabel, template, targetSize: 0.36 });
    this.onCatalogChange();
    this.onStatus(`Added "${cleanLabel}" to VR Toolbar!`);
    return id;
  }

  getCatalogEntries() {
    const builtins = [
      { id: 'builtin_sphere', label: 'Test Sphere', builtin: true },
      { id: 'builtin_cube', label: 'Cube', builtin: true },
      { id: 'builtin_cylinder', label: 'Cylinder', builtin: true },
      { id: 'builtin_torus', label: 'Torus', builtin: true }
    ];
    const customs = Array.from(this.modelCatalog.values()).map((e) => ({
      id: e.id,
      label: e.label,
      builtin: false
    }));
    return [...builtins, ...customs];
  }

  spawnEntity(id, position, { floating = true } = {}) {
    const group = new THREE.Group();
    const seq = this._entitySeq++;
    group.name = `SPAWN_${id}_${seq}`;

    let label = id;
    let mass = 1.0;
    let collider = null;

    if (id === 'builtin_sphere') {
      const r = 0.095;
      const mat = new THREE.MeshStandardMaterial({ map: this.sphereTex, roughness: 0.25, metalness: 0.12 });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 28, 20), mat);
      group.add(mesh);
      label = `Sphere #${seq}`;
      mass = 0.75;
      collider = { kind: 'sphere', radius: r };
    } else if (id === 'builtin_cube') {
      const s = 0.17;
      const mat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.35, metalness: 0.15 });
      group.add(new THREE.Mesh(new THREE.BoxGeometry(s, s, s), mat));
      label = `Cube #${seq}`;
      mass = 1.1;
      collider = { kind: 'box', half: new THREE.Vector3(s * 0.5, s * 0.5, s * 0.5) };
    } else if (id === 'builtin_cylinder') {
      const r = 0.072, h = 0.21;
      const mat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.32, metalness: 0.2 });
      group.add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 24), mat));
      label = `Cylinder #${seq}`;
      mass = 0.95;
      collider = { kind: 'cylinder', radius: r, halfH: h * 0.5 };
    } else if (id === 'builtin_torus') {
      const majorR = 0.095, tubeR = 0.032;
      const mat = new THREE.MeshStandardMaterial({ color: 0xa855f7, roughness: 0.28, metalness: 0.35 });
      group.add(new THREE.Mesh(new THREE.TorusGeometry(majorR, tubeR, 16, 32), mat));
      label = `Torus #${seq}`;
      mass = 0.7;
      collider = { kind: 'torus', majorR, tubeR };
    } else {
      const entry = this.modelCatalog.get(id);
      if (!entry) return null;
      const clone = entry.template.clone(true);
      clone.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(clone);
      let half = new THREE.Vector3(0.14, 0.14, 0.14);
      if (!box.isEmpty()) {
        const sz = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(sz);
        box.getCenter(center);
        const maxDim = Math.max(sz.x, sz.y, sz.z, 0.001);
        const scale = entry.targetSize / maxDim;
        clone.scale.multiplyScalar(scale);
        clone.position.sub(center.multiplyScalar(scale));
        half.copy(sz).multiplyScalar(scale * 0.5);
      }
      group.add(clone);
      label = `${entry.label} #${seq}`;
      mass = 1.25;
      collider = { kind: 'box', half };
    }

    if (position) {
      group.position.copy(position);
    } else {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
      const head = new THREE.Vector3();
      this.camera.getWorldPosition(head);
      group.position.copy(head).addScaledVector(fwd, 0.62);
      group.position.y = Math.max(0.45, Math.min(1.6, group.position.y - 0.12));
    }

    this.scene.add(group);
    const entity = {
      id: group.name,
      label,
      group,
      collider,
      grabbable: true,
      isHeld: false,
      heldBy: null,
      floatingUntilGrab: floating,
      physics: {
        enabled: true,
        gravity: !floating,
        mass,
        vel: new THREE.Vector3(),
        angVel: new THREE.Vector3()
      },
      meta: { isStatic: false, defaultGravity: true, defaultPhysicsEnabled: true }
    };

    this.registerSceneItem({ id: entity.id, label, type: 'model', object: group, entity });
    return entity;
  }

  // --------------------------------------------------------------------------
  // 7. PER-FRAME UPDATE
  // --------------------------------------------------------------------------
  update(dt, elapsed) {
    if (this.spark) {
      this.spark.preUpdate = !this.renderer.xr.isPresenting;
    }

    if (this.vsplatMixer && this.activeAction && this.animPlaying) {
      this.vsplatMixer.update(dt * this.animSpeed);
    } else if (this.skeletonRest && !this.activeAction) {
      const breath = Math.sin(elapsed * 2.0) * 0.032;
      const spine = this.skeletonRest.byKey.get('spine1') || this.skeletonRest.byKey.get('spine');
      const lArm = this.skeletonRest.byKey.get('leftUpperArm');
      const rArm = this.skeletonRest.byKey.get('rightUpperArm');
      if (spine) { spine.bone.quaternion.copy(spine.restLocalQuat); spine.bone.rotateX(breath * 0.45); }
      if (lArm) { lArm.bone.quaternion.copy(lArm.restLocalQuat); lArm.bone.rotateZ(0.06 + breath * 0.6); }
      if (rArm) { rArm.bone.quaternion.copy(rArm.restLocalQuat); rArm.bone.rotateZ(-0.06 - breath * 0.6); }
    }

    if (this.skeletonRoot && this.vsplatInstance) {
      this.skeletonRoot.updateMatrixWorld(true);
      this._pushBonePoseToVsplat();
      this.vsplatInstance.update?.(dt, elapsed);
    }

    // Update selection wireframe helper
    const sel = this.getSelectedItem();
    if (sel?.object?.parent) {
      this._selBox.setFromObject(sel.object);
      if (!this._selBox.isEmpty()) {
        this._selHelper.visible = true;
        this._selHelper.material.color.setHex(this.moveSelectedMode ? 0x22c55e : 0x38bdf8);
      } else {
        this._selHelper.visible = false;
      }
    } else {
      this._selHelper.visible = false;
    }
  }

  dispose() {
    this.unloadSpz();
    this.unloadVsplat();
    if (this._selHelper.parent) this._selHelper.parent.remove(this._selHelper);
    if (this.spark) {
      this.scene.remove(this.spark);
      this.spark.dispose?.();
      this.spark = null;
    }
    this.sphereTex.dispose();
  }
}