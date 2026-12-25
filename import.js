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
  let s = String(rawName || '').toLowerCase().trim();
  // Strip common rig prefixes
  s = s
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

  // Handle finger bones uniformly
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
// IMPORT MANAGER (SPZ + VSPLAT RETARGETING + GLB MODEL CATALOG)
// ============================================================================
export class ImportManager {
  constructor({ scene, renderer, camera, isQuest = false, onStatus = () => {}, onError = () => {}, onCatalogChange = () => {} }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.isQuest = isQuest;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onCatalogChange = onCatalogChange;

    this.gltfLoader = new GLTFLoader();
    this.fbxLoader = new FBXLoader();
    this.sphereTex = createCheckeredSphereTexture();

    // ---- SPZ / Spark Lite Performance State ----
    this.spark = null;
    this.activeSpz = null;
    this.sparkPreset = isQuest ? 'lite' : 'balanced';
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

    // ---- Spawnable GLB Catalog (shown inside VR Toolbar) ----
    this.modelCatalog = new Map(); // id -> { id, label, template, targetSize }
    this._entitySeq = 1;

    this._initSparkRenderer();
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
    this.onStatus(`SPZ performance preset: ${presetName}`);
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

  async loadSpzFromUrl(url) {
    this.onStatus(`Loading SPZ: ${url}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch SPZ (${res.status}): ${url}`);
    const bytes = (await res.arrayBuffer()).slice(0);
    return this.loadSpzFromBytes(bytes, url.split('/').pop() || 'scene.spz');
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
    this.scene.add(splat);
    this.applySpzTransform();
    this.snapSpzFloorToZero();
    this.onStatus(`SPZ loaded (${fileName}) — preset: ${this.sparkPreset}`);
    return splat;
  }

  unloadSpz() {
    if (this.activeSpz) {
      this.scene.remove(this.activeSpz);
      this.activeSpz.dispose?.();
      this.activeSpz = null;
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
    if (!box || box.isEmpty()) {
      box = new THREE.Box3().setFromObject(this.activeSpz);
    }
    if (box && !box.isEmpty() && Number.isFinite(box.min.y)) {
      this.spzTransform.y = Number((-box.min.y * this.spzTransform.scale).toFixed(2));
      this.applySpzTransform();
      this.onStatus(`SPZ floor snapped to Y=0 (offset ${this.spzTransform.y.toFixed(2)}m)`);
    }
    return this.spzTransform;
  }

  // --------------------------------------------------------------------------
  // 3. SKELETON.GLB LOADER & VSPLAT RETARGETING SYSTEM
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

    // Normalize height to ~1.70m if drastically out of scale
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) {
      const sz = new THREE.Vector3();
      box.getSize(sz);
      if (sz.y > 0.01 && (sz.y < 0.7 || sz.y > 3.0)) {
        root.scale.multiplyScalar(1.7 / sz.y);
      }
      root.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(root);
      if (Number.isFinite(box2.min.y)) root.position.y -= box2.min.y;
    }

    // Make skeleton subtle/semi-transparent once a VSplat is bound on top
    root.traverse((obj) => {
      if (obj.isMesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          m.transparent = true;
          m.opacity = this.vsplatInstance ? 0.15 : 0.85;
        }
      }
    });
    root.visible = this.skeletonVisible;

    this.vsplatGroup.add(root);
    this.skeletonRoot = root;
    this.skeletonRest = captureRestPose(root);
    this.vsplatMixer = new THREE.AnimationMixer(root);

    // If the skeleton GLB carries embedded clips, register them directly
    if (gltf.animations?.length) {
      this.retargetedClips = gltf.animations.slice();
      this.playClip(0);
    }

    // Re-sync existing VSplat if loaded before skeleton
    if (this.vsplatInstance) {
      this._bindVsplatToSkeleton();
    }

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
    this.onStatus(`Character yaw: ${Math.round(THREE.MathUtils.radToDeg(this.skeletonYawOffset) % 360)}°`);
  }

  async loadVsplatFromFile(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    return this.loadVsplatFromBytes(bytes, file.name);
  }

  async loadVsplatFromUrl(url) {
    this.onStatus(`Loading VSplat: ${url}...`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`VSplat not found (${res.status}): ${url}`);
    return this.loadVsplatFromBytes(await res.arrayBuffer(), url.split('/').pop() || 'character.vsplat');
  }

  /**
   * Runtime-safe loader for @viggle/splat-engine-three@0.12.0.
   * Adapts across exported factory/class patterns and logs available exports
   * if the CDN version exposes a different entry signature.
   */
  async loadVsplatFromBytes(bytes, name = 'character.vsplat') {
    this.vsplatBytes = bytes;
    this.vsplatName = name;
    this.onStatus(`Loading VSplat (${name}) via @viggle/splat-engine-three...`);

    const mod = SplatEngine || {};
    const exportKeys = Object.keys(mod);
    let instance = null;
    let kind = 'unknown';

    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const blobUrl = URL.createObjectURL(blob);

    try {
      // Pattern A: Character.load / Character.fromUrl / Character.fromBytes
      if (mod.Character) {
        kind = 'Character';
        if (typeof mod.Character.load === 'function') {
          instance = await mod.Character.load(this.vsplatGroup, blobUrl, { fileName: name });
        } else if (typeof mod.Character.fromBytes === 'function') {
          instance = await mod.Character.fromBytes(bytes, { fileName: name });
        } else if (typeof mod.Character.fromUrl === 'function') {
          instance = await mod.Character.fromUrl(blobUrl, { fileName: name });
        } else if (typeof mod.Character === 'function') {
          instance = new mod.Character({ fileBytes: bytes, url: blobUrl, fileName: name });
          await instance.initialized?.();
          await instance.ready;
        }
      }
      // Pattern B: SplatCharacter / VsplatCharacter / ViggleSplat
      else if (mod.SplatCharacter || mod.VsplatCharacter || mod.ViggleSplat) {
        const Cls = mod.SplatCharacter || mod.VsplatCharacter || mod.ViggleSplat;
        kind = Cls.name || 'SplatCharacter';
        instance = typeof Cls.load === 'function'
          ? await Cls.load(blobUrl, { renderer: this.renderer, scene: this.vsplatGroup })
          : new Cls({ url: blobUrl, fileBytes: bytes, data: bytes, renderer: this.renderer });
        if (instance?.load) await instance.load(blobUrl);
        if (instance?.initialized) await instance.initialized;
        if (instance?.ready) await instance.ready;
      }
      // Pattern C: loadVsplat / loadCharacter helper functions
      else if (typeof mod.loadVsplat === 'function' || typeof mod.loadCharacter === 'function') {
        const fn = mod.loadVsplat || mod.loadCharacter;
        kind = fn.name;
        instance = await fn(bytes, { url: blobUrl, name, scene: this.vsplatGroup, renderer: this.renderer });
      }
    } catch (err) {
      URL.revokeObjectURL(blobUrl);
      console.warn('[VSplat] Adapter load error. Module exports:', exportKeys, err);
      throw new Error(`VSplat load failed (${err.message}). Exports: [${exportKeys.join(', ')}]`);
    }

    if (!instance) {
      URL.revokeObjectURL(blobUrl);
      console.info('[VSplat] @viggle/splat-engine-three exports:', exportKeys, mod);
      throw new Error(
        `No matching VSplat loader signature found in @viggle/splat-engine-three. ` +
        `Exports: [${exportKeys.join(', ')}]. Paste your teacher.js loader call into import.js._bindVsplatToSkeleton().`
      );
    }

    this.unloadVsplat();
    this.vsplatInstance = instance;
    this.vsplatKind = kind;
    this._vsplatBlobUrl = blobUrl;

    const obj3d = instance.object3D || instance.mesh || instance.group || (instance.isObject3D ? instance : null);
    if (obj3d && obj3d !== this.vsplatGroup && !obj3d.parent) {
      this.vsplatGroup.add(obj3d);
    }

    this._bindVsplatToSkeleton();
    this.onStatus(`VSplat loaded (${name}) via ${kind} & bound to skeleton.`);
    return instance;
  }

  _bindVsplatToSkeleton() {
    if (!this.vsplatInstance || !this.skeletonRoot) return;
    // Fade skeleton helper mesh when VSplat renders over it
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
      const obj3d = this.vsplatInstance.object3D || this.vsplatInstance.mesh || this.vsplatInstance.group || (this.vsplatInstance.isObject3D ? this.vsplatInstance : null);
      if (obj3d?.parent) obj3d.parent.remove(obj3d);
      this.vsplatInstance.dispose?.();
      this.vsplatInstance = null;
    }
    if (this._vsplatBlobUrl) {
      URL.revokeObjectURL(this._vsplatBlobUrl);
      this._vsplatBlobUrl = null;
    }
  }

  // --------------------------------------------------------------------------
  // 4. FBX / GLB ANIMATION RETARGETING TO SKELETON.GLB + VSPLAT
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

    // If VSplat engine natively accepts GLB/FBX clips, forward it too
    if (this.sourceAnimUrl) URL.revokeObjectURL(this.sourceAnimUrl);
    this.sourceAnimUrl = URL.createObjectURL(new Blob([bytes]));
    if (typeof this.vsplatInstance?.loadAnimation === 'function') {
      try { await this.vsplatInstance.loadAnimation(this.sourceAnimUrl, fileName); } catch (_) {}
    }

    const retargeted = clips.map((clip) => this.retargetClipToSkeleton(clip, srcRoot));
    this.retargetedClips = retargeted;
    this.playClip(0);
    this.onStatus(`Retargeted ${retargeted.length} clip(s) from ${fileName} -> skeleton.glb`);
    return retargeted;
  }

  /**
   * World-space rest-compensated quaternion & hips-height retargeter.
   * Maps Mixamo / MetaHuman / standard bone tracks cleanly onto skeleton.glb.
   */
  retargetClipToSkeleton(clip, srcRoot) {
    const srcRest = captureRestPose(srcRoot);
    const dstRest = this.skeletonRest;
    const scaleFactor = THREE.MathUtils.clamp(dstRest.hipsHeight / Math.max(0.1, srcRest.hipsHeight), 0.001, 20.0);

    // Group tracks by source node name
    const tracksBySrc = new Map();
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      if (dot < 0) continue;
      const nodeName = track.name.slice(0, dot);
      const prop = track.name.slice(dot + 1);
      if (!tracksBySrc.has(nodeName)) tracksBySrc.set(nodeName, []);
      tracksBySrc.get(nodeName).push({ prop, track });
    }

    const outTracks = [];
    const srcWorldDelta = new THREE.Quaternion();
    const srcAnimQ = new THREE.Quaternion();
    const dstNewWorldQ = new THREE.Quaternion();
    const dstNewLocalQ = new THREE.Quaternion();
    const srcParentWorldQ = new THREE.Quaternion();
    const tmpPos = new THREE.Vector3();

    // Sample unique keyframe times per clip (capped for smooth lightweight playback)
    const sampleRate = 30;
    const duration = Math.max(0.033, clip.duration);
    const frameCount = Math.min(900, Math.max(2, Math.ceil(duration * sampleRate) + 1));
    const sampleTimes = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      sampleTimes[i] = (i / (frameCount - 1)) * duration;
    }

    // Build matched bone pairs
    const pairs = [];
    for (const [srcName, srcEntry] of srcRest.byName.entries()) {
      const dstEntry = dstRest.byKey.get(srcEntry.key) || dstRest.byName.get(srcName);
      if (dstEntry && tracksBySrc.has(srcName)) {
        pairs.push({ srcEntry, dstEntry });
      }
    }

    // Create temporary AnimationMixer to evaluate exact hierarchical source poses
    const srcMixer = new THREE.AnimationMixer(srcRoot);
    const srcAction = srcMixer.clipAction(clip);
    srcAction.play();

    const rotBuffers = pairs.map(() => new Float32Array(frameCount * 4));
    const hipsPair = pairs.find((p) => p.dstEntry.key === 'hips') || null;
    const hipsPosBuf = hipsPair ? new Float32Array(frameCount * 3) : null;

    for (let fi = 0; fi < frameCount; fi++) {
      srcMixer.setTime(sampleTimes[fi]);
      srcRoot.updateMatrixWorld(true);

      for (let pi = 0; pi < pairs.length; pi++) {
        const { srcEntry, dstEntry } = pairs[pi];
        srcEntry.bone.getWorldQuaternion(srcAnimQ);
        // World delta from source rest -> animated pose
        srcWorldDelta.copy(srcAnimQ).multiply(srcEntry.restWorldQuatInv);
        // Apply world delta onto target rest orientation
        dstNewWorldQ.copy(srcWorldDelta).multiply(dstEntry.restWorldQuat);
        // Convert back into target bone's parent-local space
        dstNewLocalQ.copy(dstEntry.parentWorldQuatInv).multiply(dstNewWorldQ).normalize();

        const off = fi * 4;
        rotBuffers[pi][off] = dstNewLocalQ.x;
        rotBuffers[pi][off + 1] = dstNewLocalQ.y;
        rotBuffers[pi][off + 2] = dstNewLocalQ.z;
        rotBuffers[pi][off + 3] = dstNewLocalQ.w;
      }

      if (hipsPair && hipsPosBuf) {
        hipsPair.srcEntry.bone.getWorldPosition(tmpPos);
        tmpPos.sub(hipsPair.srcEntry.restWorldPos).multiplyScalar(scaleFactor);
        tmpPos.add(hipsPair.dstEntry.restLocalPos);
        const off = fi * 3;
        hipsPosBuf[off] = tmpPos.x;
        hipsPosBuf[off + 1] = tmpPos.y;
        hipsPosBuf[off + 2] = tmpPos.z;
      }
    }

    srcMixer.stopAllAction();
    srcMixer.uncacheRoot(srcRoot);

    for (let pi = 0; pi < pairs.length; pi++) {
      outTracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${pairs[pi].dstEntry.name}.quaternion`,
          sampleTimes,
          rotBuffers[pi]
        )
      );
    }
    if (hipsPair && hipsPosBuf) {
      outTracks.push(
        new THREE.VectorKeyframeTrack(
          `${hipsPair.dstEntry.name}.position`,
          sampleTimes,
          hipsPosBuf
        )
      );
    }

    // Also silence unused var warning cleanly
    void srcParentWorldQ;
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
      if (typeof this.vsplatInstance.updateSkeleton === 'function') {
        this.vsplatInstance.updateSkeleton(boneList);
      } else if (typeof this.vsplatInstance.syncSkeleton === 'function') {
        this.vsplatInstance.syncSkeleton(boneList);
      } else if (typeof this.vsplatInstance.applyPose === 'function') {
        const poseMap = {};
        for (const entry of this.skeletonRest.bones) {
          poseMap[entry.name] = {
            position: entry.bone.position,
            quaternion: entry.bone.quaternion
          };
        }
        this.vsplatInstance.applyPose(poseMap);
      }
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // 5. GLB MODEL IMPORTER & SPAWNABLE CATALOG FOR VR TOOLBAR
  // --------------------------------------------------------------------------
  async importGlbToCatalog(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    const gltf = await new Promise((resolve, reject) => {
      this.gltfLoader.parse(bytes, '', resolve, reject);
    });
    const template = gltf.scene;
    const cleanLabel = file.name.replace(/\.glb$/i, '').slice(0, 18);
    const id = 'glb_' + cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + this.modelCatalog.size;

    this.modelCatalog.set(id, { id, label: cleanLabel, template, targetSize: 0.36 });
    this.onCatalogChange();
    this.onStatus(`Added "${cleanLabel}" to VR Toolbar Spawn list!`);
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
    group.name = `SPAWN_${id}_${this._entitySeq++}`;

    let label = id;
    let mass = 1.0;

    if (id === 'builtin_sphere') {
      const mat = new THREE.MeshStandardMaterial({
        map: this.sphereTex,
        roughness: 0.25,
        metalness: 0.12
      });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.10, 32, 24), mat);
      mesh.name = 'test_sphere_mesh';
      group.add(mesh);
      label = 'Test Sphere';
      mass = 0.8;
    } else if (id === 'builtin_cube') {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xf97316,
        roughness: 0.35,
        metalness: 0.15
      });
      group.add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.18), mat));
      label = 'Cube';
      mass = 1.1;
    } else if (id === 'builtin_cylinder') {
      const mat = new THREE.MeshStandardMaterial({
        color: 0x22c55e,
        roughness: 0.32,
        metalness: 0.2
      });
      group.add(new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.22, 28), mat));
      label = 'Cylinder';
      mass = 0.95;
    } else if (id === 'builtin_torus') {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xa855f7,
        roughness: 0.28,
        metalness: 0.35
      });
      group.add(new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.032, 18, 36), mat));
      label = 'Torus';
      mass = 0.7;
    } else {
      const entry = this.modelCatalog.get(id);
      if (!entry) return null;
      const clone = entry.template.clone(true);
      clone.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(clone);
      if (!box.isEmpty()) {
        const sz = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(sz);
        box.getCenter(center);
        const maxDim = Math.max(sz.x, sz.y, sz.z, 0.001);
        const scale = entry.targetSize / maxDim;
        clone.scale.multiplyScalar(scale);
        clone.position.sub(center.multiplyScalar(scale));
      }
      group.add(clone);
      label = entry.label;
      mass = 1.25;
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
    return {
      id: group.name,
      label,
      group,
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
      meta: {
        isStatic: false,
        defaultGravity: true,
        defaultPhysicsEnabled: true
      }
    };
  }

  // --------------------------------------------------------------------------
  // 6. PER-FRAME UPDATE
  // --------------------------------------------------------------------------
  update(dt, elapsed) {
    if (this.spark) {
      this.spark.preUpdate = !this.renderer.xr.isPresenting;
    }

    if (this.vsplatMixer && this.activeAction && this.animPlaying) {
      this.vsplatMixer.update(dt * this.animSpeed);
    } else if (this.skeletonRest && !this.activeAction) {
      // Subtle procedural breathing idle so skeleton/retarget is visibly alive
      const breath = Math.sin(elapsed * 2.0) * 0.032;
      const spine = this.skeletonRest.byKey.get('spine1') || this.skeletonRest.byKey.get('spine');
      const lArm = this.skeletonRest.byKey.get('leftUpperArm');
      const rArm = this.skeletonRest.byKey.get('rightUpperArm');
      if (spine) {
        spine.bone.quaternion.copy(spine.restLocalQuat);
        spine.bone.rotateX(breath * 0.45);
      }
      if (lArm) {
        lArm.bone.quaternion.copy(lArm.restLocalQuat);
        lArm.bone.rotateZ(0.06 + breath * 0.6);
      }
      if (rArm) {
        rArm.bone.quaternion.copy(rArm.restLocalQuat);
        rArm.bone.rotateZ(-0.06 - breath * 0.6);
      }
    }

    if (this.skeletonRoot && this.vsplatInstance) {
      this.skeletonRoot.updateMatrixWorld(true);
      this._pushBonePoseToVsplat();
      this.vsplatInstance.update?.(dt, elapsed);
    }
  }

  dispose() {
    this.unloadSpz();
    this.unloadVsplat();
    if (this.spark) {
      this.scene.remove(this.spark);
      this.spark.dispose?.();
      this.spark = null;
    }
    this.sphereTex.dispose();
  }
}