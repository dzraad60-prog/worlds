import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import * as SparkMod from '@sparkjsdev/spark';
import { VSplatLoader, SplatClipLoader } from '@viggle/splat-engine-three';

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
// EXACT GLB SKELETON PARSER & MIXAMO FBX RETARGETER (from teacher.js)
// ============================================================================
function readGlb(buffer) {
  const ab = buffer instanceof ArrayBuffer
    ? buffer
    : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const dv = new DataView(ab);
  if (new TextDecoder().decode(new Uint8Array(ab, 0, 4)) !== 'glTF') {
    throw new Error('Skeleton file is not a valid GLB');
  }
  const clen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(ab, 20, clen)));
  const boff = 20 + clen;
  const blen = dv.getUint32(boff, true);
  return { json, bin: new Uint8Array(ab, boff + 8, blen) };
}

function vsConcat(arrs) {
  const total = arrs.reduce((a, b) => a + b.byteLength, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const a of arrs) {
    out.set(new Uint8Array(a.buffer ?? a, a.byteOffset ?? 0, a.byteLength), o);
    o += a.byteLength;
  }
  return out;
}

function writeGlb(json, parts) {
  let jb = new TextEncoder().encode(JSON.stringify(json));
  jb = vsConcat([jb, new Uint8Array((4 - (jb.length % 4)) % 4).fill(0x20)]);
  const bodyLen = parts.reduce((a, p) => a + p.byteLength, 0);
  const bb = vsConcat([...parts, new Uint8Array((4 - (bodyLen % 4)) % 4)]);
  const out = new ArrayBuffer(12 + 8 + jb.length + 8 + bb.length);
  const dv = new DataView(out);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.byteLength, true);
  dv.setUint32(12, jb.length, true); dv.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out, 20, jb.length).set(jb);
  const bo = 20 + jb.length;
  dv.setUint32(bo, bb.length, true); dv.setUint32(bo + 4, 0x004e4942, true);
  new Uint8Array(out, bo + 8, bb.length).set(bb);
  return out;
}

function makeQuatContinuous(joints, rotArr, N) {
  for (const n of joints) {
    const a = rotArr.get(n);
    for (let f = 1; f < N; f++) {
      const i = f * 4, p = i - 4;
      if (a[i] * a[p] + a[i + 1] * a[p + 1] + a[i + 2] * a[p + 2] + a[i + 3] * a[p + 3] < 0) {
        a[i] = -a[i]; a[i + 1] = -a[i + 1]; a[i + 2] = -a[i + 2]; a[i + 3] = -a[i + 3];
      }
    }
  }
}

function writeClipGlbFast(skel, rotArr, transArr, frameTimes, clipName) {
  const N = frameTimes.length;
  makeQuatContinuous(skel.joints, rotArr, N);
  const baseBufferLen = skel.json.buffers[0].byteLength;
  const json = {
    ...skel.json,
    buffers: [{ ...skel.json.buffers[0], byteLength: baseBufferLen }],
    bufferViews: skel.json.bufferViews.slice(),
    accessors: skel.json.accessors.slice(),
    animations: []
  };
  const chunks = [];
  let binLen = baseBufferLen;
  const base = skel.bin.subarray(0, baseBufferLen);
  const pad = (4 - (binLen % 4)) % 4;
  if (pad) { chunks.push(new Uint8Array(pad)); binLen += pad; }

  const addAccessor = (arr, type, count, minmax) => {
    const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    json.bufferViews.push({ buffer: 0, byteOffset: binLen, byteLength: bytes.byteLength });
    chunks.push(bytes); binLen += bytes.byteLength;
    const acc = { bufferView: json.bufferViews.length - 1, componentType: 5126, count, type };
    if (minmax) Object.assign(acc, minmax);
    json.accessors.push(acc); return json.accessors.length - 1;
  };
  const timeArr = new Float32Array(frameTimes);
  const timeAcc = addAccessor(timeArr, 'SCALAR', N, { min: [timeArr[0]], max: [timeArr[N - 1]] });
  const samplers = [], channels = [];
  for (const n of skel.joints) {
    const rAcc = addAccessor(rotArr.get(n), 'VEC4', N);
    const tAcc = addAccessor(transArr.get(n), 'VEC3', N);
    samplers.push({ input: timeAcc, output: rAcc, interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: n, path: 'rotation' } });
    samplers.push({ input: timeAcc, output: tAcc, interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: n, path: 'translation' } });
  }
  json.animations = [{ name: clipName ?? 'retarget_clip', samplers, channels }];
  json.buffers[0].byteLength = binLen;
  return writeGlb(json, [base, ...chunks]);
}

const VSPLAT_MAP = {
  Hips: 'pelvis', Spine: 'spine_01', Spine1: 'spine_02', Spine2: 'spine_03',
  Neck: 'neck_01', Head: 'head'
};
for (const [side, sfx] of [['Left', '_l'], ['Right', '_r']]) {
  Object.assign(VSPLAT_MAP, {
    [`${side}Shoulder`]: `clavicle${sfx}`, [`${side}Arm`]: `upperarm${sfx}`,
    [`${side}ForeArm`]: `lowerarm${sfx}`, [`${side}Hand`]: `hand${sfx}`,
    [`${side}UpLeg`]: `thigh${sfx}`, [`${side}Leg`]: `calf${sfx}`,
    [`${side}Foot`]: `foot${sfx}`, [`${side}ToeBase`]: `ball${sfx}`
  });
  for (const [mx, mh] of [['Thumb', 'thumb'], ['Index', 'index'], ['Middle', 'middle'], ['Ring', 'ring'], ['Pinky', 'pinky']]) {
    for (let k = 1; k <= 3; k++) VSPLAT_MAP[`${side}Hand${mx}${k}`] = `${mh}_0${k}${sfx}`;
  }
}
const VSPLAT_PREFER_CHILD = {
  Hips: 'Spine', Spine2: 'Neck', LeftHand: 'LeftHandMiddle1', RightHand: 'RightHandMiddle1'
};
const VSPLAT_ONE = new THREE.Vector3(1, 1, 1);
const vsShort = (n) => String(n || '').replace(/^mixamorig\d*:?/, '');
const vsPosOf = (m) => new THREE.Vector3().setFromMatrixPosition(m);
const vsQuatOf = (m) => {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.decompose(p, q, s); return q;
};

function parseSkeletonData(skeletonBuffer) {
  const { json, bin } = readGlb(skeletonBuffer);
  const nodes = json.nodes;
  if (!json.skins?.[0]?.joints?.length) throw new Error('Skeleton GLB has no skin joints.');
  const joints = json.skins[0].joints, jointSet = new Set(joints), tgtParent = new Map();
  for (const j of joints) for (const c of nodes[j].children ?? []) if (jointSet.has(c)) tgtParent.set(c, j);
  const rootNode = joints.find((j) => !tgtParent.has(j)), tgtOrder = [];
  (function walk(n) { tgtOrder.push(n); for (const c of nodes[n].children ?? []) if (jointSet.has(c)) walk(c); })(rootNode);
  const tgtByName = new Map(joints.map((j) => [nodes[j].name, j]));
  const restT = new Map(joints.map((n) => [n, new THREE.Vector3(...(nodes[n].translation ?? [0, 0, 0]))]));
  const restQ = new Map(joints.map((n) => [n, new THREE.Quaternion(...(nodes[n].rotation ?? [0, 0, 0, 1]))]));
  const nodeLocal = (n) => new THREE.Matrix4().compose(
    new THREE.Vector3(...(n.translation ?? [0, 0, 0])),
    new THREE.Quaternion(...(n.rotation ?? [0, 0, 0, 1])),
    new THREE.Vector3(...(n.scale ?? [1, 1, 1]))
  );
  const W0 = new Map();
  for (const n of tgtOrder) {
    const p = tgtParent.get(n);
    W0.set(n, (p === undefined ? new THREE.Matrix4() : W0.get(p).clone()).multiply(nodeLocal(nodes[n])));
  }
  const W0rot = new Map(tgtOrder.map((n) => [n, vsQuatOf(W0.get(n))]));
  const W0pos = new Map(tgtOrder.map((n) => [n, vsPosOf(W0.get(n))]));
  const orderIdx = new Map(tgtOrder.map((n, i) => [n, i]));
  const parentIdx = tgtOrder.map((n) => { const p = tgtParent.get(n); return p === undefined ? -1 : orderIdx.get(p); });

  return { json, bin, nodes, joints, tgtParent, rootNode, tgtOrder, orderIdx, parentIdx, tgtByName, restT, restQ, W0, W0rot, W0pos };
}

function retargetFbxToClipGlb(skel, fbxBuffer, fps = 24, clipName = 'retarget_clip') {
  const fbx = new FBXLoader().parse(fbxBuffer.slice(0), '');
  fbx.updateMatrixWorld(true);
  const clip = fbx.animations?.[0];
  if (!clip) throw new Error('FBX contains no animation clip');

  const srcBones = [];
  fbx.traverse((o) => { if (o.isBone) srcBones.push(o); });
  const srcIdx = new Map(srcBones.map((b, i) => [vsShort(b.name), i]));
  const hipsI = srcIdx.get('Hips');
  if (hipsI === undefined) throw new Error('No mixamorig:Hips bone in FBX');

  const srcBase = srcBones[hipsI].parent ? srcBones[hipsI].parent.matrixWorld.clone() : new THREE.Matrix4();
  const srcRest = srcBones.map((b) => ({ p: b.position.clone(), q: b.quaternion.clone() }));
  const interps = new Map();
  let times = null, fallbackTimes = null;
  for (const tr of clip.tracks) {
    const dot = tr.name.lastIndexOf('.');
    if (dot < 0) continue;
    const i = srcIdx.get(vsShort(tr.name.slice(0, dot))), prop = tr.name.slice(dot + 1);
    if (i === undefined || (prop !== 'position' && prop !== 'quaternion')) continue;
    interps.set(`${i}.${prop}`, tr.createInterpolant());
    if (i === hipsI && prop === 'position') times = Array.from(tr.times);
    if (!fallbackTimes || tr.times.length > fallbackTimes.length) fallbackTimes = Array.from(tr.times);
  }
  times = times || fallbackTimes;
  const fbxT0 = times[0], fbxDuration = Math.max(0.1, times[times.length - 1] - fbxT0);

  const srcLocals = (t) => srcBones.map((_, i) => {
    let p = srcRest[i].p, q = srcRest[i].q;
    const pI = interps.get(`${i}.position`), qI = interps.get(`${i}.quaternion`);
    if (pI) { const v = pI.evaluate(t); p = new THREE.Vector3(v[0], v[1], v[2]); }
    if (qI) { const v = qI.evaluate(t); q = new THREE.Quaternion(v[0], v[1], v[2], v[3]); }
    return { p, q };
  });
  const srcWorlds = (locals) => {
    const W = new Array(srcBones.length);
    for (let i = 0; i < srcBones.length; i++) {
      const pIdx = srcBones[i].parent?.isBone ? srcBones.indexOf(srcBones[i].parent) : -1;
      W[i] = (pIdx >= 0 ? W[pIdx] : srcBase).clone().multiply(new THREE.Matrix4().compose(locals[i].p, locals[i].q, VSPLAT_ONE));
    }
    return W;
  };

  const srcRestW = srcWorlds(srcRest), srcRestPos = (i) => vsPosOf(srcRestW[i]);
  const tgtRestPos = (n) => skel.W0pos.get(n).clone();
  const tPos = (name) => tgtRestPos(skel.tgtByName.get(name));
  const sPos = (name) => srcRestPos(srcIdx.get(name));
  const anatomyBasis = (upV, latV) => {
    const u = upV.clone().normalize(), l = latV.clone().sub(u.clone().multiplyScalar(latV.dot(u))).normalize();
    return new THREE.Matrix4().makeBasis(l, u, new THREE.Vector3().crossVectors(l, u).normalize());
  };
  const qB = vsQuatOf(new THREE.Matrix4().multiplyMatrices(
    anatomyBasis(tPos('head').sub(tPos('pelvis')), tPos('upperarm_l').sub(tPos('upperarm_r'))),
    anatomyBasis(sPos('Head').sub(sPos('Hips')), sPos('LeftArm').sub(sPos('RightArm'))).clone().transpose()
  ));
  const qBinv = qB.clone().invert();
  const scale = tPos('pelvis').distanceTo(tPos('foot_l')) / sPos('Hips').distanceTo(sPos('LeftFoot'));

  const pairs = [];
  for (const [sName, tName] of Object.entries(VSPLAT_MAP)) {
    const s = srcIdx.get(sName), t = skel.tgtByName.get(tName);
    if (s !== undefined && t !== undefined) pairs.push({ s, t, sName });
  }
  const srcOfTgt = new Map(pairs.map((p) => [p.t, p.s]));
  const isDescendant = (m, n) => { for (let p = skel.tgtParent.get(m); p !== undefined; p = skel.tgtParent.get(p)) if (p === n) return true; return false; };
  const childInfo = new Map();
  for (const { s, t, sName } of pairs) {
    const cands = srcBones[s].children
      .filter((c) => c.isBone && VSPLAT_MAP[vsShort(c.name)] !== undefined && skel.tgtByName.has(VSPLAT_MAP[vsShort(c.name)]) && isDescendant(skel.tgtByName.get(VSPLAT_MAP[vsShort(c.name)]), t))
      .map((c) => srcBones.indexOf(c));
    if (!cands.length) continue;
    const ci = cands.find((i) => vsShort(srcBones[i].name) === VSPLAT_PREFER_CHILD[sName]) ?? cands[0];
    childInfo.set(t, {
      sChild: ci,
      u0: srcRestPos(ci).sub(srcRestPos(s)).normalize().applyQuaternion(qB),
      t0: tgtRestPos(skel.tgtByName.get(VSPLAT_MAP[vsShort(srcBones[ci].name)])).sub(tgtRestPos(t)).normalize()
    });
  }

  const M = Math.max(2, Math.ceil(fbxDuration * fps) + 1);
  const frameTimes = Array.from({ length: M }, (_, k) => (k / (M - 1)) * fbxDuration);
  const J = skel.tgtOrder.length;
  const rotArr = new Map(), transArr = new Map();
  for (const n of skel.joints) { rotArr.set(n, new Float32Array(M * 4)); transArr.set(n, new Float32Array(M * 3)); }

  const pelvisN = skel.tgtByName.get('pelvis');
  const W0rotArr = skel.tgtOrder.map((n) => skel.W0rot.get(n));
  const restTArr = skel.tgtOrder.map((n) => skel.restT.get(n));
  const Dt = Array.from({ length: J }, () => new THREE.Quaternion());
  const _qTmp = new THREE.Quaternion(), _qTmp2 = new THREE.Quaternion();

  for (let f = 0; f < M; f++) {
    const tEval = fbxT0 + frameTimes[f];
    const Ws = srcWorlds(srcLocals(tEval));
    for (let i = 0; i < J; i++) {
      const n = skel.tgtOrder[i], p = skel.parentIdx[i];
      if (p < 0) { Dt[i].identity(); continue; }
      if (!srcOfTgt.has(n)) { Dt[i].copy(Dt[p]); continue; }
      const si = srcOfTgt.get(n);
      const Ds = vsQuatOf(Ws[si]).multiply(vsQuatOf(srcRestW[si]).invert());
      const Dfull = qB.clone().multiply(Ds).multiply(qBinv);
      const ci = childInfo.get(n);
      if (!ci) { Dt[i].copy(Dfull); continue; }
      const uF = vsPosOf(Ws[ci.sChild]).sub(vsPosOf(Ws[si])).normalize().applyQuaternion(qB);
      const theta = 2 * Math.atan2(new THREE.Vector3(Dfull.x, Dfull.y, Dfull.z).dot(ci.u0), Dfull.w);
      Dt[i].copy(new THREE.Quaternion().setFromUnitVectors(ci.t0, uF).multiply(new THREE.Quaternion().setFromAxisAngle(ci.t0, theta)));
    }
    const hipsOff = vsPosOf(Ws[hipsI]).sub(vsPosOf(srcRestW[hipsI])).applyQuaternion(qB).multiplyScalar(scale);

    const f4 = f * 4, f3 = f * 3;
    for (let i = 0; i < J; i++) {
      const n = skel.tgtOrder[i], p = skel.parentIdx[i], rq = rotArr.get(n), rt = transArr.get(n);
      if (p < 0) {
        rq[f4] = rq[f4 + 1] = rq[f4 + 2] = 0; rq[f4 + 3] = 1;
        rt[f3] = rt[f3 + 1] = rt[f3 + 2] = 0;
      } else {
        const wGlb = _qTmp.copy(Dt[i]).multiply(W0rotArr[i]);
        const rOut = p === 0 ? wGlb : _qTmp2.copy(Dt[p]).multiply(W0rotArr[p]).invert().multiply(wGlb);
        rq[f4] = rOut.x; rq[f4 + 1] = rOut.y; rq[f4 + 2] = rOut.z; rq[f4 + 3] = rOut.w;
        const tr = restTArr[i];
        rt[f3] = tr.x + (n === pelvisN ? hipsOff.x : 0);
        rt[f3 + 1] = tr.y + (n === pelvisN ? hipsOff.y : 0);
        rt[f3 + 2] = tr.z + (n === pelvisN ? hipsOff.z : 0);
      }
    }
  }
  return writeClipGlbFast(skel, rotArr, transArr, frameTimes, clipName);
}

function createCheckeredSphereTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 512, 256);
  grad.addColorStop(0, '#0284c7'); grad.addColorStop(0.5, '#38bdf8'); grad.addColorStop(1, '#0d9488');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 5;
  for (let x = 0; x <= 512; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 256); ctx.stroke(); }
  for (let y = 0; y <= 256; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(512, y); ctx.stroke(); }
  ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fillRect(0, 122, 512, 12);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function computeVisibleMeshBox(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const temp = new THREE.Box3();
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    if (!o.geometry.boundingBox || o.geometry.boundingBox.isEmpty()) return;
    temp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    box.union(temp);
  });
  return box;
}

// ============================================================================
// IMPORT MANAGER
// ============================================================================
export class ImportManager {
  constructor({
    scene, renderer, camera, isQuest = false,
    getHeadPose = null,
    onEnhanceObject = null,
    onSpzChange = null,
    onStatus = () => {}, onError = () => {},
    onCatalogChange = () => {}, onSceneChange = () => {}
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.isQuest = isQuest;
    this.getHeadPose = getHeadPose;
    this.onEnhanceObject = onEnhanceObject;
    this.onSpzChange = onSpzChange;
    this.onStatus = onStatus;
    this.onError = onError;
    this.onCatalogChange = onCatalogChange;
    this.onSceneChange = onSceneChange;

    this.gltfLoader = new GLTFLoader();
    this.clipLoader = new SplatClipLoader();
    this.sphereTex = createCheckeredSphereTexture();

    // SPZ / Spark Lite Performance
    this.spark = null;
    this.activeSpz = null;
    this.activeSpzName = '';
    this.sparkPreset = isQuest ? 'ultra-lite' : 'lite';
    this.sparkConfig = { ...LITE_PRESETS[this.sparkPreset] };
    this.spzTransform = { x: 0, y: 0, z: 0, rotYDeg: 0, scale: 1, flipped: false };

    // VSplat + Hidden Retarget Skeleton
    this.vsplatGroup = new THREE.Group();
    this.vsplatGroup.name = 'VSPLAT_RETARGET_ROOT';
    this.vsplatGroup.position.set(0, 0, -1.65);
    this.scene.add(this.vsplatGroup);

    this.skeletonUrl = './assets/models/skeleton.glb';
    this.skeletonBytes = null;
    this.skelData = null;
    this.vsplatModel = null;
    this.activeClip = null;
    this.animPlaying = true;
    this.skeletonYawOffset = 0;

    // Spawnable GLB Catalog, Mixers & Scene Selection
    this.modelCatalog = new Map();
    this.sceneItems = new Map();
    this.mixers = [];
    this.selectedId = null;
    this.moveSelectedMode = false;
    this._entitySeq = 1;

    this._selBox = new THREE.Box3();
    this._selHelper = new THREE.Box3Helper(this._selBox, 0x38bdf8);
    this._selHelper.visible = false;
    this._selHelper.renderOrder = 990;
    this.scene.add(this._selHelper);

    this._initSparkRenderer();
  }

  getFrontSpawnPose(dist = 0.92, yOffset = -0.18) {
    const hp = this.getHeadPose?.() || null;
    const headPos = hp?.headPos ? hp.headPos.clone() : this.camera.getWorldPosition(new THREE.Vector3());
    const headFwd = hp?.headFwd ? hp.headFwd.clone() : this.camera.getWorldDirection(new THREE.Vector3());
    const headUp = hp?.headUp ? hp.headUp.clone() : new THREE.Vector3(0, 1, 0);
    const rigY = hp?.rigY ?? 0;

    const horiz = headFwd.clone();
    horiz.y = 0;
    if (horiz.lengthSq() < 0.04) {
      horiz.copy(headUp);
      if (headFwd.y < 0) horiz.negate();
      horiz.y = 0;
    }
    if (horiz.lengthSq() < 1e-4) horiz.set(0, 0, -1);
    horiz.normalize();

    const pos = headPos.clone().addScaledVector(horiz, dist);
    pos.y = Math.max(rigY + 0.35, headPos.y + yOffset);
    const yaw = Math.atan2(-horiz.x, -horiz.z);
    return { pos, horiz, yaw, rigY };
  }

  // --------------------------------------------------------------------------
  // 1. SPARK RENDERER (CUSTOMIZED LITE PERFORMANCE)
  // --------------------------------------------------------------------------
  _initSparkRenderer() {
    if (!SparkRenderer) { this.onError(new Error('SparkRenderer unavailable from @sparkjsdev/spark')); return; }
    try {
      this.spark = new SparkRenderer({
        renderer: this.renderer,
        preUpdate: true, sortRadial: true, focalAdjustment: 1, preBlurAmount: 0, blurAmount: 0, depthWrite: true,
        ...this.sparkConfig
      });
      this.spark.renderOrder = -10;
      this.scene.add(this.spark);
    } catch (err) { this.onError(err); }
  }

  applyLitePreset(presetName) {
    const preset = LITE_PRESETS[presetName]; if (!preset) return;
    this.sparkPreset = presetName; Object.assign(this.sparkConfig, preset); this._syncSparkProps();
    this.onStatus(`SPZ preset: ${presetName}`);
  }

  setSparkParam(key, value) {
    if (!Number.isFinite(Number(value))) return;
    this.sparkConfig[key] = Number(value); this._syncSparkProps();
  }

  _syncSparkProps() {
    if (!this.spark) return;
    for (const [k, v] of Object.entries(this.sparkConfig)) if (k in this.spark) try { this.spark[k] = v; } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // 2. SPZ / PLY / SPLAT IMPORTER
  // --------------------------------------------------------------------------
  async loadSpzFromFile(file) {
    if (!file) return null;
    return this.loadSpzFromBytes((await file.arrayBuffer()).slice(0), file.name);
  }

  async loadSpzFromBytes(bytes, fileName = 'scene.spz') {
    if (!SplatMesh) throw new Error('SplatMesh unavailable from @sparkjsdev/spark');
    this.onStatus(`Parsing SPZ (${fileName})...`);
    const splat = new SplatMesh({ fileBytes: bytes, fileName, lod: true });
    await splat.initialized;
    splat.frustumCulled = false; splat.renderOrder = -10;
    splat.traverse?.((n) => {
      n.renderOrder = -10;
      const mats = Array.isArray(n.material) ? n.material : (n.material ? [n.material] : []);
      for (const m of mats) if (m) m.depthWrite = false;
    });

    this.unloadSpz();
    this.activeSpz = splat; this.activeSpzName = fileName;
    this.scene.add(splat); this.applySpzTransform(); this.snapSpzFloorToZero();
    this.onSpzChange?.(true);

    this.registerSceneItem({ id: 'scene_spz', label: `SPZ: ${fileName.replace(/\.[^.]+$/, '').slice(0, 14)}`, type: 'spz', object: splat });
    this.selectItem('scene_spz');
    this.onStatus(`SPZ loaded (${fileName}) — ${this.sparkPreset}`);
    return splat;
  }

  unloadSpz() {
    if (this.activeSpz) {
      this.scene.remove(this.activeSpz); this.activeSpz.dispose?.();
      this.activeSpz = null; this.activeSpzName = '';
      this.onSpzChange?.(false);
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

  flipSpz() { this.spzTransform.flipped = !this.spzTransform.flipped; this.applySpzTransform(); this.snapSpzFloorToZero(); return this.spzTransform; }

  snapSpzFloorToZero() {
    if (!this.activeSpz) return this.spzTransform;
    this.activeSpz.position.y = 0; this.activeSpz.updateMatrixWorld(true);
    let box = null;
    try { if (typeof this.activeSpz.getBoundingBox === 'function') box = this.activeSpz.getBoundingBox(); } catch (_) {}
    if (!box || box.isEmpty()) box = new THREE.Box3().setFromObject(this.activeSpz);
    if (box && !box.isEmpty() && Number.isFinite(box.min.y)) {
      this.spzTransform.y = Number((-box.min.y * this.spzTransform.scale).toFixed(2));
      this.applySpzTransform();
    }
    return this.spzTransform;
  }

  // --------------------------------------------------------------------------
  // 3. VSPLAT & RETARGETING SKELETON (EXACT teacher.js WORKFLOW — NO MESH!)
  // --------------------------------------------------------------------------
  async loadSkeletonFromUrl(url = './assets/models/skeleton.glb') {
    this.skeletonUrl = url;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Skeleton not found (${res.status}) at ${url}`);
    return this.loadSkeletonFromBytes(await res.arrayBuffer(), url.split('/').pop() || 'skeleton.glb');
  }

  async loadSkeletonFromFile(file) {
    if (!file) return null;
    return this.loadSkeletonFromBytes(await file.arrayBuffer(), file.name);
  }

  async loadSkeletonFromBytes(bytes, name = 'skeleton.glb') {
    this.skeletonBytes = bytes.slice(0);
    this.skelData = parseSkeletonData(this.skeletonBytes);
    this.onStatus(`Retarget skeleton parsed (${name}, ${this.skelData.joints.length} joints, hidden)`);
    return this.skelData;
  }

  async loadVsplatFromFile(file) {
    if (!file) return null;
    return this.loadVsplatFromBytes((await file.arrayBuffer()).slice(0), file.name);
  }

  async loadVsplatFromBytes(bytes, name = 'character.vsplat') {
    this.onStatus(`Loading VSplat (${name})...`);
    if (!this.skelData) {
      try { await this.loadSkeletonFromUrl(this.skeletonUrl); } catch (_) {}
    }

    const model = await new VSplatLoader().parseAsync(bytes.slice(0));
    model.renderOrder = 2;
    model.frustumCulled = false;
    model.traverse((n) => {
      n.userData.isVsplat = true;
      n.frustumCulled = false;
      n.renderOrder = 2;
      for (const m of (Array.isArray(n.material) ? n.material : (n.material ? [n.material] : []))) {
        m.fog = false;
        m.depthTest = true;
        m.depthWrite = false;
      }
    });

    this.unloadVsplat();
    this.vsplatModel = model;
    this.vsplatGroup.add(model);

    const { pos, rigY } = this.getFrontSpawnPose(1.55, 0);
    this.vsplatGroup.position.set(pos.x, rigY, pos.z);
    const hp = this.getHeadPose?.()?.headPos || this.camera.position;
    this.vsplatGroup.lookAt(hp.x, rigY, hp.z);
    this.skeletonYawOffset = this.vsplatGroup.rotation.y;

    if (this.activeClip) this._playClip(this.activeClip);

    this.registerSceneItem({
      id: 'scene_vsplat',
      label: `VSplat: ${name.replace(/\.[^.]+$/, '').slice(0, 12)}`,
      type: 'vsplat',
      object: this.vsplatGroup
    });
    this.selectItem('scene_vsplat');
    this.onStatus(`VSplat loaded: ${name}`);
    return model;
  }

  unloadVsplat() {
    if (this.vsplatModel) {
      try { this.vsplatModel.stop?.(); } catch (_) {}
      this.vsplatGroup.remove(this.vsplatModel);
      this.vsplatModel = null;
      this.unregisterSceneItem('scene_vsplat');
    }
  }

  async loadAnimationFromFile(file) {
    if (!file) return null;
    return this.loadAnimationFromBytes((await file.arrayBuffer()).slice(0), file.name);
  }

  async loadAnimationFromBytes(bytes, fileName = 'anim.fbx') {
    const lower = fileName.toLowerCase();
    let clip = null;
    if (lower.endsWith('.fbx')) {
      if (!this.skelData) await this.loadSkeletonFromUrl(this.skeletonUrl);
      this.onStatus(`Retargeting ${fileName} -> skeleton.glb...`);
      const clipGlb = retargetFbxToClipGlb(this.skelData, bytes, 24, fileName.replace(/\.[^.]+$/, ''));
      clip = await this.clipLoader.parseAsync(clipGlb);
    } else {
      this.onStatus(`Loading animation GLB (${fileName})...`);
      clip = await this.clipLoader.parseAsync(bytes.slice(0));
    }

    this.activeClip = clip;
    this.animPlaying = true;
    if (this.vsplatModel) this._playClip(clip);
    this.onStatus(`Playing retargeted clip: ${fileName}`);
    return clip;
  }

  _playClip(clip) {
    if (!this.vsplatModel || !clip) return;
    try { this.vsplatModel.play(clip, { loop: true }); } catch { this.vsplatModel.play(clip); }
    this.vsplatModel.paused = !this.animPlaying;
    this.vsplatModel.update?.(0);
  }

  setAnimPlaying(playing) { this.animPlaying = !!playing; if (this.vsplatModel) this.vsplatModel.paused = !this.animPlaying; }

  resetCharacterPose() {
    if (!this.vsplatModel) return;
    try { this.vsplatModel.stop?.(); } catch (_) {}
    this.vsplatModel.paused = true;
    this.vsplatModel.update?.(0);
  }

  rotateVsplatYaw90() {
    this.skeletonYawOffset += Math.PI * 0.5;
    this.vsplatGroup.rotation.y = this.skeletonYawOffset;
  }

  // --------------------------------------------------------------------------
  // 4. UNIFIED SCENE ITEM SELECTION / RESIZE / ROTATE / DELETE
  // --------------------------------------------------------------------------
  registerSceneItem({ id, label, type, object, entity = null }) {
    this.sceneItems.set(id, { id, label, type, object, entity, defaultPos: object.position.clone(), defaultQuat: object.quaternion.clone(), defaultScale: object.scale.clone() });
    this.onSceneChange();
  }
  unregisterSceneItem(id) {
    if (!this.sceneItems.has(id)) return;
    this.sceneItems.delete(id);
    if (this.selectedId === id) { this.selectedId = null; this.moveSelectedMode = false; this._selHelper.visible = false; }
    this.onSceneChange();
  }
  getSelectableItems() { return Array.from(this.sceneItems.values()); }
  selectItem(id) { if (id && !this.sceneItems.has(id)) id = null; this.selectedId = id; if (!id) this.moveSelectedMode = false; this.onSceneChange(); return this.getSelectedItem(); }
  getSelectedItem() { return this.selectedId ? this.sceneItems.get(this.selectedId) || null : null; }
  setMoveSelectedMode(enabled) { this.moveSelectedMode = !!enabled && !!this.getSelectedItem(); this.onSceneChange(); return this.moveSelectedMode; }

  scaleSelected(factor) {
    const item = this.getSelectedItem(); if (!item?.object) return false;
    item.object.scale.setScalar(THREE.MathUtils.clamp(item.object.scale.x * factor, 0.08, 8.0));
    item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.entity?.group?.userData) item.entity.group.userData._handCol = null;
    return true;
  }
  rotateSelectedY(deg) {
    const item = this.getSelectedItem(); if (!item?.object) return false;
    item.object.rotateY(THREE.MathUtils.degToRad(deg)); item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.type === 'vsplat') this.skeletonYawOffset = item.object.rotation.y;
    return true;
  }
  resetSelected() {
    const item = this.getSelectedItem(); if (!item?.object) return false;
    item.object.position.copy(item.defaultPos); item.object.quaternion.copy(item.defaultQuat); item.object.scale.copy(item.defaultScale);
    item.object.updateMatrixWorld(true);
    if (item.type === 'spz') this.syncSpzTransformFromObject();
    if (item.entity) {
      item.entity.floatingUntilGrab = true;
      item.entity.physics.vel.set(0, 0, 0);
      item.entity.physics.angVel.set(0, 0, 0);
      if (item.entity.group?.userData) item.entity.group.userData._handCol = null;
    }
    return true;
  }
  deleteSelected(onRemoveEntity) {
    const item = this.getSelectedItem(); if (!item) return false;
    if (item.type === 'spz') { this.unloadSpz(); return true; }
    if (item.type === 'vsplat') { this.unloadVsplat(); return true; }
    if (item.entity) { if (item.entity.group?.parent) item.entity.group.parent.remove(item.entity.group); onRemoveEntity?.(item.entity); this.unregisterSceneItem(item.id); return true; }
    return false;
  }

  // --------------------------------------------------------------------------
  // 5. GLB MODEL CATALOG & REAL-SIZE SPAWNER (WITH SkeletonUtils.clone!)
  // --------------------------------------------------------------------------
  async importGlbToCatalog(file) {
    if (!file) return null;
    const bytes = (await file.arrayBuffer()).slice(0);
    const parsed = await new Promise((res, rej) => this.gltfLoader.parse(bytes, '', res, rej));
    const cleanLabel = file.name.replace(/\.glb$/i, '').slice(0, 16);
    const id = 'glb_' + cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + this.modelCatalog.size;

    const tpl = parsed.scene;
    const box = computeVisibleMeshBox(tpl);
    let unitFactor = 1.0;
    if (!box.isEmpty()) {
      const sz = new THREE.Vector3(); box.getSize(sz);
      const maxDim = Math.max(sz.x, sz.y, sz.z);
      if (maxDim > 80) unitFactor = 0.001;
      else if (maxDim > 20) unitFactor = 0.01;
      else if (maxDim < 0.01 && maxDim > 0) unitFactor = 0.25 / maxDim;
    }

    this.modelCatalog.set(id, { id, label: cleanLabel, template: tpl, animations: parsed.animations || [], unitFactor });
    this.onCatalogChange();
    this.onStatus(`Imported "${cleanLabel}" (1:1 real size)`);
    return id;
  }

  getCatalogEntries() {
    const builtins = [
      { id: 'builtin_sphere', label: 'Test Sphere', builtin: true },
      { id: 'builtin_cube', label: 'Cube', builtin: true },
      { id: 'builtin_cylinder', label: 'Cylinder', builtin: true },
      { id: 'builtin_torus', label: 'Torus', builtin: true }
    ];
    return [...builtins, ...Array.from(this.modelCatalog.values()).map((e) => ({ id: e.id, label: e.label, builtin: false }))];
  }

  spawnEntity(id, position = null, { floating = true } = {}) {
    const group = new THREE.Group(), seq = this._entitySeq++;
    group.name = `SPAWN_${id}_${seq}`;
    let label = id, mass = 1.0, collider = null, broadR = 0.12, spawnYOff = -0.16;

    if (id === 'builtin_sphere') {
      const r = 0.095;
      group.add(new THREE.Mesh(new THREE.SphereGeometry(r, 32, 24), new THREE.MeshStandardMaterial({ map: this.sphereTex, roughness: 0.25, metalness: 0.18 })));
      label = `Sphere #${seq}`; mass = 0.75; collider = { kind: 'sphere', radius: r }; broadR = r;
    } else if (id === 'builtin_cube') {
      const s = 0.17;
      group.add(new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.36, metalness: 0.15 })));
      label = `Cube #${seq}`; mass = 1.1; collider = { kind: 'box', half: new THREE.Vector3(s * 0.5, s * 0.5, s * 0.5) }; broadR = s * 0.85;
    } else if (id === 'builtin_cylinder') {
      const r = 0.072, h = 0.21;
      group.add(new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 28), new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.32, metalness: 0.22 })));
      label = `Cylinder #${seq}`; mass = 0.95; collider = { kind: 'cylinder', radius: r, halfH: h * 0.5 }; broadR = Math.hypot(r, h * 0.5);
    } else if (id === 'builtin_torus') {
      const majorR = 0.095, tubeR = 0.032;
      group.add(new THREE.Mesh(new THREE.TorusGeometry(majorR, tubeR, 20, 36), new THREE.MeshStandardMaterial({ color: 0x9333ea, roughness: 0.24, metalness: 0.42 })));
      label = `Torus #${seq}`; mass = 0.7; collider = { kind: 'torus', majorR, tubeR }; broadR = majorR + tubeR;
    } else {
      const entry = this.modelCatalog.get(id); if (!entry) return null;

      // SkeletonUtils.clone preserves SkinnedMesh skeletons so rigged GLBs NEVER disappear!
      const clone = SkeletonUtils.clone(entry.template);
      if (entry.unitFactor !== 1.0) clone.scale.multiplyScalar(entry.unitFactor);
      clone.traverse((o) => {
        if (o.isMesh || o.isSkinnedMesh) {
          o.visible = true;
          o.frustumCulled = false;
        }
      });

      const box = computeVisibleMeshBox(clone);
      const half = new THREE.Vector3(0.16, 0.16, 0.16);
      if (!box.isEmpty()) {
        const sz = new THREE.Vector3(), center = new THREE.Vector3();
        box.getSize(sz); box.getCenter(center);
        // Center horizontally & vertically cleanly around group's local origin
        clone.position.sub(center);
        half.set(Math.max(0.03, sz.x * 0.5), Math.max(0.03, sz.y * 0.5), Math.max(0.03, sz.z * 0.5));
        broadR = Math.max(half.x, half.z);
        if (sz.y > 0.7) spawnYOff = -0.35;
      }

      group.add(clone);
      label = `${entry.label} #${seq}`;
      mass = THREE.MathUtils.clamp(0.4 + half.x * half.y * half.z * 32, 0.5, 25);
      collider = { kind: 'box', half };

      // Play first embedded animation automatically if GLB has one (e.g. animated animal!)
      if (entry.animations?.length) {
        const mixer = new THREE.AnimationMixer(clone);
        mixer.clipAction(entry.animations[0]).play();
        this.mixers.push(mixer);
      }
    }

    this.onEnhanceObject?.(group);

    if (position) {
      group.position.copy(position);
    } else {
      // Always place comfortably in front of the user (0.85m + half-width ahead, NEVER inside user!)
      const spawnDist = THREE.MathUtils.clamp(0.85 + broadR, 0.95, 3.0);
      const { pos, rigY } = this.getFrontSpawnPose(spawnDist, spawnYOff);
      const minLocalY = collider?.kind === 'sphere' ? collider.radius : (collider?.half?.y || 0.15);
      if (pos.y - minLocalY < rigY + 0.02) pos.y = rigY + minLocalY + 0.02;
      group.position.copy(pos);
    }

    this.scene.add(group);
    const entity = {
      id: group.name, label, group, collider, grabbable: true, isHeld: false, heldBy: null, floatingUntilGrab: floating,
      physics: { enabled: true, gravity: !floating, mass, vel: new THREE.Vector3(), angVel: new THREE.Vector3() },
      meta: { isStatic: false, defaultGravity: true, defaultPhysicsEnabled: true }
    };
    this.registerSceneItem({ id: entity.id, label, type: 'model', object: group, entity });
    this.selectItem(entity.id);
    return entity;
  }

  // --------------------------------------------------------------------------
  // 6. PER-FRAME UPDATE
  // --------------------------------------------------------------------------
  update(dt) {
    if (this.spark) this.spark.preUpdate = !this.renderer.xr.isPresenting;
    if (this.vsplatModel && !this.vsplatModel.paused) this.vsplatModel.update?.(dt);
    for (let i = 0; i < this.mixers.length; i++) this.mixers[i].update(dt);

    const sel = this.getSelectedItem();
    if (sel?.object?.parent) {
      if (sel.entity?.collider?.half) {
        // Stable world box for skinned/animated GLBs too
        const h = sel.entity.collider.half, s = sel.object.scale;
        const r = Math.max(h.x * s.x, h.y * s.y, h.z * s.z);
        this._selBox.setFromCenterAndSize(sel.object.position, new THREE.Vector3(h.x * s.x * 2, h.y * s.y * 2, h.z * s.z * 2));
        if (!Number.isFinite(r) || r <= 0) this._selBox.setFromObject(sel.object);
      } else {
        this._selBox.setFromObject(sel.object);
      }
      if (!this._selBox.isEmpty()) {
        this._selHelper.visible = true;
        this._selHelper.material.color.setHex(this.moveSelectedMode ? 0x22c55e : 0x38bdf8);
      } else this._selHelper.visible = false;
    } else this._selHelper.visible = false;
  }

  dispose() {
    this.unloadSpz(); this.unloadVsplat();
    if (this._selHelper.parent) this._selHelper.parent.remove(this._selHelper);
    if (this.spark) { this.scene.remove(this.spark); this.spark.dispose?.(); this.spark = null; }
    this.sphereTex.dispose();
  }
}