

// hands.js — Based directly on hands.txt (swept virtualWrist, 1-DOF solveSweptJointAngle,
// surface-wrap lock, solid palm/finger collision, & left-palm toolbar summon),
// plus fast analytic primitive colliders & selected-item drag mode.
export function initHands(APP) {
  const THREE = APP.THREE;
  if (!THREE || !APP.scene || !APP.gltfLoader) return null;

  if (typeof APP._handsCleanup === 'function') {
    try { APP._handsCleanup(); } catch (_) {}
  }

  // Left-palm HUD summon feedback ring
  const palmRingMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false
  });
  const palmRingMesh = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.034, 28), palmRingMat);
  palmRingMesh.visible = false;
  palmRingMesh.renderOrder = 998;
  APP.scene.add(palmRingMesh);

  function makeGrabSlot() {
    return {
      ent: null, mode: 'power', relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion(),
      grabOffset: new THREE.Vector3(), grabTime: 0, grabBlend: 0, releaseFrames: 0,
      lastReleasedEnt: null, lastReleasedTime: 0, history: []
    };
  }

  const armState = {
    enabled: true,
    loaded: false,
    loading: false,
    sourceName: '',
    root: null,
    sideMeshes: { left: [], right: [] },
    rigs: { left: null, right: null },
    hasConnectedTorso: false,
    torsoShoulderLocalMid: new THREE.Vector3(0, 1.35, 0),
    inspectReport: 'No dual-arm .glb loaded yet.',
    bodyYaw: 0,
    yawInit: false,
    loggedErr: false,
    trackWatch: {
      left: { lastPos: new THREE.Vector3(), lastQuat: new THREE.Quaternion(), staleFrames: 0, lostFrames: 0 },
      right: { lastPos: new THREE.Vector3(), lastQuat: new THREE.Quaternion(), staleFrames: 0, lostFrames: 0 }
    },
    smoothRaw: {
      left: { init: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
      right: { init: false, pos: new THREE.Vector3(), quat: new THREE.Quaternion() }
    },
    smoothCurl: {
      left: { init: false, curl: 0, thumbIndexDist: 1 },
      right: { init: false, curl: 0, thumbIndexDist: 1 }
    },
    smoothFingers: { left: {}, right: {} },
    heldFingerAngles: { left: {}, right: {} },
    virtualWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevVirtualWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevWQuat: { left: new THREE.Quaternion(), right: new THREE.Quaternion() },
    virtualInit: { left: false, right: false },
    handVel: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    handDelta: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevRealWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevInit: { left: false, right: false },
    localPads: { left: null, right: null },
    fingerAngles: { left: {}, right: {} },
    fingerGuards: { left: [], right: [] },
    guardTTL: { left: 0, right: 0 },
    curlGrab: { left: makeGrabSlot(), right: makeGrabSlot() },
    squeezedEnts: new Map(),
    spinningEnts: new Set()
  };

  const ctrlGrab = {
    left: { ent: null, relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion(), history: [] },
    right: { ent: null, relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion(), history: [] }
  };
  const sceneDrag = {
    active: false, side: null, isHand: false, itemId: null,
    startAnchor: new THREE.Vector3(), startObjPos: new THREE.Vector3()
  };
  const controllerHapticCooldown = { left: 0, right: 0 };
  const zeroVecTmp = new THREE.Vector3();

  function adaptiveFilterAngle(prevVal, targetVal, dt, minHz = 15, maxHz = 72) {
    if (prevVal === undefined || !Number.isFinite(prevVal)) return targetVal;
    const diff = targetVal - prevVal;
    const speed = Math.abs(diff) / Math.max(0.004, dt);
    const hz = THREE.MathUtils.lerp(minHz, maxHz, THREE.MathUtils.clamp((speed - 0.12) / 3.2, 0, 1));
    return prevVal + diff * (1.0 - Math.exp(-Math.max(0.004, dt) * hz));
  }

  function adaptiveFilterDir(prevDir, targetDir, dt, minHz = 16, maxHz = 76) {
    if (!prevDir || prevDir.lengthSq() < 1e-6) return targetDir.clone().normalize();
    const ang = prevDir.angleTo(targetDir);
    const speed = ang / Math.max(0.004, dt);
    const hz = THREE.MathUtils.lerp(minHz, maxHz, THREE.MathUtils.clamp((speed - 0.10) / 3.0, 0, 1));
    prevDir.lerp(targetDir, 1.0 - Math.exp(-Math.max(0.004, dt) * hz));
    if (prevDir.lengthSq() < 1e-8) prevDir.copy(targetDir);
    return prevDir.normalize();
  }

  function wakeEntityPhysics(ent) {
    if (!ent) return;
    ent.floatingUntilGrab = false;
    if (ent.physics) {
      ent.physics.enabled = true;
      ent.physics.gravity = APP.gravityEnabled !== false;
    }
  }

  // ====================================================================
  // 1. SIDE & BONE ROLE MAPPER (from hands.txt)
  // ====================================================================
  function detectSide(name) {
    const s = String(name || '');
    const lW = /left/i.test(s), rW = /right/i.test(s);
    if (lW && !rW) return 'left'; if (rW && !lW) return 'right';
    const lS = /(^|[_\.\-:\s])l([_\.\-:\s\d]|$)/i.test(s), rS = /(^|[_\.\-:\s])r([_\.\-:\s\d]|$)/i.test(s);
    if (lS && !rS) return 'left'; if (rS && !lS) return 'right';
    const lC = /[a-z0-9]L([A-Z_\.\-\d]|$)/.test(s), rC = /[a-z0-9]R([A-Z_\.\-\d]|$)/.test(s);
    if (lC && !rC) return 'left'; if (rC && !lC) return 'right';
    return null;
  }

  function isTipBoneName(name) {
    const cleaned = String(name || '')
      .replace(/(^|[_\.\-:\s])(left|right|l|r)([_\.\-:\s\d]|$)/gi, '$1')
      .replace(/(left|right)/gi, '').replace(/[_\.\-:\s]+$/g, '');
    return /(tip|end|nub|distal.?end)$/i.test(cleaned);
  }
  function getBoneDepth(bone) { let d = 0, cur = bone.parent; while (cur) { d++; cur = cur.parent; } return d; }
  function isDescendantOf(child, ancestor) { let cur = child?.parent; while (cur) { if (cur === ancestor) return true; cur = cur.parent; } return false; }

  function mapSideRig(allBones, side) {
    const sideBones = allBones.filter((b) => detectSide(b.name) === side).sort((a, b) => getBoneDepth(a) - getBoneDepth(b));
    if (!sideBones.length) return null;
    const findOne = (re, excludeRe) => sideBones.find((b) => re.test(b.name) && (!excludeRe || !excludeRe.test(b.name))) || null;

    let hand = findOne(/hand|wrist|palm/i, /thumb|index|middle|ring|pinky|little|finger|metacarpal|proximal|intermediate|distal|phalanx|twist/i);
    let foreArm = findOne(/fore.?arm|lower.?arm|arm.?lower|elbow|ulna|radius/i, /hand|wrist|twist/i);
    let upperArm = findOne(/upper.?arm|arm.?upper|humerus|bicep|(^|[_\.\-\s:]|left|right)arm\d*([_\.\-\s]|(?=[LR](?:[^a-z]|$))|$)/i, /fore|lower|hand|wrist|twist|clavicle|collar/i);
    const foreTwist = findOne(/(fore.?arm|lower.?arm|wrist).*twist|twist.*(fore|lower|wrist)/i, null);
    let clavicle = findOne(/clavicle|collar|shoulder/i, /fore|lower|hand|wrist|twist/i);

    if (!foreArm && hand && hand.parent?.isBone && detectSide(hand.parent.name) === side && !/twist/i.test(hand.parent.name)) foreArm = hand.parent;
    if (!upperArm && foreArm && foreArm.parent?.isBone && detectSide(foreArm.parent.name) === side && !/spine|chest|neck|head|pelvis|hips|twist/i.test(foreArm.parent.name)) {
      if (!/clavicle|collar/i.test(foreArm.parent.name)) { upperArm = foreArm.parent; if (upperArm === clavicle) clavicle = null; }
    }
    if (clavicle && upperArm && !isDescendantOf(upperArm, clavicle)) clavicle = null;

    const fingerMap = {};
    for (const [fKey, fRe] of Object.entries({ thumb: /thumb/i, index: /index/i, middle: /middle/i, ring: /ring/i, pinky: /pinky|little/i })) {
      fingerMap[fKey] = sideBones.filter((b) => fRe.test(b.name) && !isTipBoneName(b.name)).sort((a, b) => getBoneDepth(a) - getBoneDepth(b)).slice(0, 5);
    }
    if (!Object.values(fingerMap).some((a) => a.length)) {
      for (const [fKey, fRe] of [['thumb', /finger.?0([^0-9]|$)/i], ['index', /finger.?1([^0-9]|$)/i], ['middle', /finger.?2([^0-9]|$)/i], ['ring', /finger.?3([^0-9]|$)/i], ['pinky', /finger.?4([^0-9]|$)/i]]) {
        fingerMap[fKey] = sideBones.filter((b) => fRe.test(b.name) && !isTipBoneName(b.name)).sort((a, b) => getBoneDepth(a) - getBoneDepth(b)).slice(0, 5);
      }
    }
    if (!hand && !upperArm && !Object.values(fingerMap).some((a) => a.length)) return null;

    return {
      side, clavicle, upperArm, foreArm, foreTwist, hand, fingers: fingerMap, fingerStartOffset: {},
      upperLen: 0.28, foreLen: 0.25, clavLen: 0,
      restClavOffset: new THREE.Vector3(), restUpperPosLocal: new THREE.Vector3(), restForePosLocal: new THREE.Vector3(),
      restUpperScale: new THREE.Vector3(1, 1, 1), restForeScale: new THREE.Vector3(1, 1, 1), restHandScale: new THREE.Vector3(1, 1, 1),
      prevForeRoll: 0, hasPrevForeRoll: false, cal: {}
    };
  }

  // ====================================================================
  // 2. AUTO-SCALE, MESH-THICKNESS & REST-POSE CALIBRATION (from hands.txt)
  // ====================================================================
  function makeBasisQuat(xAxis, yAxis, zAxis) {
    return new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(xAxis.clone().normalize(), yAxis.clone().normalize(), zAxis.clone().normalize())
    );
  }

  function normalizeArmScaleSafely(root, rigL, rigR) {
    root.updateMatrixWorld(true);
    const rig = (rigL?.upperArm && rigL?.foreArm && rigL?.hand) ? rigL : ((rigR?.upperArm && rigR?.foreArm && rigR?.hand) ? rigR : null);
    let factor = 1.0, reason = '1:1 meters';
    if (rig) {
      const pU = new THREE.Vector3(), pF = new THREE.Vector3(), pH = new THREE.Vector3();
      rig.upperArm.getWorldPosition(pU); rig.foreArm.getWorldPosition(pF); rig.hand.getWorldPosition(pH);
      const span = pU.distanceTo(pF) + pF.distanceTo(pH);
      if (span > 0.001 && (span < 0.34 || span > 0.85)) { factor = THREE.MathUtils.clamp(0.56 / span, 0.0005, 200.0); reason = `armSpan=${span.toFixed(3)} -> scaled ${factor.toFixed(4)}x`; }
    } else {
      const box = new THREE.Box3().setFromObject(root);
      if (!box.isEmpty()) {
        const size = new THREE.Vector3(); box.getSize(size); const maxDim = Math.max(size.x, size.y, size.z);
        if (maxDim > 2.4 || maxDim < 0.20) { factor = THREE.MathUtils.clamp(1.30 / maxDim, 0.0005, 200.0); reason = `bboxMax=${maxDim.toFixed(3)} -> scaled ${factor.toFixed(4)}x`; }
      }
    }
    if (Math.abs(factor - 1.0) > 0.01) { root.scale.multiplyScalar(factor); root.updateMatrixWorld(true); }
    const checkBox = new THREE.Box3().setFromObject(root);
    if (!checkBox.isEmpty()) {
      const sz = new THREE.Vector3(); checkBox.getSize(sz); const md = Math.max(sz.x, sz.y, sz.z);
      if (md > 2.6) { const clampF = 1.45 / md; root.scale.multiplyScalar(clampF); root.updateMatrixWorld(true); reason += ` (clamped ${clampF.toFixed(3)}x)`; }
    }
    return reason;
  }

  function measureFingerMeshDimensions(root, rig, wp) {
    const boneSet = new Set(), boneSegMap = new Map();
    for (const [fKey, bones] of Object.entries(rig.fingers)) {
      const calList = rig.cal.fingers[fKey] || [];
      for (let i = 0; i < bones.length; i++) {
        const b = bones[i], cal = calList[i]; if (!b || !cal) continue;
        boneSet.add(b); const wq = new THREE.Quaternion(); b.getWorldQuaternion(wq);
        boneSegMap.set(b, { origin: wp(b), dirW: cal.dirLocal.clone().applyQuaternion(wq).normalize(), segLen: cal.segLen, isLast: i === bones.length - 1, rads: [], maxProj: 0 });
      }
    }
    if (!boneSet.size) return;
    const vTmp = new THREE.Vector3(), diffTmp = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse((m) => {
      if (!m.isMesh || !m.geometry?.attributes?.position) return;
      const pos = m.geometry.attributes.position, vertCount = pos.count, stride = vertCount > 9000 ? Math.ceil(vertCount / 9000) : 1;
      if (m.isSkinnedMesh && m.skeleton && m.geometry.attributes.skinIndex && m.geometry.attributes.skinWeight) {
        const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, skBones = m.skeleton.bones, idxMap = new Map();
        for (let bi = 0; bi < skBones.length; bi++) if (boneSet.has(skBones[bi])) idxMap.set(bi, boneSegMap.get(skBones[bi]));
        if (!idxMap.size) return;
        for (let v = 0; v < vertCount; v += stride) {
          let bestBi = -1, bestW = 0.48;
          const w0 = sw.getX(v), w1 = sw.getY(v), w2 = sw.getZ(v), w3 = sw.getW(v);
          if (w0 > bestW) { bestW = w0; bestBi = si.getX(v); } if (w1 > bestW) { bestW = w1; bestBi = si.getY(v); }
          if (w2 > bestW) { bestW = w2; bestBi = si.getZ(v); } if (w3 > bestW) { bestW = w3; bestBi = si.getW(v); }
          const rec = idxMap.get(bestBi); if (!rec) continue;
          vTmp.fromBufferAttribute(pos, v).applyMatrix4(m.matrixWorld); diffTmp.subVectors(vTmp, rec.origin);
          const proj = diffTmp.dot(rec.dirW); if (proj < 0.002 || proj > rec.segLen * (rec.isLast ? 1.65 : 0.95)) continue;
          const perpSq = diffTmp.lengthSq() - proj * proj;
          if (perpSq > 0 && perpSq < 0.016 * 0.016) { if (proj <= rec.segLen * 0.98) rec.rads.push(Math.sqrt(perpSq)); if (proj > rec.maxProj) rec.maxProj = proj; }
        }
      }
    });
    for (const [fKey, bones] of Object.entries(rig.fingers)) {
      const calList = rig.cal.fingers[fKey] || [];
      for (let i = 0; i < bones.length; i++) {
        const cal = calList[i], rec = boneSegMap.get(bones[i]); if (!cal || !rec) continue;
        if (rec.rads.length >= 6) { rec.rads.sort((a, b) => a - b); cal.segRad = THREE.MathUtils.clamp(rec.rads[Math.min(rec.rads.length - 1, Math.floor(rec.rads.length * 0.75))], 0.0065, 0.0125); }
        if (rec.isLast && rec.maxProj > cal.segLen && rec.maxProj < 0.046) cal.segLen = THREE.MathUtils.clamp(rec.maxProj * 0.94, cal.segLen, 0.044);
      }
    }
  }

  function calibrateRig(rig) {
    if (!rig) return;
    armState.root.updateMatrixWorld(true);
    const wp = (b) => { const v = new THREE.Vector3(); if (b) b.getWorldPosition(v); return v; };
    const wq = (b) => { const q = new THREE.Quaternion(); if (b) b.getWorldQuaternion(q); return q; };

    if (rig.upperArm) { rig.restUpperPosLocal.copy(rig.upperArm.position); rig.restUpperScale.copy(rig.upperArm.scale); }
    if (rig.foreArm) { rig.restForePosLocal.copy(rig.foreArm.position); rig.restForeScale.copy(rig.foreArm.scale); }
    if (rig.hand) rig.restHandScale.copy(rig.hand.scale);
    if (rig.clavicle && rig.upperArm) { rig.restClavOffset.copy(wp(rig.upperArm)).sub(wp(rig.clavicle)); rig.clavLen = rig.restClavOffset.length(); }
    if (rig.upperArm && rig.foreArm) rig.upperLen = THREE.MathUtils.clamp(wp(rig.upperArm).distanceTo(wp(rig.foreArm)), 0.14, 0.44);
    if (rig.foreArm && rig.hand) rig.foreLen = THREE.MathUtils.clamp(wp(rig.foreArm).distanceTo(wp(rig.hand)), 0.14, 0.42);

    const handPos = rig.hand ? wp(rig.hand) : new THREE.Vector3();
    for (const fKey of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
      const bones = rig.fingers[fKey] || []; if (!bones.length) continue;
      if (fKey !== 'thumb') {
        const d0 = wp(bones[0]).distanceTo(handPos), isMeta = /meta|carpal|palm|00/i.test(bones[0].name), isProx = /prox|0?1$/i.test(bones[0].name);
        if (bones.length >= 5) { rig.fingers[fKey] = bones.slice(0, 4); rig.fingerStartOffset[fKey] = 0; }
        else if (bones.length === 4) {
          const seg0 = wp(bones[1]).distanceTo(wp(bones[0])), seg1 = wp(bones[2]).distanceTo(wp(bones[1])), lastHasChild = !!bones[3].children?.some((c) => c.isBone);
          const isMix = !isMeta && (isProx || (!lastHasChild && d0 > 0.042 && d0 > seg0 * 0.92 && seg0 >= seg1 * 0.9));
          rig.fingers[fKey] = isMix ? bones.slice(0, 3) : bones.slice(0, 4); rig.fingerStartOffset[fKey] = isMix ? 1 : 0;
        } else if (bones.length === 3) rig.fingerStartOffset[fKey] = isMeta ? 0 : 1;
        else rig.fingerStartOffset[fKey] = 1;
      } else { if (bones.length >= 4) rig.fingers[fKey] = bones.slice(0, 3); rig.fingerStartOffset[fKey] = 0; }
    }

    const idxKey = (rig.fingerStartOffset.index ?? 1) === 0 && rig.fingers.index?.[1] ? 1 : 0;
    const midKey = (rig.fingerStartOffset.middle ?? 1) === 0 && rig.fingers.middle?.[1] ? 1 : 0;
    const pnkKey = (rig.fingerStartOffset.pinky ?? 1) === 0 && rig.fingers.pinky?.[1] ? 1 : 0;
    const midBase = rig.fingers.middle?.[midKey] ? wp(rig.fingers.middle[midKey]) : (rig.fingers.index?.[idxKey] ? wp(rig.fingers.index[idxKey]) : handPos.clone().add(new THREE.Vector3(0, 0, -0.08)));
    const idxBase = rig.fingers.index?.[idxKey] ? wp(rig.fingers.index[idxKey]) : midBase.clone();
    const pnkBase = rig.fingers.pinky?.[pnkKey] ? wp(rig.fingers.pinky[pnkKey]) : midBase.clone().add(new THREE.Vector3(rig.side === 'left' ? -0.04 : 0.04, 0, 0));

    const fwd = midBase.clone().sub(handPos); if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
    let across = idxBase.clone().sub(pnkBase); if (across.lengthSq() < 1e-6) across.set(rig.side === 'left' ? 1 : -1, 0, 0); across.normalize();
    const dorsal = (rig.side === 'left' ? new THREE.Vector3().crossVectors(across, fwd) : new THREE.Vector3().crossVectors(fwd, across)).normalize();
    const xrZ = fwd.clone().negate(), xrX = new THREE.Vector3().crossVectors(dorsal, xrZ).normalize();
    const qXRRestHand = makeBasisQuat(xrX, dorsal, xrZ), invQXRRestHand = qXRRestHand.clone().invert();
    if (rig.hand) rig.cal.handOffset = invQXRRestHand.clone().multiply(wq(rig.hand));

    const safeUpForDir = (dirW, prefUp) => Math.abs(prefUp.dot(dirW)) < 0.92 ? prefUp : (Math.abs(dirW.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1));
    if (rig.clavicle && rig.upperArm && rig.clavLen > 1e-4) { const d = wp(rig.upperArm).sub(wp(rig.clavicle)).normalize(), u = safeUpForDir(d, new THREE.Vector3(0, 1, 0)); rig.cal.clavDirLocal = d.clone().applyQuaternion(wq(rig.clavicle).invert()).normalize(); rig.cal.clavUpLocal = u.clone().applyQuaternion(wq(rig.clavicle).invert()).normalize(); }
    if (rig.upperArm && rig.foreArm) { const d = wp(rig.foreArm).sub(wp(rig.upperArm)).normalize(), u = safeUpForDir(d, dorsal); rig.cal.upperDirLocal = d.clone().applyQuaternion(wq(rig.upperArm).invert()).normalize(); rig.cal.upperUpLocal = u.clone().applyQuaternion(wq(rig.upperArm).invert()).normalize(); }
    if (rig.foreArm && rig.hand) { const d = wp(rig.hand).sub(wp(rig.foreArm)).normalize(), u = safeUpForDir(d, dorsal); rig.cal.foreDirLocal = d.clone().applyQuaternion(wq(rig.foreArm).invert()).normalize(); rig.cal.foreUpLocal = u.clone().applyQuaternion(wq(rig.foreArm).invert()).normalize(); }
    if (rig.foreTwist && rig.hand) { const d = wp(rig.hand).sub(wp(rig.foreArm || rig.foreTwist)).normalize(), u = safeUpForDir(d, dorsal); rig.cal.foreTwistDirLocal = d.clone().applyQuaternion(wq(rig.foreTwist).invert()).normalize(); rig.cal.foreTwistUpLocal = u.clone().applyQuaternion(wq(rig.foreTwist).invert()).normalize(); }

    let thumbUpRest = dorsal.clone().multiplyScalar(0.62).addScaledVector(across, 0.78).normalize();
    let thumbDirRest = fwd.clone().multiplyScalar(0.70).addScaledVector(across, 0.65).addScaledVector(dorsal, -0.28).normalize();
    const tBones = rig.fingers.thumb || [];
    if (tBones.length >= 2) {
      const d0 = wp(tBones[1]).sub(wp(tBones[0]));
      if (d0.lengthSq() > 1e-6) {
        d0.normalize(); thumbDirRest.copy(d0);
        if (tBones.length >= 3) {
          const d1 = wp(tBones[2]).sub(wp(tBones[1]));
          if (d1.lengthSq() > 1e-6) { d1.normalize(); const bend = d1.clone().addScaledVector(d0, -d1.dot(d0)); if (bend.length() > 0.14) { const candUp = bend.negate().normalize(); if (candUp.dot(thumbUpRest) > 0.1) thumbUpRest.copy(candUp); } }
        }
      }
    }
    rig.cal.thumbRestDirLocal = thumbDirRest.clone().applyQuaternion(invQXRRestHand).normalize();
    rig.cal.thumbRestUpLocal = thumbUpRest.clone().applyQuaternion(invQXRRestHand).normalize();

    rig.cal.fingers = {};
    for (const [fKey, bones] of Object.entries(rig.fingers)) {
      rig.cal.fingers[fKey] = [];
      const fingerDorsal = fKey === 'thumb' ? thumbUpRest : dorsal, knk = (rig.fingerStartOffset[fKey] ?? 0) === 0 ? 1 : 0;
      let prevSegDir = fwd.clone();
      for (let i = 0; i < bones.length; i++) {
        const b = bones[i], nextB = bones[i + 1] || b.children?.find((c) => c.isBone) || null;
        let segVec = nextB ? wp(nextB).sub(wp(b)) : prevSegDir.clone().multiplyScalar(0.024), segLen = segVec.length();
        if (segLen < 0.006) { segLen = 0.024; segVec = prevSegDir.clone(); } else segVec.divideScalar(segLen);
        prevSegDir.copy(segVec);
        const upW = safeUpForDir(segVec, fingerDorsal), invQ = wq(b).invert();
        const defRad = fKey === 'thumb' ? (i === 0 ? 0.0105 : (i === 1 ? 0.0092 : 0.0082)) : (i <= knk ? 0.0096 : (i === bones.length - 1 ? 0.0078 : 0.0086));
        rig.cal.fingers[fKey].push({ dirLocal: segVec.clone().applyQuaternion(invQ).normalize(), upLocal: upW.clone().applyQuaternion(invQ).normalize(), segLen: THREE.MathUtils.clamp(segLen, 0.014, 0.075), segRad: defRad });
      }
    }
    measureFingerMeshDimensions(armState.root, rig, wp);
  }

  // ====================================================================
  // 3. LOST-TRACKING WATCHDOG & ADAPTIVE FILTER (from hands.txt)
  // ====================================================================
  function isHandActivelyTracked(side, slot) {
    const xrHand = slot?.xrHand;
    if (!armState.enabled || !slot?.active || !slot?.isHand || !xrHand) {
      armState.trackWatch[side].lostFrames++;
      armState.smoothRaw[side].init = false;
      armState.smoothCurl[side].init = false;
      return false;
    }
    const jWrist = xrHand.joints?.['wrist'], jIndex = xrHand.joints?.['index-finger-tip'], jThumb = xrHand.joints?.['thumb-tip'], jMiddle = xrHand.joints?.['middle-finger-tip'];
    if (!jWrist?.visible || !jIndex?.visible || !jThumb?.visible || !jMiddle?.visible) {
      armState.trackWatch[side].lostFrames++;
      if (armState.trackWatch[side].lostFrames > 2) { armState.smoothRaw[side].init = false; armState.smoothCurl[side].init = false; }
      return false;
    }
    const wp = new THREE.Vector3(), wq = new THREE.Quaternion();
    jWrist.getWorldPosition(wp); jWrist.getWorldQuaternion(wq);
    if (!Number.isFinite(wp.x) || !Number.isFinite(wp.y) || !Number.isFinite(wp.z) || (wp.lengthSq() < 1e-6 && armState.trackWatch[side].lostFrames > 0)) {
      armState.trackWatch[side].lostFrames++; armState.smoothRaw[side].init = false; armState.smoothCurl[side].init = false; return false;
    }
    const w = armState.trackWatch[side], posDelta = wp.distanceToSquared(w.lastPos), quatDelta = 1.0 - Math.abs(wq.dot(w.lastQuat));
    w.lastPos.copy(wp); w.lastQuat.copy(wq);
    if (posDelta < 1e-10 && quatDelta < 1e-9) w.staleFrames++; else w.staleFrames = 0;
    if (w.staleFrames > 4) { w.lostFrames++; armState.smoothRaw[side].init = false; armState.smoothCurl[side].init = false; return false; }
    w.lostFrames = 0;
    return true;
  }

  function updateFilteredWristPose(side, xrHand, dt, outPos, outQuat) {
    xrHand.joints['wrist'].getWorldPosition(outPos);
    xrHand.joints['wrist'].getWorldQuaternion(outQuat);
    const sr = armState.smoothRaw[side];
    if (!sr.init) { sr.pos.copy(outPos); sr.quat.copy(outQuat); sr.init = true; return; }
    const speed = sr.pos.distanceTo(outPos) / Math.max(0.004, dt), angSpeed = sr.quat.angleTo(outQuat) / Math.max(0.004, dt);
    const posHz = THREE.MathUtils.lerp(18, 95, THREE.MathUtils.clamp((speed - 0.014) / 0.24, 0, 1));
    const rotHz = THREE.MathUtils.lerp(16, 92, THREE.MathUtils.clamp((angSpeed - 0.18) / 2.6, 0, 1));
    sr.pos.lerp(outPos, 1.0 - Math.exp(-Math.max(0.004, dt) * posHz));
    sr.quat.slerp(outQuat, 1.0 - Math.exp(-Math.max(0.004, dt) * rotHz));
    outPos.copy(sr.pos); outQuat.copy(sr.quat);
  }

  // ====================================================================
  // 4. LEFT-PALM TOOLBAR SUMMON CIRCLE & FAST COLLIDER
  // ====================================================================
  const _palmV1 = new THREE.Vector3(), _palmV2 = new THREE.Vector3(), _palmNormal = new THREE.Vector3(), _toHead = new THREE.Vector3();
  let palmTapWasNear = false, lastPalmTapMs = 0;

  function checkLeftPalmSummon(leftSlot, leftPose) {
    if (!leftPose || !APP.headPos || armState.curlGrab.left.ent) {
      palmRingMesh.visible = false; palmTapWasNear = false; return;
    }
    const jW = leftSlot?.xrHand?.joints?.['wrist'], jI = leftSlot?.xrHand?.joints?.['index-finger-metacarpal'], jP = leftSlot?.xrHand?.joints?.['pinky-finger-metacarpal'];
    if (jW?.visible && jI?.visible && jP?.visible) {
      jW.getWorldPosition(_palmV1); jI.getWorldPosition(_palmV2); _palmV2.sub(_palmV1);
      const pP = new THREE.Vector3(); jP.getWorldPosition(pP); pP.sub(_palmV1);
      _palmNormal.crossVectors(_palmV2, pP);
      if (_palmNormal.lengthSq() > 1e-6) _palmNormal.normalize(); else _palmNormal.copy(leftPose.palmDown);
    } else _palmNormal.copy(leftPose.palmDown);

    _toHead.subVectors(APP.headPos, leftPose.palmCenter);
    const dist = _toHead.length();
    if (dist < 0.14 || dist > 0.95) { palmRingMesh.visible = false; palmTapWasNear = false; return; }
    _toHead.divideScalar(dist);

    const normalDot = Math.max(Math.abs(_palmNormal.dot(_toHead)), leftPose.palmDown.dot(_toHead));
    const palmFacingHead = normalDot > 0.42;
    const handIsOpen = leftPose.curl < 0.28 && leftPose.thumbIndexDist > 0.036;
    if (!(palmFacingHead && handIsOpen)) { palmRingMesh.visible = false; palmTapWasNear = false; return; }

    palmRingMesh.visible = true;
    palmRingMesh.position.copy(leftPose.palmCenter).addScaledVector(_toHead, 0.028);
    palmRingMesh.lookAt(APP.headPos);

    const rIdx = APP.hands?.right?.xrHand?.joints?.['index-finger-tip'];
    let tapNear = false;
    if (rIdx?.visible) { rIdx.getWorldPosition(_palmV1); tapNear = _palmV1.distanceTo(palmRingMesh.position) < 0.048; }
    palmRingMat.color.setHex(tapNear ? 0x22c55e : 0x38bdf8);

    const now = performance.now();
    if (tapNear && !palmTapWasNear && now - lastPalmTapMs > 650) {
      lastPalmTapMs = now;
      APP.toolbar?.toggle?.();
    }
    palmTapWasNear = tapNear;
  }

  const cWPos = new THREE.Vector3(), cBox = new THREE.Box3(), cBoxPt = new THREE.Vector3();
  const _subLocal = new THREE.Vector3(), _subInvM = new THREE.Matrix4(), _subClosest = new THREE.Vector3(), _subNormal = new THREE.Vector3();

  function getEntityCollider(ent) {
    const ud = ent?.group?.userData || (ent.group.userData = {});
    if (ud._handCol && performance.now() - ud._handCol.ts < 350) return ud._handCol;
    const c = ent.collider, sc = ent.group.scale.x || 1;
    let broadR = 0.14 * sc;
    if (c?.kind === 'sphere') broadR = c.radius * sc;
    else if (c?.kind === 'box') broadR = c.half.length() * sc;
    else if (c?.kind === 'cylinder') broadR = Math.hypot(c.radius, c.halfH) * sc;
    else if (c?.kind === 'torus') broadR = (c.majorR + c.tubeR) * sc;
    const parts = [];
    ent.group.traverse((m) => {
      if (!m.isMesh || !m.geometry?.attributes?.position || parts.length >= 16) return;
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox && !m.geometry.boundingBox.isEmpty()) parts.push({ mesh: m, localBox: m.geometry.boundingBox.clone() });
    });
    if (!parts.length) parts.push({ fallback: true });
    ud._handCol = { parts, broadR, mass: ent.physics?.mass || 1.0, ts: performance.now() };
    return ud._handCol;
  }

  function getEntityMinY(ent) {
    const c = ent?.collider, sc = ent?.group?.scale?.x || 1;
    if (c?.kind === 'sphere') return ent.group.position.y - c.radius * sc;
    ent.group.updateMatrixWorld(true); cBox.setFromObject(ent.group);
    return cBox.isEmpty() ? ent.group.position.y : cBox.min.y;
  }
  function getEntityWorldCenter(ent, out) {
    if (ent?.collider) return out.copy(ent.group.position);
    ent.group.updateMatrixWorld(true); cBox.setFromObject(ent.group);
    return cBox.isEmpty() ? ent.group.getWorldPosition(out) : cBox.getCenter(out);
  }

  // O(1) Analytic contact for sphere/box/cylinder/torus + OBB fallback for imported GLBs
  function testMeshContactFast(probePtW, probeRadius, ent, outHit) {
    const g = ent?.group; if (!g) return false;
    const c = ent.collider, sc = Math.max(0.05, g.scale.x || 1);

    if (c?.kind === 'sphere') {
      const r = c.radius * sc;
      _subLocal.subVectors(probePtW, g.position);
      const d = _subLocal.length(), need = r + probeRadius;
      if (d >= need) return false;
      if (d > 1e-6) outHit.normal.copy(_subLocal).divideScalar(d); else outHit.normal.set(0, 1, 0);
      outHit.point.copy(g.position).addScaledVector(outHit.normal, r);
      outHit.pen = need - d;
      return true;
    }

    if (c?.kind === 'box' || c?.kind === 'cylinder' || c?.kind === 'torus') {
      _subInvM.copy(g.matrixWorld).invert();
      _subLocal.copy(probePtW).applyMatrix4(_subInvM);
      const prLocal = probeRadius / sc;
      if (c.kind === 'box') {
        const h = c.half, dx = Math.abs(_subLocal.x) - h.x, dy = Math.abs(_subLocal.y) - h.y, dz = Math.abs(_subLocal.z) - h.z;
        const ox = Math.max(dx, 0), oy = Math.max(dy, 0), oz = Math.max(dz, 0);
        const outD = Math.hypot(ox, oy, oz), sdf = outD + Math.min(Math.max(dx, dy, dz), 0);
        if (sdf >= prLocal) return false;
        if (outD > 1e-6) _subNormal.set(Math.sign(_subLocal.x) * ox, Math.sign(_subLocal.y) * oy, Math.sign(_subLocal.z) * oz).divideScalar(outD);
        else if (dx >= dy && dx >= dz) _subNormal.set(_subLocal.x >= 0 ? 1 : -1, 0, 0);
        else if (dy >= dx && dy >= dz) _subNormal.set(0, _subLocal.y >= 0 ? 1 : -1, 0);
        else _subNormal.set(0, 0, _subLocal.z >= 0 ? 1 : -1);
        _subClosest.copy(_subLocal).addScaledVector(_subNormal, -sdf);
        outHit.point.copy(_subClosest).applyMatrix4(g.matrixWorld);
        outHit.normal.copy(_subNormal).transformDirection(g.matrixWorld).normalize();
        outHit.pen = (prLocal - sdf) * sc;
        return true;
      }
      if (c.kind === 'cylinder') {
        const rXZ = Math.hypot(_subLocal.x, _subLocal.z), dx = rXZ - c.radius, dy = Math.abs(_subLocal.y) - c.halfH;
        const ox = Math.max(dx, 0), oy = Math.max(dy, 0), outD = Math.hypot(ox, oy), sdf = outD + Math.min(Math.max(dx, dy), 0);
        if (sdf >= prLocal) return false;
        if (outD > 1e-6) { const nxz = rXZ > 1e-6 ? ox / rXZ : 0; _subNormal.set(_subLocal.x * nxz, Math.sign(_subLocal.y) * oy, _subLocal.z * nxz).normalize(); }
        else if (dx > dy) { if (rXZ > 1e-6) _subNormal.set(_subLocal.x / rXZ, 0, _subLocal.z / rXZ); else _subNormal.set(1, 0, 0); }
        else _subNormal.set(0, _subLocal.y >= 0 ? 1 : -1, 0);
        _subClosest.copy(_subLocal).addScaledVector(_subNormal, -sdf);
        outHit.point.copy(_subClosest).applyMatrix4(g.matrixWorld);
        outHit.normal.copy(_subNormal).transformDirection(g.matrixWorld).normalize();
        outHit.pen = (prLocal - sdf) * sc;
        return true;
      }
      const rXY = Math.hypot(_subLocal.x, _subLocal.y), qx = rXY - c.majorR, qy = _subLocal.z;
      const dist = Math.hypot(qx, qy), sdf = dist - c.tubeR;
      if (sdf >= prLocal) return false;
      const rx = rXY > 1e-6 ? _subLocal.x / rXY : 1, ry = rXY > 1e-6 ? _subLocal.y / rXY : 0;
      const nR = dist > 1e-6 ? qx / dist : 1, nZ = dist > 1e-6 ? qy / dist : 0;
      _subNormal.set(rx * nR, ry * nR, nZ).normalize();
      _subClosest.copy(_subLocal).addScaledVector(_subNormal, -sdf);
      outHit.point.copy(_subClosest).applyMatrix4(g.matrixWorld);
      outHit.normal.copy(_subNormal).transformDirection(g.matrixWorld).normalize();
      outHit.pen = (prLocal - sdf) * sc;
      return true;
    }

    const col = getEntityCollider(ent);
    let bestPen = 0;
    for (let i = 0; i < col.parts.length; i++) {
      const part = col.parts[i];
      if (!part.mesh || !part.localBox) {
        cBox.setFromObject(g); if (cBox.isEmpty()) continue;
        cBox.clampPoint(probePtW, cBoxPt);
        const dSq = probePtW.distanceToSquared(cBoxPt);
        if (dSq < probeRadius * probeRadius) {
          const d = Math.sqrt(dSq), pen = probeRadius - d;
          if (pen > bestPen) { bestPen = pen; outHit.point.copy(cBoxPt); if (d > 1e-5) outHit.normal.subVectors(probePtW, cBoxPt).divideScalar(d); else outHit.normal.set(0, 1, 0); }
        }
        continue;
      }
      const m = part.mesh; m.updateMatrixWorld(true);
      _subInvM.copy(m.matrixWorld).invert();
      _subLocal.copy(probePtW).applyMatrix4(_subInvM);
      part.localBox.clampPoint(_subLocal, _subClosest);
      const worldPt = _subClosest.clone().applyMatrix4(m.matrixWorld);
      const worldD = probePtW.distanceTo(worldPt);
      if (worldD >= probeRadius) continue;
      if (worldD > 1e-5) _subNormal.subVectors(probePtW, worldPt).divideScalar(worldD);
      else { _subNormal.subVectors(probePtW, part.localBox.getCenter(new THREE.Vector3()).applyMatrix4(m.matrixWorld)); if (_subNormal.lengthSq() < 1e-8) _subNormal.set(0, 1, 0); else _subNormal.normalize(); }
      const pen = probeRadius - worldD;
      if (pen > bestPen) { bestPen = pen; outHit.point.copy(worldPt); outHit.normal.copy(_subNormal); }
    }
    if (bestPen > 0) { outHit.pen = bestPen; return true; }
    return false;
  }

  function getInteractiveEntities() {
    const out = [];
    for (const ent of APP.entities || []) if (ent?.group?.parent && ent.group.visible !== false) out.push(ent);
    return out;
  }

  function computeAngleCurl(xrHand, wristPos, wristQuat) {
    const palmFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQuat);
    const palmDown = new THREE.Vector3(0, -1, 0).applyQuaternion(wristQuat);
    const palmCenter = wristPos.clone().addScaledVector(palmFwd, 0.062).addScaledVector(palmDown, 0.015);
    let sum = 0, cnt = 0;
    const vPalm = new THREE.Vector3(), vFing = new THREE.Vector3(), pM = new THREE.Vector3(), pP = new THREE.Vector3(), pT = new THREE.Vector3();
    for (const fName of ['index', 'middle', 'ring']) {
      const jm = xrHand.joints?.[fName + '-finger-metacarpal'] || xrHand.joints?.['wrist'], jp = xrHand.joints?.[fName + '-finger-phalanx-proximal'], jt = xrHand.joints?.[fName + '-finger-tip'];
      if (!jm?.visible || !jp?.visible || !jt?.visible) continue;
      jm.getWorldPosition(pM); jp.getWorldPosition(pP); jt.getWorldPosition(pT);
      vPalm.subVectors(pP, pM).normalize(); vFing.subVectors(pT, pP).normalize();
      sum += THREE.MathUtils.clamp((0.86 - vPalm.dot(vFing)) / 1.12, 0, 1); cnt++;
    }
    let thumbIndexDist = 1.0;
    const jThumb = xrHand.joints?.['thumb-tip'], jIndex = xrHand.joints?.['index-finger-tip'];
    if (jThumb?.visible && jIndex?.visible) { jThumb.getWorldPosition(pM); jIndex.getWorldPosition(pT); thumbIndexDist = pM.distanceTo(pT); }
    return { curl: cnt ? sum / cnt : 0, thumbIndexDist, palmCenter, palmFwd, palmDown };
  }

  // ====================================================================
  // 5. RIGID-BODY TORQUE, GRAVITY, BOUNCE & PUSH/LIFT PHYSICS
  // ====================================================================
  const hitTmp = { point: new THREE.Vector3(), normal: new THREE.Vector3(), pen: 0, ent: null };
  const tmpCenter = new THREE.Vector3(), tmpTorque = new THREE.Vector3(), tmpRotQ = new THREE.Quaternion(), tmpAxis = new THREE.Vector3();

  function addEntitySpin(ent, contactPtW, deltaVel) {
    if (!ent?.group || ent.grabbable === false || ent.meta?.isStatic) return;
    const col = getEntityCollider(ent), R = THREE.MathUtils.clamp(col.broadR * 0.72, 0.04, 0.65);
    getEntityWorldCenter(ent, tmpCenter);
    const r = contactPtW.clone().sub(tmpCenter); if (r.lengthSq() < (R * 0.14) ** 2) return;
    tmpTorque.crossVectors(r, deltaVel).multiplyScalar(1.0 / (0.65 * R * R)); if (tmpTorque.lengthSq() < 1e-4) return;
    if (ent.physics?.angVel?.addScaledVector) {
      ent.physics.angVel.addScaledVector(tmpTorque, 0.65);
      if (ent.physics.angVel.length() > 14) ent.physics.angVel.setLength(14);
      armState.spinningEnts.add(ent);
    }
  }

  function stepEntityPhysics(dt) {
    const ents = APP.entities || [];
    for (let i = 0; i < ents.length; i++) {
      const ent = ents[i];
      if (!ent?.group?.parent || ent.isHeld || !ent.physics || ent.floatingUntilGrab) continue;
      const vel = ent.physics.vel, angVel = ent.physics.angVel;
      if (ent.physics.gravity && APP.gravityEnabled !== false) vel.y -= 9.81 * dt;
      if (vel.lengthSq() > 1e-7) { ent.group.position.addScaledVector(vel, dt); vel.multiplyScalar(Math.exp(-dt * 0.35)); }
      if (angVel.lengthSq() > 0.0004) {
        const sp = angVel.length(); tmpAxis.copy(angVel).divideScalar(sp);
        tmpRotQ.setFromAxisAngle(tmpAxis, sp * dt); ent.group.quaternion.premultiply(tmpRotQ).normalize();
      }
      ent.group.updateMatrixWorld(true);
      const minY = getEntityMinY(ent), fy = APP.getFloorYAt ? APP.getFloorYAt(ent.group.position.x, ent.group.position.z) : 0;
      if (minY < fy) {
        ent.group.position.y += fy - minY;
        vel.y = vel.y < -0.25 ? -vel.y * 0.44 : 0;
        vel.x *= Math.exp(-dt * 4.5); vel.z *= Math.exp(-dt * 4.5); angVel.multiplyScalar(Math.exp(-dt * 5.0));
        ent.group.updateMatrixWorld(true);
      } else angVel.multiplyScalar(Math.exp(-dt * 1.2));
    }
  }

  function resolveEntityWorldCollisions(ent, allEntities, depth = 0) {
    if (!ent?.group) return new THREE.Vector3();
    const totalPush = new THREE.Vector3(); ent.group.updateMatrixWorld(true);
    const fy = APP.getFloorYAt ? APP.getFloorYAt(ent.group.position.x, ent.group.position.z) : 0;
    const minY = getEntityMinY(ent);
    if (minY < fy - 0.0004) {
      const lift = fy - minY; ent.group.position.y += lift; totalPush.y += lift; ent.group.updateMatrixWorld(true);
      if (ent.physics?.vel && ent.physics.vel.y < 0) ent.physics.vel.y = 0;
    }
    if (depth > 1) return totalPush;
    const col = getEntityCollider(ent), entW = new THREE.Vector3(), otherW = new THREE.Vector3();
    getEntityWorldCenter(ent, entW);
    for (let oi = 0; oi < allEntities.length; oi++) {
      const other = allEntities[oi]; if (other === ent || !other?.group?.parent || (ent.heldBy && other.heldBy === ent.heldBy)) continue;
      const oCol = getEntityCollider(other);
      getEntityWorldCenter(other, otherW);
      const minD = (col.broadR + oCol.broadR) * 0.85, diff = entW.clone().sub(otherW), dSq = diff.lengthSq();
      if (dSq > minD * minD || dSq < 1e-8) continue;
      const d = Math.sqrt(dSq), pen = minD - d, normal = diff.divideScalar(d);
      const otherMovable = other.grabbable !== false && !other.meta?.isStatic && !other.isHeld;
      if (otherMovable && depth === 0) {
        wakeEntityPhysics(other);
        const compOther = THREE.MathUtils.clamp(col.mass / (col.mass + oCol.mass), 0.15, 0.85);
        other.group.position.addScaledVector(normal, -pen * compOther);
        ent.group.position.addScaledVector(normal, pen * (1 - compOther));
        totalPush.addScaledVector(normal, pen * (1 - compOther));
        ent.group.updateMatrixWorld(true); other.group.updateMatrixWorld(true);
      } else {
        ent.group.position.addScaledVector(normal, pen); totalPush.addScaledVector(normal, pen); ent.group.updateMatrixWorld(true);
      }
    }
    return totalPush;
  }

  function applyContactPhysics(ent, hit, vHand, handDelta, compliance, allEntities, dt, gentleGrab = false) {
    if (ent.isHeld || ent.meta?.isStatic) return hit.pen;
    if (gentleGrab) {
      if (ent.physics?.vel) ent.physics.vel.multiplyScalar(Math.exp(-dt * 24.0));
      if (ent.physics?.angVel) ent.physics.angVel.multiplyScalar(Math.exp(-dt * 24.0));
      return hit.pen;
    }
    wakeEntityPhysics(ent);
    const intoObj = hit.normal.clone().negate();
    ent.group.position.addScaledVector(intoObj, hit.pen * compliance);
    const envPushBack = resolveEntityWorldCollisions(ent, allEntities, 0);
    const backToHand = hit.pen * (1.0 - compliance) + Math.max(0, envPushBack.dot(hit.normal));

    if (ent.grabbable !== false && ent.physics?.vel) {
      const targetVel = ent.physics.vel;
      const vHandInto = vHand.dot(intoObj), vObjInto = targetVel.dot(intoObj);
      let normalImp = 0;
      if (vHandInto > vObjInto) {
        const restitution = vHandInto > 0.9 ? 0.22 * compliance : 0.0;
        const dv = Math.min(8.5, (vHandInto * (1.0 + restitution) - vObjInto) * Math.min(1.0, compliance * 1.12));
        if (dv > 0.004) { targetVel.addScaledVector(intoObj, dv); addEntitySpin(ent, hit.point, intoObj.clone().multiplyScalar(dv)); normalImp = dv; }
      }
      const tanHand = vHand.clone().addScaledVector(intoObj, -vHand.dot(intoObj)), tanObj = targetVel.clone().addScaledVector(intoObj, -vObjInto);
      const relTan = tanHand.sub(tanObj), relLen = relTan.length();
      if (relLen > 0.02) {
        const tanImp = Math.min(relLen * compliance * 0.55, Math.max(normalImp * (intoObj.y > 0.35 ? 0.72 : 0.42), 0.25 * compliance * Math.min(1.0, dt * 18)));
        const tanVec = relTan.multiplyScalar(tanImp / relLen);
        targetVel.add(tanVec); addEntitySpin(ent, hit.point, tanVec);
      }
      if (intoObj.y > 0.35 && vHand.y >= targetVel.y - 0.25) {
        const antiGrav = 9.81 * Math.min(0.025, Math.max(0.001, dt)) * 0.72;
        if (targetVel.y < vHand.y + antiGrav) targetVel.y = vHand.y + antiGrav;
        const tangentDelta = handDelta.clone().addScaledVector(intoObj, -handDelta.dot(intoObj));
        if (tangentDelta.lengthSq() > 1e-9) { ent.group.position.addScaledVector(tangentDelta, THREE.MathUtils.clamp((intoObj.y - 0.30) * 1.4, 0, 1) * compliance * 0.94); resolveEntityWorldCollisions(ent, allEntities, 0); }
      }
    }
    return backToHand;
  }

  function applyThrowVelocityFromHistory(ent, history) {
    if (!ent?.physics || ent.meta?.isStatic || !history || history.length < 2) return;
    const now = performance.now(), recent = history.filter((h) => now - h.t < 115), pts = recent.length >= 2 ? recent : history.slice(-2);
    let bestVel = new THREE.Vector3(), bestLenSq = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const dtSeg = Math.max(0.014, (pts[pts.length - 1].t - pts[i].t) * 0.001), v = pts[pts.length - 1].p.clone().sub(pts[i].p).divideScalar(dtSeg);
      if (v.lengthSq() > bestLenSq) { bestLenSq = v.lengthSq(); bestVel = v; }
    }
    if (bestVel.length() > 14.0) bestVel.setLength(14.0);
    if (bestVel.lengthSq() > 0.03) ent.physics.vel.copy(bestVel);
    const first = pts[0], last = pts[pts.length - 1], spanT = Math.max(0.016, (last.t - first.t) * 0.001);
    if (last.q && first.q) {
      const dq = last.q.clone().multiply(first.q.clone().invert()); if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
      const angle = 2 * Math.acos(THREE.MathUtils.clamp(dq.w, -1, 1));
      if (angle > 0.015) {
        const s = Math.sqrt(Math.max(1e-8, 1 - dq.w * dq.w));
        ent.physics.angVel.set(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(Math.min(10, angle / spanT));
      }
    }
  }

  function releaseCurlGrab(side, withThrow = true) {
    const g = armState.curlGrab[side], ent = g.ent;
    armState.heldFingerAngles[side] = {};
    if (!ent) return;
    g.ent = null; g.releaseFrames = 0; g.grabBlend = 0; g.lastReleasedEnt = ent; g.lastReleasedTime = performance.now(); g.grabOffset.set(0, 0, 0);
    ent.isHeld = false; ent.grabbedByHand = false; ent.heldBy = null;
    wakeEntityPhysics(ent);
    if (withThrow) applyThrowVelocityFromHistory(ent, g.history);
    g.history.length = 0;
  }

  function releaseSqueezedEntity(ent, withThrow = false) {
    const rec = armState.squeezedEnts.get(ent); if (!rec) return;
    armState.squeezedEnts.delete(ent);
    if (ent.heldBy === 'vr_arm_squeeze') { ent.isHeld = rec.prevHeld; ent.heldBy = rec.prevHeldBy; }
    if (!ent.isHeld) { wakeEntityPhysics(ent); if (withThrow) applyThrowVelocityFromHistory(ent, rec.history); }
  }

  // ====================================================================
  // 6. SELECTED ITEM DRAG MODE & CONTROLLER PHYSICS
  // ====================================================================
  function stepSelectedSceneDrag(leftSlot, rightSlot, leftTracked, rightTracked) {
    const importer = APP.importer, sel = importer?.moveSelectedMode ? importer.getSelectedItem() : null;
    if (!sel?.object) { sceneDrag.active = false; return false; }

    if (sceneDrag.active) {
      const slot = sceneDrag.side === 'left' ? leftSlot : rightSlot;
      let stillDown = false; const anchor = new THREE.Vector3();
      if (!slot?.active) stillDown = false;
      else if (sceneDrag.isHand && slot.xrHand) {
        const jT = slot.xrHand.joints?.['thumb-tip'], jI = slot.xrHand.joints?.['index-finger-tip'];
        if (jT?.visible && jI?.visible) {
          const pA = new THREE.Vector3(), pB = new THREE.Vector3(); jT.getWorldPosition(pA); jI.getWorldPosition(pB);
          anchor.copy(pA).add(pB).multiplyScalar(0.5); stillDown = pA.distanceTo(pB) < 0.048 || !!slot.pinching;
        }
      } else { anchor.copy(slot.pos); stillDown = !!(slot.gripping || slot.pinching); }
      if (!stillDown || sceneDrag.itemId !== sel.id) { sceneDrag.active = false; return false; }
      sel.object.position.copy(sceneDrag.startObjPos).add(anchor.sub(sceneDrag.startAnchor));
      sel.object.updateMatrixWorld(true);
      if (sel.type === 'spz') importer.syncSpzTransformFromObject();
      if (sel.entity) { sel.entity.floatingUntilGrab = true; sel.entity.physics.vel.set(0, 0, 0); }
      return true;
    }

    for (const [side, slot, isHand] of [['right', rightSlot, rightTracked], ['left', leftSlot, leftTracked]]) {
      if (!slot?.active) continue;
      if (!isHand && APP.toolbar?.isControllerHovering?.(side)) continue;
      if (isHand && APP.toolbar?.isVisible?.()) continue;
      let trigger = false; const anchor = new THREE.Vector3();
      if (isHand && slot.xrHand) {
        const jT = slot.xrHand.joints?.['thumb-tip'], jI = slot.xrHand.joints?.['index-finger-tip'];
        if (jT?.visible && jI?.visible) {
          const pA = new THREE.Vector3(), pB = new THREE.Vector3(); jT.getWorldPosition(pA); jI.getWorldPosition(pB);
          if (pA.distanceTo(pB) < 0.032) { trigger = true; anchor.copy(pA).add(pB).multiplyScalar(0.5); }
        }
      } else if (slot.isController && (slot.gripping || slot.pinching)) { trigger = true; anchor.copy(slot.pos); }
      if (trigger) {
        sceneDrag.active = true; sceneDrag.side = side; sceneDrag.isHand = isHand;
        sceneDrag.itemId = sel.id; sceneDrag.startAnchor.copy(anchor); sceneDrag.startObjPos.copy(sel.object.position);
        return true;
      }
    }
    return false;
  }

  const _ctrlPrevPos = { left: new THREE.Vector3(), right: new THREE.Vector3() };
  const _ctrlHasPrev = { left: false, right: false };
  const _ctrlDelta = new THREE.Vector3(), _ctrlProbe = new THREE.Vector3();

  function stepControllerPhysics(leftSlot, rightSlot, dt) {
    const allInteractive = getInteractiveEntities(), now = performance.now();
    for (const [side, slot] of [['left', leftSlot], ['right', rightSlot]]) {
      const isCtrl = !!(slot?.active && slot.isController && !slot.isHand), cg = ctrlGrab[side];
      if (!isCtrl) {
        if (cg.ent) { cg.ent.isHeld = false; cg.ent.heldBy = null; wakeEntityPhysics(cg.ent); cg.ent = null; cg.history.length = 0; }
        _ctrlHasPrev[side] = false; continue;
      }
      if (!_ctrlHasPrev[side]) { _ctrlPrevPos[side].copy(slot.pos); _ctrlHasPrev[side] = true; continue; }
      _ctrlDelta.subVectors(slot.pos, _ctrlPrevPos[side]); _ctrlPrevPos[side].copy(slot.pos);
      const holding = !!(slot.gripping || slot.pinching);

      if (cg.ent) {
        if (!holding || !cg.ent.group?.parent) {
          cg.ent.isHeld = false; cg.ent.heldBy = null; wakeEntityPhysics(cg.ent);
          applyThrowVelocityFromHistory(cg.ent, cg.history); cg.ent = null; cg.history.length = 0; continue;
        }
        cg.ent.group.position.copy(cg.relPos).applyQuaternion(slot.quat).add(slot.pos);
        cg.ent.group.quaternion.copy(slot.quat).multiply(cg.relQuat).normalize();
        cg.ent.group.updateMatrixWorld(true);
        cg.history.push({ p: cg.ent.group.position.clone(), q: cg.ent.group.quaternion.clone(), t: now });
        if (cg.history.length > 8) cg.history.shift();
        continue;
      }

      if (APP.toolbar?.isControllerHovering?.(side) || APP.importer?.moveSelectedMode) continue;

      if (holding) {
        let pick = null, bestD = 0.24;
        for (let i = 0; i < allInteractive.length; i++) {
          const e = allInteractive[i]; if (e.isHeld) continue;
          getEntityWorldCenter(e, cWPos); const d = slot.pos.distanceTo(cWPos);
          if (d < Math.max(bestD, getEntityCollider(e).broadR + 0.08)) { bestD = d; pick = e; }
        }
        if (pick) {
          cg.ent = pick; pick.isHeld = true; pick.heldBy = 'ctrl_' + side; pick.floatingUntilGrab = false;
          pick.physics.vel.set(0, 0, 0); pick.physics.angVel.set(0, 0, 0);
          const invQ = slot.quat.clone().invert();
          cg.relPos.copy(pick.group.position).sub(slot.pos).applyQuaternion(invQ);
          cg.relQuat.copy(invQ).multiply(pick.group.quaternion);
          cg.history = [{ p: pick.group.position.clone(), q: pick.group.quaternion.clone(), t: now }];
          try { slot.gamepad?.hapticActuators?.[0]?.pulse(0.32, 20); } catch (_) {}
          continue;
        }
      }

      const vCtrl = slot.vel || zeroVecTmp, fwd = slot.rayDir || new THREE.Vector3(0, 0, -1).applyQuaternion(slot.quat);
      const probes = [{ pt: slot.pos, r: 0.048 }, { pt: _ctrlProbe.copy(slot.pos).addScaledVector(fwd, 0.065), r: 0.036 }];
      let touchedAny = false;
      for (let ei = 0; ei < allInteractive.length; ei++) {
        const ent = allInteractive[ei]; if (ent.isHeld) continue;
        const col = getEntityCollider(ent); getEntityWorldCenter(ent, cWPos);
        if (slot.pos.distanceToSquared(cWPos) > (col.broadR + 0.16) ** 2) continue;
        for (let pi = 0; pi < probes.length; pi++) {
          if (testMeshContactFast(probes[pi].pt, probes[pi].r, ent, hitTmp)) {
            touchedAny = true;
            const compliance = THREE.MathUtils.clamp(2.2 / (2.2 + col.mass), 0.15, 0.95);
            applyContactPhysics(ent, hitTmp, vCtrl, _ctrlDelta, compliance, allInteractive, dt, false);
          }
        }
      }
      if (touchedAny && now - controllerHapticCooldown[side] > 90) {
        controllerHapticCooldown[side] = now;
        try { slot.gamepad?.hapticActuators?.[0]?.pulse(0.28, 18); } catch (_) {}
      }
    }
  }

  // ====================================================================
  // 7. SWEPT HAND COLLISION & SURFACE-WRAPPING GRABS (from hands.txt)
  // ====================================================================
  function buildHandProbeSet(qW, guards) {
    const palmFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(qW), palmDown = new THREE.Vector3(0, -1, 0).applyQuaternion(qW), palmSide = new THREE.Vector3(1, 0, 0).applyQuaternion(qW);
    const probes = [
      { off: palmFwd.clone().multiplyScalar(-0.195), r: 0.026, isForearm: true },
      { off: palmFwd.clone().multiplyScalar(-0.130), r: 0.023, isForearm: true },
      { off: palmFwd.clone().multiplyScalar(-0.068), r: 0.021, isForearm: true },
      { off: new THREE.Vector3(0, 0, 0), r: 0.022, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.048).addScaledVector(palmDown, 0.008), r: 0.021, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.045).addScaledVector(palmSide, 0.028).addScaledVector(palmDown, 0.006), r: 0.016, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.045).addScaledVector(palmSide, -0.028).addScaledVector(palmDown, 0.006), r: 0.016, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.076).addScaledVector(palmSide, 0.026).addScaledVector(palmDown, 0.006), r: 0.014, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.078), r: 0.015, isForearm: false },
      { off: palmFwd.clone().multiplyScalar(0.076).addScaledVector(palmSide, -0.026).addScaledVector(palmDown, 0.006), r: 0.014, isForearm: false }
    ];
    if (guards && guards.length) for (let i = 0; i < guards.length; i++) probes.push({ off: guards[i].localOffset.clone().applyQuaternion(qW), r: guards[i].r, isForearm: false });
    return probes;
  }

  function resolveSweptHandObstacles(side, prevVW, vW, prevQW, qW, candidates, guards, vHand, handDelta, allInteractive, subDt, gentleGrab) {
    const probesCurr = buildHandProbeSet(qW, guards), probeW = new THREE.Vector3(), contacts = new Map();
    for (let iter = 0; iter < 3; iter++) {
      for (let pi = 0; pi < probesCurr.length; pi++) {
        const hp = probesCurr[pi]; probeW.copy(vW).add(hp.off);
        const fy = APP.getFloorYAt ? APP.getFloorYAt(probeW.x, probeW.z) : 0;
        if (probeW.y < fy + hp.r) vW.y += (fy + hp.r) - probeW.y;
      }
      for (let ei = 0; ei < candidates.length; ei++) {
        const ent = candidates[ei], col = getEntityCollider(ent); getEntityWorldCenter(ent, cWPos);
        if (vW.distanceToSquared(cWPos) > (col.broadR + 0.30) ** 2) continue;
        const isMovable = ent.grabbable !== false && !ent.meta?.isStatic && !ent.isHeld;
        const compliance = isMovable ? THREE.MathUtils.clamp(1.6 / (1.6 + col.mass), 0.08, 0.92) : 0.0;
        for (let pi = 0; pi < probesCurr.length; pi++) {
          const hp = probesCurr[pi]; probeW.copy(vW).add(hp.off);
          if (testMeshContactFast(probeW, hp.r, ent, hitTmp)) {
            if (!hp.isForearm) {
              const prev = contacts.get(ent);
              if (!prev || hitTmp.pen > prev.pen) contacts.set(ent, { point: hitTmp.point.clone(), normal: hitTmp.normal.clone(), pen: hitTmp.pen });
            }
            if (isMovable) {
              const stepDelta = iter === 0 ? handDelta : zeroVecTmp;
              const backToHand = applyContactPhysics(ent, hitTmp, vHand, stepDelta, compliance, allInteractive, subDt, gentleGrab);
              const surfacePush = gentleGrab ? hitTmp.pen : Math.max(backToHand * 0.96, hitTmp.pen * 0.72);
              vW.addScaledVector(hitTmp.normal, Math.min(0.045, surfacePush + 0.0005));
            } else vW.addScaledVector(hitTmp.normal, Math.min(0.045, hitTmp.pen + 0.0005));
          }
        }
      }
    }
    void prevVW; void prevQW;
    return contacts;
  }

  function findClosestHandToEntityHit(vW, qW, guards, ent, extraRadius) {
    const probes = buildHandProbeSet(qW, guards), probeW = new THREE.Vector3();
    let bestPen = 0, bestHit = null;
    for (let pi = 3; pi < probes.length; pi++) {
      probeW.copy(vW).add(probes[pi].off);
      if (testMeshContactFast(probeW, probes[pi].r + extraRadius, ent, hitTmp) && hitTmp.pen > bestPen) {
        bestPen = hitTmp.pen; bestHit = { point: hitTmp.point.clone(), normal: hitTmp.normal.clone(), pen: hitTmp.pen };
      }
    }
    return bestHit;
  }

  function extractTwistAroundAxis(dq, axis) {
    const proj = dq.x * axis.x + dq.y * axis.y + dq.z * axis.z, len = Math.hypot(proj, dq.w);
    if (len < 1e-8) return 0;
    let ang = 2 * Math.atan2(proj / len, dq.w / len);
    while (ang > Math.PI) ang -= Math.PI * 2; while (ang < -Math.PI) ang += Math.PI * 2;
    return ang;
  }

  function clampWristTether(vW, realW, maxDist) {
    const diff = vW.clone().sub(realW), dSq = diff.lengthSq();
    if (dSq > maxDist * maxDist) { diff.multiplyScalar(maxDist / Math.sqrt(dSq)); vW.copy(realW).add(diff); }
  }

  function snapshotHeldFingerWrap(side) {
    const src = armState.fingerAngles[side] || {}, dst = armState.heldFingerAngles[side] = {};
    for (const fKey of Object.keys(src)) if (Array.isArray(src[fKey])) dst[fKey] = src[fKey].slice();
  }

  function stepPhysicsHands(leftActive, rightActive, leftSlot, rightSlot, dt) {
    if (!armState.enabled) {
      releaseCurlGrab('left', false); releaseCurlGrab('right', false);
      for (const ent of Array.from(armState.squeezedEnts.keys())) releaseSqueezedEntity(ent, false);
    }

    const realPose = {};
    for (const [side, active, slot] of [['left', leftActive, leftSlot], ['right', rightActive, rightSlot]]) {
      if (!active) {
        if (armState.curlGrab[side].ent && armState.trackWatch[side].lostFrames > 2) releaseCurlGrab(side, false);
        armState.prevInit[side] = false; armState.virtualInit[side] = false;
        armState.fingerGuards[side].length = 0; armState.guardTTL[side] = 0;
        if (armState.trackWatch[side].lostFrames > 2) { armState.fingerAngles[side] = {}; armState.smoothFingers[side] = {}; armState.heldFingerAngles[side] = {}; }
        armState.localPads[side] = null; armState.handDelta[side].set(0, 0, 0);
        if (armState.rigs[side]) armState.rigs[side].hasPrevForeRoll = false;
        continue;
      }

      const xrHand = slot.xrHand, wPos = new THREE.Vector3(), wQuat = new THREE.Quaternion();
      updateFilteredWristPose(side, xrHand, dt, wPos, wQuat);
      if (!armState.prevInit[side]) { armState.prevRealWrist[side].copy(wPos); armState.handVel[side].set(0, 0, 0); armState.handDelta[side].set(0, 0, 0); armState.prevInit[side] = true; }
      else { armState.handDelta[side].subVectors(wPos, armState.prevRealWrist[side]); armState.handVel[side].copy(armState.handDelta[side]).divideScalar(Math.max(0.005, dt)); if (armState.handVel[side].lengthSq() > 144) armState.handVel[side].setLength(12); armState.prevRealWrist[side].copy(wPos); }
      if (!armState.virtualInit[side]) { armState.virtualWrist[side].copy(wPos); armState.prevVirtualWrist[side].copy(wPos); armState.prevWQuat[side].copy(wQuat); armState.virtualInit[side] = true; }
      else armState.prevVirtualWrist[side].copy(armState.virtualWrist[side]);

      const rawCurlData = computeAngleCurl(xrHand, armState.virtualWrist[side], wQuat), sc = armState.smoothCurl[side];
      if (!sc.init) { sc.curl = rawCurlData.curl; sc.thumbIndexDist = rawCurlData.thumbIndexDist; sc.init = true; }
      else { const aC = 1.0 - Math.exp(-Math.max(0.004, dt) * 26.0); sc.curl += (rawCurlData.curl - sc.curl) * aC; sc.thumbIndexDist += (rawCurlData.thumbIndexDist - sc.thumbIndexDist) * aC; }

      realPose[side] = { xrHand, wPos, wQuat, vWrist: armState.virtualWrist[side], palmCenter: rawCurlData.palmCenter, palmFwd: rawCurlData.palmFwd, palmDown: rawCurlData.palmDown, curl: sc.curl, thumbIndexDist: sc.thumbIndexDist };
    }

    checkLeftPalmSummon(leftSlot, realPose.left);

    const allInteractive = getInteractiveEntities(), entsList = APP.entities || [];

    // 1. Active Single-Hand Grab (with clean release hysteresis!)
    for (const side of ['left', 'right']) {
      const g = armState.curlGrab[side], rp = realPose[side];
      if (!g.ent) continue;
      if (!rp || !g.ent.group?.parent || !entsList.includes(g.ent)) { g.ent = null; g.history.length = 0; g.releaseFrames = 0; armState.heldFingerAngles[side] = {}; continue; }
      const slot = side === 'left' ? leftSlot : rightSlot;
      const shouldRelease = g.mode === 'pinch'
        ? (rp.thumbIndexDist > 0.048 || (!slot.pinching && rp.thumbIndexDist > 0.043))
        : (rp.curl < 0.24);
      if (shouldRelease) { g.releaseFrames++; if (g.releaseFrames >= 2) { releaseCurlGrab(side, true); continue; } }
      else g.releaseFrames = 0;

      g.grabBlend = Math.min(1.0, (g.grabBlend || 0) + dt * 16.0);
      const decay = g.grabOffset.length() > 0.025 ? Math.exp(-Math.max(0.004, dt) * 4.5) : 1.0;
      const prevOff = g.grabOffset.clone();
      g.grabOffset.multiplyScalar(decay);
      rp.vWrist.copy(rp.wPos).add(g.grabOffset);

      if (g.ent.physics) { g.ent.physics.gravity = false; g.ent.physics.vel.set(0, 0, 0); g.ent.physics.angVel.set(0, 0, 0); }
      const targetPos = g.relPos.clone().applyQuaternion(rp.wQuat).add(rp.vWrist);
      const targetQuat = rp.wQuat.clone().multiply(g.relQuat).normalize();
      const followAlpha = g.grabBlend < 1.0 ? (1.0 - Math.exp(-dt * 28.0)) : (1.0 - Math.exp(-dt * 58.0));
      g.ent.group.position.lerp(targetPos, followAlpha);
      g.ent.group.quaternion.slerp(targetQuat, followAlpha).normalize();
      g.ent.group.updateMatrixWorld(true);

      const envPush = resolveEntityWorldCollisions(g.ent, allInteractive, 0);
      if (envPush.lengthSq() > 1e-7) {
        const pushDir = envPush.clone().normalize(), prevAlong = prevOff.dot(pushDir);
        rp.vWrist.add(envPush); clampWristTether(rp.vWrist, rp.wPos, 0.16);
        g.grabOffset.copy(rp.vWrist).sub(rp.wPos);
        if (prevAlong > 0 && envPush.dot(pushDir) > 0 && g.grabOffset.dot(pushDir) < prevAlong) g.grabOffset.addScaledVector(pushDir, (prevAlong - g.grabOffset.dot(pushDir)) * 0.85);
        g.ent.group.position.copy(g.relPos).applyQuaternion(rp.wQuat).add(rp.vWrist); g.ent.group.updateMatrixWorld(true);
      }
      rp.palmCenter.copy(rp.vWrist).addScaledVector(rp.palmFwd, 0.062).addScaledVector(rp.palmDown, 0.015);
      g.history.push({ p: g.ent.group.position.clone(), q: g.ent.group.quaternion.clone(), t: performance.now() });
      if (g.history.length > 8) g.history.shift();
    }

    // 2. Two-Hand Squeeze / Cradle Hold
    const activeSqueezedNow = new Set();
    for (const [ent, rec] of Array.from(armState.squeezedEnts.entries())) {
      if (!ent?.group?.parent || !entsList.includes(ent) || !realPose.left || !realPose.right) { releaseSqueezedEntity(ent, false); continue; }
      if (ent.heldBy !== 'vr_arm_squeeze') { armState.squeezedEnts.delete(ent); continue; }
      const rpL = realPose.left, rpR = realPose.right, curSep = rpL.wPos.distanceTo(rpR.wPos);
      const nearL = findClosestHandToEntityHit(rpL.wPos, rpL.wQuat, armState.fingerGuards.left, ent, 0.028);
      const nearR = findClosestHandToEntityHit(rpR.wPos, rpR.wQuat, armState.fingerGuards.right, ent, 0.028);
      if (curSep > rec.restSep + 0.046 || !nearL || !nearR) { rec.releaseFrames++; if (rec.releaseFrames >= 3) { releaseSqueezedEntity(ent, true); continue; } }
      else rec.releaseFrames = 0;

      ent.isHeld = true; ent.heldBy = 'vr_arm_squeeze';
      if (ent.physics) { ent.physics.gravity = false; ent.physics.vel.set(0, 0, 0); ent.physics.angVel.set(0, 0, 0); }
      const rawAxis = rpR.wPos.clone().sub(rpL.wPos);
      if (rawAxis.lengthSq() > 1e-4) {
        rawAxis.normalize();
        const curAxis = adaptiveFilterDir(rec.prevAxis.clone(), rawAxis, dt, 18, 65);
        const dqAxis = new THREE.Quaternion().setFromUnitVectors(rec.prevAxis, curAxis);
        const dQL = rpL.wQuat.clone().multiply(rec.prevWristQL.clone().invert()), dQR = rpR.wQuat.clone().multiply(rec.prevWristQR.clone().invert());
        const dqRoll = new THREE.Quaternion().setFromAxisAngle(curAxis, 0.5 * (extractTwistAroundAxis(dQL, curAxis) + extractTwistAroundAxis(dQR, curAxis)));
        ent.group.quaternion.premultiply(dqAxis).premultiply(dqRoll).normalize();
        rec.prevAxis.copy(curAxis);
      }
      rec.prevWristQL.copy(rpL.wQuat); rec.prevWristQR.copy(rpR.wQuat);
      const midReal = rpL.wPos.clone().add(rpR.wPos).multiplyScalar(0.5);
      ent.group.position.copy(midReal).sub(rec.relL.clone().add(rec.relR).multiplyScalar(0.5).applyQuaternion(ent.group.quaternion));
      ent.group.updateMatrixWorld(true);
      const envPush = resolveEntityWorldCollisions(ent, allInteractive, 0);
      const lockedL = rec.relL.clone().applyQuaternion(ent.group.quaternion).add(ent.group.position);
      const lockedR = rec.relR.clone().applyQuaternion(ent.group.quaternion).add(ent.group.position);
      if (curSep <= rec.restSep + 0.005) { rpL.vWrist.copy(lockedL); rpR.vWrist.copy(lockedR); }
      else { const slack = THREE.MathUtils.clamp((curSep - rec.restSep - 0.005) / 0.041, 0, 1); rpL.vWrist.lerpVectors(lockedL, rpL.wPos.clone().add(envPush), slack); rpR.vWrist.lerpVectors(lockedR, rpR.wPos.clone().add(envPush), slack); }
      clampWristTether(rpL.vWrist, rpL.wPos, 0.18); clampWristTether(rpR.vWrist, rpR.wPos, 0.18);
      rpL.palmCenter.copy(rpL.vWrist).addScaledVector(rpL.palmFwd, 0.062).addScaledVector(rpL.palmDown, 0.015);
      rpR.palmCenter.copy(rpR.vWrist).addScaledVector(rpR.palmFwd, 0.062).addScaledVector(rpR.palmDown, 0.015);
      rec.history.push({ p: ent.group.position.clone(), q: ent.group.quaternion.clone(), t: performance.now() });
      if (rec.history.length > 8) rec.history.shift();
      activeSqueezedNow.add(ent);
    }

    // 3. Swept virtualWrist collision (from hands.txt — stops hand cleanly on surface!)
    const entContacts = new Map(), stepPrevPos = new THREE.Vector3(), stepPrevQ = new THREE.Quaternion(), stepCurrQ = new THREE.Quaternion();
    const inSqueeze = activeSqueezedNow.size > 0;

    for (const side of ['left', 'right']) {
      const rp = realPose[side]; if (!rp || armState.curlGrab[side].ent) continue;
      const slot = side === 'left' ? leftSlot : rightSlot;
      const gentleGrab = (rp.curl > 0.16) || !!slot?.pinching || rp.thumbIndexDist < 0.048;
      const candidates = allInteractive.filter((e) => !e.isHeld || (e.heldBy && e.heldBy !== 'vr_arm_squeeze' && e.heldBy !== 'vr_arm_' + side));
      if (inSqueeze) {
        const otherCandidates = candidates.filter((e) => !activeSqueezedNow.has(e));
        if (otherCandidates.length) {
          resolveSweptHandObstacles(side, armState.prevVirtualWrist[side], rp.vWrist, armState.prevWQuat[side], rp.wQuat, otherCandidates, armState.fingerGuards[side], armState.handVel[side], armState.handDelta[side], allInteractive, dt, gentleGrab);
          clampWristTether(rp.vWrist, rp.wPos, 0.18);
        }
        continue;
      }

      const deltaToReal = rp.wPos.clone().sub(rp.vWrist), distMove = deltaToReal.length(), angMove = armState.prevWQuat[side].angleTo(rp.wQuat);
      const steps = Math.max(1, Math.min(8, Math.ceil(Math.max(distMove, angMove * 0.14) / 0.012)));
      const subHandDelta = armState.handDelta[side].clone().divideScalar(steps), subDt = dt / steps;

      stepCurrQ.copy(armState.prevWQuat[side]);
      for (let s = 0; s < steps; s++) {
        stepPrevPos.copy(rp.vWrist); stepPrevQ.copy(stepCurrQ);
        rp.vWrist.addScaledVector(deltaToReal, 1 / steps);
        stepCurrQ.slerpQuaternions(armState.prevWQuat[side], rp.wQuat, (s + 1) / steps);
        const stepContacts = resolveSweptHandObstacles(side, stepPrevPos, rp.vWrist, stepPrevQ, stepCurrQ, candidates, armState.fingerGuards[side], armState.handVel[side], subHandDelta, allInteractive, subDt, gentleGrab);
        for (const [ent, hit] of stepContacts.entries()) {
          if (!entContacts.has(ent)) entContacts.set(ent, {});
          const prev = entContacts.get(ent)[side];
          if (!prev || hit.pen > prev.pen) entContacts.get(ent)[side] = hit;
        }
      }
      clampWristTether(rp.vWrist, rp.wPos, 0.16);
      rp.palmCenter.copy(rp.vWrist).addScaledVector(rp.palmFwd, 0.062).addScaledVector(rp.palmDown, 0.015);
    }

    // 4. Two-Hand Squeeze initiation
    if (!APP.importer?.moveSelectedMode && realPose.left && realPose.right && !armState.curlGrab.left.ent && !armState.curlGrab.right.ent) {
      const rpL = realPose.left, rpR = realPose.right, realSep = rpL.wPos.distanceTo(rpR.wPos);
      if (realSep > 0.025) {
        for (let ei = 0; ei < allInteractive.length; ei++) {
          const ent = allInteractive[ei]; if (armState.squeezedEnts.has(ent) || ent.isHeld || ent.grabbable === false) continue;
          const col = getEntityCollider(ent); getEntityWorldCenter(ent, cWPos);
          if (rpL.vWrist.distanceToSquared(cWPos) > (col.broadR + 0.25) ** 2 || rpR.vWrist.distanceToSquared(cWPos) > (col.broadR + 0.25) ** 2) continue;
          const pair = entContacts.get(ent);
          const cL = pair?.left || findClosestHandToEntityHit(rpL.vWrist, rpL.wQuat, armState.fingerGuards.left, ent, 0.008);
          const cR = pair?.right || findClosestHandToEntityHit(rpR.vWrist, rpR.wQuat, armState.fingerGuards.right, ent, 0.008);
          if (!cL || !cR) continue;
          if (!((-cL.normal.dot(cR.normal) > 0.15) || ((-cL.normal.y > 0.28) && (-cR.normal.y > 0.28)))) continue;
          const invEntQ = ent.group.quaternion.clone().invert(), ax = rpR.wPos.clone().sub(rpL.wPos);
          if (ax.lengthSq() < 1e-4) continue; ax.normalize();
          armState.squeezedEnts.set(ent, {
            prevHeld: !!ent.isHeld, prevHeldBy: ent.heldBy, restSep: realSep, grabTime: performance.now(),
            relL: rpL.vWrist.clone().sub(ent.group.position).applyQuaternion(invEntQ),
            relR: rpR.vWrist.clone().sub(ent.group.position).applyQuaternion(invEntQ),
            prevAxis: ax, prevWristQL: rpL.wQuat.clone(), prevWristQR: rpR.wQuat.clone(),
            releaseFrames: 0, history: [{ p: ent.group.position.clone(), q: ent.group.quaternion.clone(), t: performance.now() }]
          });
          ent.isHeld = true; ent.heldBy = 'vr_arm_squeeze'; ent.floatingUntilGrab = false;
          if (ent.physics) { ent.physics.gravity = false; ent.physics.vel.set(0, 0, 0); ent.physics.angVel.set(0, 0, 0); }
          break;
        }
      }
    }

    // 5. Procedural Surface-Wrapping / Pinch Grab
    const now = performance.now();
    if (!APP.importer?.moveSelectedMode) {
      for (const side of ['left', 'right']) {
        const rp = realPose[side]; if (!rp || armState.curlGrab[side].ent) continue;
        const g = armState.curlGrab[side], slot = side === 'left' ? leftSlot : rightSlot, otherSide = side === 'left' ? 'right' : 'left';
        const isPinchPose = !!slot.pinching || rp.thumbIndexDist < 0.036;
        if (rp.curl < 0.24 && !isPinchPose) continue;

        const lPads = armState.localPads[side], vShift = rp.vWrist.clone().sub(rp.wPos);
        const getPadList = (fName, xrTipName) => {
          if (lPads && lPads[fName]?.length) return lPads[fName].map((lp) => lp.clone().applyQuaternion(rp.wQuat).add(rp.vWrist));
          const j = rp.xrHand.joints?.[xrTipName]; if (!j?.visible) return [];
          const v = new THREE.Vector3(); j.getWorldPosition(v); return [v.add(vShift)];
        };
        const thumbPts = getPadList('thumb', 'thumb-tip'), indexPts = getPadList('index', 'index-finger-tip');
        const fingerGroups = [indexPts, getPadList('middle', 'middle-finger-tip'), getPadList('ring', 'ring-finger-tip'), getPadList('pinky', 'pinky-finger-tip')];
        const testGroup = (pts, rad, ent) => { for (let i = pts.length - 1; i >= 0; i--) if (testMeshContactFast(pts[i], rad, ent, hitTmp)) return hitTmp.normal.clone(); return null; };

        let bestGrab = null, bestScore = 0, bestMode = 'power';
        for (let ei = 0; ei < allInteractive.length; ei++) {
          const ent = allInteractive[ei];
          if (ent.grabbable === false || (g.lastReleasedEnt === ent && now - g.lastReleasedTime < 600)) continue;
          const heldByOtherArm = ent.isHeld && ent.heldBy === ('vr_arm_' + otherSide);
          if (ent.isHeld && ent.heldBy !== 'vr_arm_squeeze' && !heldByOtherArm) continue;
          if (heldByOtherArm && (now - armState.curlGrab[otherSide].grabTime < 350 || (rp.curl < 0.30 && !isPinchPose))) continue;
          if (ent.heldBy === 'vr_arm_squeeze') { const sRec = armState.squeezedEnts.get(ent); if (sRec && now - sRec.grabTime < 350) continue; }

          const col = getEntityCollider(ent); getEntityWorldCenter(ent, cWPos);
          if (rp.palmCenter.distanceToSquared(cWPos) > (col.broadR + 0.22) ** 2) continue;
          const palmHit = testMeshContactFast(rp.palmCenter, 0.044, ent, hitTmp) ? hitTmp.normal.clone() : null;
          const thumbHit = testGroup(thumbPts, 0.024, ent), indexHit = testGroup(indexPts, 0.022, ent);
          let fingerTouches = 0, minThumbDot = 1.0, minPalmDot = 1.0;
          for (let fi = 0; fi < fingerGroups.length; fi++) {
            const fn = fi === 0 ? indexHit : testGroup(fingerGroups[fi], 0.022, ent);
            if (fn) { fingerTouches++; if (thumbHit) minThumbDot = Math.min(minThumbDot, thumbHit.dot(fn)); if (palmHit) minPalmDot = Math.min(minPalmDot, palmHit.dot(fn)); }
          }
          let precisionPinch = false;
          if (isPinchPose && thumbPts.length && indexPts.length) {
            const tTip = thumbPts[thumbPts.length - 1], iTip = indexPts[indexPts.length - 1], pinchMid = tTip.clone().add(iTip).multiplyScalar(0.5);
            if (tTip.distanceTo(iTip) < 0.052 && testMeshContactFast(pinchMid, 0.032, ent, hitTmp)) precisionPinch = true;
          }
          const opposedWrap = !!(thumbHit && fingerTouches >= 1 && (minThumbDot < 0.48 || rp.curl >= 0.28));
          const powerPalm = !!(palmHit && fingerTouches >= 2 && (rp.curl >= 0.26 || minPalmDot < 0.68));
          const cradleGrasp = !!(thumbHit && palmHit && fingerTouches >= 1 && rp.curl >= 0.24);
          if (precisionPinch || opposedWrap || powerPalm || cradleGrasp) {
            const score = (precisionPinch ? 3.2 : 0) + (palmHit ? 1.5 : 0) + (thumbHit ? 2.0 : 0) + fingerTouches;
            if (score > bestScore) { bestScore = score; bestGrab = ent; bestMode = precisionPinch && !powerPalm && !cradleGrasp ? 'pinch' : 'power'; }
          }
        }
        if (bestGrab) {
          if (bestGrab.heldBy === ('vr_arm_' + otherSide)) releaseCurlGrab(otherSide, false);
          if (armState.squeezedEnts.has(bestGrab)) releaseSqueezedEntity(bestGrab, false);
          g.ent = bestGrab; g.mode = bestMode; g.grabTime = now; g.grabBlend = 0.0; g.releaseFrames = 0;
          g.grabOffset.copy(rp.vWrist).sub(rp.wPos); if (g.grabOffset.length() > 0.045) g.grabOffset.setLength(0.045);
          bestGrab.isHeld = true; bestGrab.grabbedByHand = true; bestGrab.heldBy = 'vr_arm_' + side; bestGrab.floatingUntilGrab = false;
          if (bestGrab.physics) { bestGrab.physics.gravity = false; bestGrab.physics.vel.set(0, 0, 0); bestGrab.physics.angVel.set(0, 0, 0); }
          const invWQ = rp.wQuat.clone().invert();
          g.relPos.copy(bestGrab.group.position).sub(rp.vWrist).applyQuaternion(invWQ);
          g.relQuat.copy(invWQ).multiply(bestGrab.group.quaternion);
          g.history = [{ p: bestGrab.group.position.clone(), q: bestGrab.group.quaternion.clone(), t: now }];
          snapshotHeldFingerWrap(side);
        }
      }
    }

    // 6. Left <-> Right Hand separation + save previous orientations
    if (realPose.left && realPose.right) {
      for (const [offScale, minD] of [[0.0, 0.056], [0.055, 0.056], [-0.09, 0.062]]) {
        const pL = realPose.left.vWrist.clone().addScaledVector(realPose.left.palmFwd, offScale);
        const pR = realPose.right.vWrist.clone().addScaledVector(realPose.right.palmFwd, offScale);
        const diff = pL.sub(pR), dSq = diff.lengthSq();
        if (dSq < minD * minD && dSq > 1e-8) {
          const d = Math.sqrt(dSq), push = diff.divideScalar(d).multiplyScalar((minD - d) * 0.5);
          if (!armState.curlGrab.left.ent && !activeSqueezedNow.size) { realPose.left.vWrist.add(push); clampWristTether(realPose.left.vWrist, realPose.left.wPos, 0.16); }
          if (!armState.curlGrab.right.ent && !activeSqueezedNow.size) { realPose.right.vWrist.sub(push); clampWristTether(realPose.right.vWrist, realPose.right.wPos, 0.16); }
        }
      }
    }
    for (const side of ['left', 'right']) {
      if (realPose[side]) { armState.prevWQuat[side].copy(realPose[side].wQuat); armState.prevVirtualWrist[side].copy(realPose[side].vWrist); }
    }
  }

  // ====================================================================
  // 8. 2-BONE IK + SWEPT 1-DOF HINGE FINGER SOLVER (from hands.txt)
  // ====================================================================
  const tmpP = new THREE.Vector3(), tmpParentQ = new THREE.Quaternion(), tmpTargetQ = new THREE.Quaternion();
  const tmpDir = new THREE.Vector3(), tmpPole = new THREE.Vector3(), tmpRight = new THREE.Vector3();
  const tmpFwd = new THREE.Vector3(), tmpShoulder = new THREE.Vector3(), tmpElbow = new THREE.Vector3();
  const tmpWrist = new THREE.Vector3(), tmpJPosA = new THREE.Vector3(), tmpJPosB = new THREE.Vector3();

  function setBoneWorldQuat(bone, targetWorldQ) {
    if (!bone || !bone.parent) return;
    bone.parent.updateMatrixWorld(true); bone.parent.getWorldQuaternion(tmpParentQ);
    bone.quaternion.copy(tmpParentQ.invert().multiply(targetWorldQ)); bone.updateMatrix(); bone.updateMatrixWorld(true);
  }
  function computeAimWorldQuat(localDir, localUp, targetDirW, targetUpW) {
    const lF = localDir.clone().normalize(), lR = new THREE.Vector3().crossVectors(localUp, lF);
    if (lR.lengthSq() < 1e-6) lR.set(1, 0, 0); lR.normalize(); const lU = new THREE.Vector3().crossVectors(lF, lR).normalize();
    const wF = targetDirW.clone().normalize(), wR = new THREE.Vector3().crossVectors(targetUpW, wF);
    if (wR.lengthSq() < 1e-6) wR.crossVectors(Math.abs(wF.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1), wF);
    wR.normalize(); const wU = new THREE.Vector3().crossVectors(wF, wR).normalize();
    return makeBasisQuat(wR, wU, wF).multiply(makeBasisQuat(lR, lU, lF).invert());
  }
  function aimBone(bone, localDir, localUp, targetDirW, targetUpW) { if (bone && localDir && localUp) setBoneWorldQuat(bone, computeAimWorldQuat(localDir, localUp, targetDirW, targetUpW)); }
  function signedAngleAround(vFrom, vTo, axis) {
    const a = vFrom.clone().addScaledVector(axis, -vFrom.dot(axis)), b = vTo.clone().addScaledVector(axis, -vTo.dot(axis));
    if (a.lengthSq() < 1e-8 || b.lengthSq() < 1e-8) return 0; a.normalize(); b.normalize();
    return Math.atan2(new THREE.Vector3().crossVectors(a, b).dot(axis), THREE.MathUtils.clamp(a.dot(b), -1, 1));
  }

  const XR_CHAINS_4 = {
    thumb:  ['thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip'],
    index:  ['index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip'],
    middle: ['middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip'],
    ring:   ['ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip'],
    pinky:  ['pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip']
  };

  function placeArmBones(rig, wristQuat, targetWristW, bodyRight, bodyFwd, headPos, updateRollState = true) {
    tmpWrist.copy(targetWristW);
    const sideSign = rig.side === 'left' ? -1 : 1;
    const wristDorsal = new THREE.Vector3(0, 1, 0).applyQuaternion(wristQuat).normalize();
    const wristFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQuat).normalize();

    if (rig.upperArm) rig.upperArm.scale.copy(rig.restUpperScale);
    if (rig.foreArm) rig.foreArm.scale.copy(rig.restForeScale);
    if (rig.hand) rig.hand.scale.copy(rig.restHandScale);

    // Keep shoulder firmly anchored to torso (no reach-pulling shoulders in front of face!)
    tmpShoulder.copy(headPos).addScaledVector(bodyRight, sideSign * 0.185).addScaledVector(bodyFwd, -0.04); tmpShoulder.y -= 0.21;

    if (rig.upperArm && rig.foreArm) {
      const L1 = rig.upperLen, L2 = rig.foreLen;
      if (!armState.hasConnectedTorso) {
        if (rig.clavicle && rig.clavicle.parent && rig.clavLen > 0.015 && rig.cal.clavDirLocal && rig.cal.clavUpLocal) {
          const sternum = headPos.clone().addScaledVector(bodyRight, sideSign * 0.04).addScaledVector(bodyFwd, -0.04); sternum.y -= 0.21;
          const clavDirW = tmpShoulder.clone().sub(sternum); if (clavDirW.lengthSq() < 1e-6) clavDirW.copy(bodyRight).multiplyScalar(sideSign); clavDirW.normalize();
          aimBone(rig.clavicle, rig.cal.clavDirLocal, rig.cal.clavUpLocal, clavDirW, new THREE.Vector3(0, 1, 0));
          rig.clavicle.parent.updateMatrixWorld(true); tmpP.copy(tmpShoulder).addScaledVector(clavDirW, -rig.clavLen);
          rig.clavicle.parent.worldToLocal(tmpP); rig.clavicle.position.copy(tmpP); rig.clavicle.updateMatrix(); rig.clavicle.updateMatrixWorld(true);
          rig.upperArm.position.copy(rig.restUpperPosLocal); rig.upperArm.updateMatrix(); rig.upperArm.updateMatrixWorld(true);
        } else if (rig.upperArm.parent) {
          rig.upperArm.parent.updateMatrixWorld(true); tmpP.copy(tmpShoulder); rig.upperArm.parent.worldToLocal(tmpP);
          rig.upperArm.position.copy(tmpP); rig.upperArm.updateMatrix(); rig.upperArm.updateMatrixWorld(true);
        }
      }

      rig.upperArm.getWorldPosition(tmpShoulder); tmpDir.subVectors(tmpWrist, tmpShoulder); const rawDist = tmpDir.length();
      const dist = THREE.MathUtils.clamp(rawDist, Math.max(0.06, Math.abs(L1 - L2) + 0.02), (L1 + L2) * 0.996);
      if (rawDist > 1e-4) tmpDir.divideScalar(rawDist); else tmpDir.set(0, -1, 0);

      tmpPole.set(0, -0.78, 0).addScaledVector(bodyFwd, -0.45).addScaledVector(bodyRight, sideSign * 0.42).normalize();
      const bendAxis = tmpPole.clone().addScaledVector(tmpDir, -tmpPole.dot(tmpDir)); if (bendAxis.lengthSq() < 1e-5) bendAxis.set(sideSign, -1, 0); bendAxis.normalize();
      const cosA = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
      tmpElbow.copy(tmpShoulder).addScaledVector(tmpDir, L1 * cosA).addScaledVector(bendAxis, L1 * sinA);

      const upperDirW = tmpElbow.clone().sub(tmpShoulder).normalize(), foreDirW = tmpWrist.clone().sub(tmpElbow).normalize();
      const elbowLateral = new THREE.Vector3().crossVectors(tmpDir, bendAxis.clone().negate()); if (elbowLateral.lengthSq() < 1e-6) elbowLateral.copy(bodyRight); elbowLateral.normalize();
      const refUpperUp = new THREE.Vector3().crossVectors(elbowLateral, upperDirW).normalize(), refForeUp = new THREE.Vector3().crossVectors(elbowLateral, foreDirW).normalize();

      let foreDorsalTarget;
      if (wristFwd.dot(foreDirW) > -0.92) foreDorsalTarget = wristDorsal.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(wristFwd, foreDirW)).normalize();
      else { foreDorsalTarget = wristDorsal.clone().addScaledVector(foreDirW, -wristDorsal.dot(foreDirW)); foreDorsalTarget = foreDorsalTarget.lengthSq() > 1e-6 ? foreDorsalTarget.normalize() : refForeUp.clone(); }

      let rawRoll = signedAngleAround(refForeUp, foreDorsalTarget, foreDirW);
      if (!rig.hasPrevForeRoll) { if (rig.side === 'right' && rawRoll < -1.8) rawRoll += Math.PI * 2; else if (rig.side === 'left' && rawRoll > 1.8) rawRoll -= Math.PI * 2; }
      else { let dR = rawRoll - rig.prevForeRoll; while (dR > Math.PI) dR -= Math.PI * 2; while (dR < -Math.PI) dR += Math.PI * 2; rawRoll = rig.prevForeRoll + dR; }
      const safeRoll = THREE.MathUtils.clamp(rawRoll, rig.side === 'right' ? -2.2 : -3.4, rig.side === 'right' ? 3.4 : 2.2);
      if (updateRollState) { rig.prevForeRoll = safeRoll; rig.hasPrevForeRoll = true; }

      aimBone(rig.upperArm, rig.cal.upperDirLocal, rig.cal.upperUpLocal, upperDirW, refUpperUp.clone().applyAxisAngle(upperDirW, safeRoll * 0.08).normalize());
      if (rig.foreTwist && rig.cal.foreTwistDirLocal) {
        aimBone(rig.foreArm, rig.cal.foreDirLocal, rig.cal.foreUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.25).normalize());
        aimBone(rig.foreTwist, rig.cal.foreTwistDirLocal, rig.cal.foreTwistUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.92).normalize());
      } else aimBone(rig.foreArm, rig.cal.foreDirLocal, rig.cal.foreUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.80).normalize());
    } else if (rig.foreArm && rig.hand) {
      tmpElbow.copy(tmpWrist).addScaledVector(wristFwd.clone().negate(), rig.foreLen);
      if (rig.foreArm.parent) { rig.foreArm.parent.updateMatrixWorld(true); tmpP.copy(tmpElbow); rig.foreArm.parent.worldToLocal(tmpP); rig.foreArm.position.copy(tmpP); rig.foreArm.updateMatrix(); rig.foreArm.updateMatrixWorld(true); }
      aimBone(rig.foreArm, rig.cal.foreDirLocal, rig.cal.foreUpLocal, tmpWrist.clone().sub(tmpElbow).normalize(), wristDorsal);
    } else if (rig.hand && rig.hand.parent) {
      rig.hand.parent.updateMatrixWorld(true); tmpP.copy(tmpWrist); rig.hand.parent.worldToLocal(tmpP); rig.hand.position.copy(tmpP); rig.hand.updateMatrix(); rig.hand.updateMatrixWorld(true);
    }

    if (rig.hand && rig.cal.handOffset) { tmpTargetQ.copy(wristQuat).multiply(rig.cal.handOffset); setBoneWorldQuat(rig.hand, tmpTargetQ); }
    armState.root.updateMatrixWorld(true);
    return wristDorsal;
  }

  const segPt = new THREE.Vector3();
  const FRACS_BASE = [0.22, 0.48, 0.74, 1.0], FRACS_DISTAL = [0.42, 0.62, 0.82, 1.0];

  function segmentCollidesNearby(pStart, dir, segLen, rad, nearbyEnts, outHit, skipKnuckleRootEnt, skipBase) {
    const fracs = skipBase ? FRACS_DISTAL : FRACS_BASE;
    let worstPen = 0, worstEnt = null;
    const worstPt = new THREE.Vector3(), worstN = new THREE.Vector3();
    const fy = APP.getFloorYAt ? APP.getFloorYAt(pStart.x, pStart.z) : 0;

    for (let f = 0; f < fracs.length; f++) {
      const frac = fracs[f];
      segPt.copy(pStart).addScaledVector(dir, segLen * frac);
      if (segPt.y < fy + rad) { const pen = (fy + rad) - segPt.y; if (pen > worstPen) { worstPen = pen; worstEnt = null; worstPt.set(segPt.x, fy, segPt.z); worstN.set(0, 1, 0); } }
      for (let e = 0; e < nearbyEnts.length; e++) {
        const ent = nearbyEnts[e];
        if (ent === skipKnuckleRootEnt && frac < 0.62) continue;
        if (testMeshContactFast(segPt, rad, ent, outHit) && outHit.pen > worstPen) {
          worstPen = outHit.pen; worstEnt = ent; worstPt.copy(outHit.point); worstN.copy(outHit.normal);
        }
      }
    }
    if (worstPen > 0) { outHit.pen = worstPen; outHit.ent = worstEnt; outHit.point.copy(worstPt); outHit.normal.copy(worstN); return true; }
    return false;
  }

  function solveSweptJointAngle(side, fKey, jIdx, pStart, prevDir, hingeAxis, segLen, segRad, minBack, maxFwd, rawAng, prevSmoothedAng, nearbyEnts, heldKnuckleEnt, heldEnt, skipBase, dt) {
    if (heldEnt) {
      const lockedVal = armState.heldFingerAngles[side]?.[fKey]?.[jIdx];
      if (lockedVal !== undefined && Number.isFinite(lockedVal)) {
        let targetHold = lockedVal;
        if (rawAng < lockedVal - 0.045) { targetHold = rawAng; armState.heldFingerAngles[side][fKey][jIdx] = rawAng; }
        else if (rawAng > lockedVal) targetHold = Math.min(maxFwd, lockedVal + Math.min(0.06, (rawAng - lockedVal) * 0.15));
        return { ang: adaptiveFilterAngle(prevSmoothedAng, targetHold, dt, 18, 52), blockedAtLimit: false, touching: true, hitEnt: heldEnt, hitNormal: null, hitPen: 0, hitPt: null };
      }
    }
    if (!nearbyEnts.length && pStart.y > segLen + segRad + 0.03) {
      return { ang: adaptiveFilterAngle(prevSmoothedAng, rawAng, dt, 18, 72), blockedAtLimit: false, touching: false, hitEnt: null, hitNormal: null, hitPen: 0, hitPt: null };
    }

    const qRot = new THREE.Quaternion(), tryDir = new THREE.Vector3();
    const testAng = (a, radOverride) => {
      qRot.setFromAxisAngle(hingeAxis, a); tryDir.copy(prevDir).applyQuaternion(qRot).normalize();
      return segmentCollidesNearby(pStart, tryDir, segLen, radOverride || segRad, nearbyEnts, hitTmp, heldKnuckleEnt, skipBase);
    };

    let targetAng = rawAng, blockedAtLimit = false, touching = false, hitDuringSweep = false, hitEnt = null, hitNormal = null, hitPen = 0, hitPt = null;
    if (!testAng(minBack)) {
      const span = Math.max(0, rawAng - minBack), steps = Math.max(1, Math.ceil(span / 0.045)); let prevClear = minBack, hitAng = null;
      for (let s = 1; s <= steps; s++) {
        const a = minBack + (span * s) / steps;
        if (testAng(a, segRad)) { hitAng = a; hitEnt = hitTmp.ent; hitNormal = hitTmp.normal.clone(); hitPt = hitTmp.point.clone(); hitPen = hitTmp.pen; break; }
        prevClear = a;
      }
      if (hitAng !== null) {
        let lo = prevClear, hi = hitAng;
        for (let it = 0; it < 7; it++) {
          const mid = (lo + hi) * 0.5;
          if (testAng(mid, segRad)) { hi = mid; hitEnt = hitTmp.ent; hitNormal = hitTmp.normal.clone(); hitPt = hitTmp.point.clone(); hitPen = Math.max(hitPen, hitTmp.pen); } else lo = mid;
        }
        targetAng = lo; touching = true; hitDuringSweep = true;
      } else {
        targetAng = rawAng;
        if (testAng(rawAng, segRad + 0.0045)) { touching = true; hitEnt = hitTmp.ent; hitNormal = hitTmp.normal.clone(); hitPt = hitTmp.point.clone(); hitPen = hitTmp.pen; }
      }
    } else {
      targetAng = minBack; blockedAtLimit = true; touching = true;
      hitEnt = hitTmp.ent; hitNormal = hitTmp.normal.clone(); hitPen = hitTmp.pen; hitPt = hitTmp.point.clone();
    }

    let outAng = targetAng;
    if (prevSmoothedAng !== undefined && Number.isFinite(prevSmoothedAng)) {
      const diff = targetAng - prevSmoothedAng, prevHits = testAng(prevSmoothedAng) && hitTmp.pen > 0.0008;
      if (diff > 0) { outAng = prevSmoothedAng + diff * (1.0 - Math.exp(-Math.max(0.004, dt) * (hitDuringSweep ? 22.0 : 34.0))); if (hitDuringSweep) outAng = Math.min(outAng, targetAng); }
      else outAng = prevSmoothedAng + diff * (1.0 - Math.exp(-Math.max(0.004, dt) * (prevHits ? 48.0 : 34.0)));
    }
    return { ang: outAng, blockedAtLimit, touching, hitEnt, hitNormal, hitPen, hitPt };
  }

  function solveArmAndHand(rig, slot, targetWristW, bodyRight, bodyFwd, headPos, dt) {
    const xrHand = slot.xrHand, jWrist = xrHand?.joints?.['wrist']; if (!rig || !jWrist || !jWrist.visible) return;
    const wristQ = new THREE.Quaternion(), sr = armState.smoothRaw[rig.side];
    if (sr.init) wristQ.copy(sr.quat); else jWrist.getWorldQuaternion(wristQ);
    const invWristQ = wristQ.clone().invert();
    placeArmBones(rig, wristQ, targetWristW, bodyRight, bodyFwd, headPos, true);

    const allInteractive = getInteractiveEntities(), nearbyEnts = [];
    for (let i = 0; i < allInteractive.length; i++) {
      const ent = allInteractive[i], col = getEntityCollider(ent); getEntityWorldCenter(ent, cWPos);
      if (targetWristW.distanceToSquared(cWPos) < (col.broadR + 0.28) ** 2) nearbyEnts.push(ent);
    }

    const wristDorsalW = new THREE.Vector3(0, 1, 0).applyQuaternion(wristQ).normalize();
    const wristAcrossW = new THREE.Vector3(rig.side === 'left' ? 1 : -1, 0, 0).applyQuaternion(wristQ).normalize();
    const wristFwdW = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQ).normalize();
    const heldEnt = armState.curlGrab[rig.side].ent, angleState = armState.fingerAngles[rig.side], smoothF = armState.smoothFingers[rig.side], sc = armState.smoothCurl[rig.side];
    const isClosingSlowly = !heldEnt && ((sc.curl > 0.16) || !!slot.pinching || sc.thumbIndexDist < 0.048);

    const solveAllFingersPass = (collectGuards) => {
      let maxPushPen = 0, maxPushEnt = null;
      const maxPushNorm = new THREE.Vector3(), maxPushPt = new THREE.Vector3(), pCur = new THREE.Vector3(), qRot = new THREE.Quaternion();
      const localPads = { thumb: [], index: [], middle: [], ring: [], pinky: [] }, guards = [];
      const recordGuard = (ptW, r) => guards.push({ localOffset: ptW.clone().sub(targetWristW).applyQuaternion(invWristQ), r });
      const recordPad = (fKey, ptW) => localPads[fKey].push(ptW.clone().sub(targetWristW).applyQuaternion(invWristQ));

      for (const [fKey, bones] of Object.entries(rig.fingers)) {
        const chain = XR_CHAINS_4[fKey], calList = rig.cal.fingers[fKey], startOffset = rig.fingerStartOffset[fKey] ?? 0;
        if (!bones?.length || !chain || !calList) continue;
        if (!angleState[fKey]) angleState[fKey] = [];
        const sf = smoothF[fKey] || (smoothF[fKey] = { rawAngs: [] });

        if (fKey !== 'thumb') {
          const jM = xrHand.joints[chain[0]], jP = xrHand.joints[chain[1]]; if (!jM?.visible || !jP?.visible) continue;
          jM.getWorldQuaternion(tmpTargetQ);
          const rawMetaDir = new THREE.Vector3(0, 0, -1).applyQuaternion(tmpTargetQ).normalize(), rawMetaUp = new THREE.Vector3(0, 1, 0).applyQuaternion(tmpTargetQ).normalize();
          const rawMetaDirL = rawMetaDir.clone().applyQuaternion(invWristQ).normalize();
          sf.metaDirL = sf.metaDirL ? adaptiveFilterDir(sf.metaDirL, rawMetaDirL, dt, 16, 72) : rawMetaDirL;
          const metaDir = sf.metaDirL.clone().applyQuaternion(wristQ).normalize();
          const projWristUp = wristDorsalW.clone().addScaledVector(metaDir, -wristDorsalW.dot(metaDir));
          let metaUp = rawMetaUp.clone().addScaledVector(metaDir, -rawMetaUp.dot(metaDir));
          if (projWristUp.lengthSq() > 1e-4 && metaUp.lengthSq() > 1e-4) { projWristUp.normalize(); metaUp.normalize(); metaUp.copy(projWristUp).applyAxisAngle(metaDir, THREE.MathUtils.clamp(signedAngleAround(projWristUp, metaUp, metaDir), -0.25, 0.25)).normalize(); }
          else metaUp = wristDorsalW.clone();
          const hingeAxis = new THREE.Vector3().crossVectors(metaUp, metaDir); if (hingeAxis.lengthSq() < 1e-6) hingeAxis.copy(wristAcrossW).multiplyScalar(rig.side === 'left' ? -1 : 1); hingeAxis.normalize();
          const prevDir = metaDir.clone(), rawPrevDir = metaDir.clone(), knuckleIndex = startOffset === 0 ? 1 : 0;

          for (let i = 0; i < bones.length; i++) {
            const jIdx = startOffset + i; if (jIdx + 1 >= chain.length) break;
            const jCur = xrHand.joints[chain[jIdx]], jNext = xrHand.joints[chain[jIdx + 1]], cal = calList[i]; if (!jCur?.visible || !jNext?.visible || !cal) continue;
            bones[i].updateMatrixWorld(true); bones[i].getWorldPosition(pCur);
            const segLen = cal.segLen || 0.024, segRad = cal.segRad || (i <= knuckleIndex ? 0.0096 : (i === bones.length - 1 ? 0.0078 : 0.0086));
            jCur.getWorldPosition(tmpJPosA); jNext.getWorldPosition(tmpJPosB);
            const rawSeg = tmpJPosB.clone().sub(tmpJPosA); if (rawSeg.lengthSq() < 1e-8) continue; rawSeg.normalize();
            if (i === knuckleIndex) {
              const curDorsal = new THREE.Vector3().crossVectors(prevDir, hingeAxis).normalize();
              const curlFade = 1.0 - THREE.MathUtils.clamp((angleState[fKey][i] || 0) / 1.2, 0, 1);
              sf.splay = adaptiveFilterAngle(sf.splay, THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawSeg, curDorsal), -0.10, 0.10) * curlFade, dt, 14, 58);
              qRot.setFromAxisAngle(curDorsal, sf.splay); hingeAxis.applyQuaternion(qRot).normalize(); prevDir.applyQuaternion(qRot).normalize(); rawPrevDir.applyQuaternion(qRot).normalize();
            }
            const rawPlanar = rawSeg.clone().addScaledVector(hingeAxis, -rawSeg.dot(hingeAxis)); if (rawPlanar.lengthSq() < 1e-8) rawPlanar.copy(rawPrevDir); else rawPlanar.normalize();
            // Strict anatomical limits: NO backward bending on PIP/DIP!
            const minBack = (startOffset === 0 && i === 0) ? -0.04 : (i === knuckleIndex ? -0.04 : 0.0);
            const maxFwd = (startOffset === 0 && i === 0) ? 0.14 : (i === knuckleIndex ? 1.54 : (i === knuckleIndex + 1 ? 1.74 : 1.34));
            const rawAng = sf.rawAngs[i] = adaptiveFilterAngle(sf.rawAngs[i], THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawPlanar, hingeAxis), minBack, maxFwd), dt, 16, 75);
            const res = solveSweptJointAngle(rig.side, fKey, i, pCur, prevDir, hingeAxis, segLen, segRad, minBack, maxFwd, rawAng, angleState[fKey][i], nearbyEnts, i <= knuckleIndex ? heldEnt : null, heldEnt, i > knuckleIndex, dt);
            angleState[fKey][i] = res.ang; qRot.setFromAxisAngle(hingeAxis, res.ang);
            const finalDir = prevDir.clone().applyQuaternion(qRot).normalize(), finalUp = new THREE.Vector3().crossVectors(finalDir, hingeAxis).normalize();
            aimBone(bones[i], cal.dirLocal, cal.upLocal, finalDir, finalUp); prevDir.copy(finalDir); rawPrevDir.copy(rawPlanar);
            const tipPos = pCur.clone().addScaledVector(finalDir, segLen), midPos = pCur.clone().addScaledVector(finalDir, segLen * 0.62);
            if (collectGuards) {
              if (i === bones.length - 1) recordGuard(tipPos, segRad);
              if (i === knuckleIndex || res.touching || res.blockedAtLimit) recordGuard(midPos, segRad);
              if ((res.blockedAtLimit || res.touching) && res.hitNormal && res.hitPen > maxPushPen) { maxPushPen = res.hitPen; maxPushEnt = res.hitEnt; maxPushNorm.copy(res.hitNormal); if (res.hitPt) maxPushPt.copy(res.hitPt); }
            }
            if (i >= bones.length - 2) { recordPad(fKey, midPos); if (i === bones.length - 1) recordPad(fKey, tipPos); }
          }
        } else {
          const restThumbDir = rig.cal.thumbRestDirLocal ? rig.cal.thumbRestDirLocal.clone().applyQuaternion(wristQ).normalize() : wristFwdW.clone().multiplyScalar(0.70).addScaledVector(wristAcrossW, 0.65).addScaledVector(wristDorsalW, -0.28).normalize();
          const restThumbUp = rig.cal.thumbRestUpLocal ? rig.cal.thumbRestUpLocal.clone().applyQuaternion(wristQ).normalize() : wristDorsalW.clone().multiplyScalar(0.62).addScaledVector(wristAcrossW, 0.78).normalize();
          let thumbHingeAxis = null, prevDir = null, rawPrevDir = null;
          for (let i = 0; i < bones.length; i++) {
            if (i + 1 >= chain.length) break;
            const jCur = xrHand.joints[chain[i]], jNext = xrHand.joints[chain[i + 1]], cal = calList[i]; if (!jCur?.visible || !jNext?.visible || !cal) continue;
            bones[i].updateMatrixWorld(true); bones[i].getWorldPosition(pCur);
            const segLen = cal.segLen || 0.025, segRad = cal.segRad || (i === 0 ? 0.0105 : (i === 1 ? 0.0092 : 0.0082));
            jCur.getWorldPosition(tmpJPosA); jNext.getWorldPosition(tmpJPosB);
            const rawSeg = tmpJPosB.clone().sub(tmpJPosA); if (rawSeg.lengthSq() < 1e-8) continue; rawSeg.normalize();
            if (i === 0 || !thumbHingeAxis) {
              const dir0Target = rawSeg.clone(), dotRest = THREE.MathUtils.clamp(dir0Target.dot(restThumbDir), -1, 1);
              if (Math.acos(dotRest) > 0.64) { const ax = new THREE.Vector3().crossVectors(restThumbDir, dir0Target); if (ax.lengthSq() > 1e-8) dir0Target.copy(restThumbDir).applyAxisAngle(ax.normalize(), 0.64).normalize(); else dir0Target.copy(restThumbDir); }
              const hitCMC = segmentCollidesNearby(pCur, dir0Target, segLen, segRad, nearbyEnts, hitTmp, heldEnt, false);
              if (hitCMC && (!heldEnt || hitTmp.ent !== heldEnt)) { const pushD = hitTmp.point.clone().addScaledVector(hitTmp.normal, segRad).sub(pCur); if (pushD.lengthSq() > 1e-8 && pushD.normalize().dot(restThumbDir) > 0.25) dir0Target.copy(pushD); }
              const dir0TargetL = dir0Target.clone().applyQuaternion(invWristQ).normalize();
              sf.thumbDir0L = sf.thumbDir0L ? adaptiveFilterDir(sf.thumbDir0L, dir0TargetL, dt, 16, 68) : dir0TargetL;
              const dir0 = sf.thumbDir0L.clone().applyQuaternion(wristQ).normalize(), up0 = restThumbUp.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(restThumbDir, dir0));
              up0.addScaledVector(dir0, -up0.dot(dir0)).normalize(); aimBone(bones[i], cal.dirLocal, cal.upLocal, dir0, up0);
              thumbHingeAxis = new THREE.Vector3().crossVectors(up0, dir0).normalize(); prevDir = dir0.clone(); rawPrevDir = rawSeg.clone();
              const tip0 = pCur.clone().addScaledVector(dir0, segLen); recordPad('thumb', tip0); if (collectGuards) recordGuard(tip0, segRad);
            } else {
              const rawPlanar = rawSeg.clone().addScaledVector(thumbHingeAxis, -rawSeg.dot(thumbHingeAxis)); if (rawPlanar.lengthSq() < 1e-8) rawPlanar.copy(rawPrevDir); else rawPlanar.normalize();
              const minBack = 0.0, maxFwd = i === 1 ? 1.15 : 1.38;
              const rawAng = sf.rawAngs[i] = adaptiveFilterAngle(sf.rawAngs[i], THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawPlanar, thumbHingeAxis), minBack, maxFwd), dt, 16, 72);
              const res = solveSweptJointAngle(rig.side, fKey, i, pCur, prevDir, thumbHingeAxis, segLen, segRad, minBack, maxFwd, rawAng, angleState[fKey][i], nearbyEnts, null, heldEnt, true, dt);
              angleState[fKey][i] = res.ang; qRot.setFromAxisAngle(thumbHingeAxis, res.ang);
              const finalDir = prevDir.clone().applyQuaternion(qRot).normalize(), finalUp = new THREE.Vector3().crossVectors(finalDir, thumbHingeAxis).normalize();
              aimBone(bones[i], cal.dirLocal, cal.upLocal, finalDir, finalUp); prevDir.copy(finalDir); rawPrevDir.copy(rawPlanar);
              const tipPos = pCur.clone().addScaledVector(finalDir, segLen), midPos = pCur.clone().addScaledVector(finalDir, segLen * 0.62);
              if (collectGuards) {
                if (i === bones.length - 1) recordGuard(tipPos, segRad);
                if (res.touching || res.blockedAtLimit) recordGuard(midPos, segRad);
                if ((res.blockedAtLimit || res.touching) && res.hitNormal && res.hitPen > maxPushPen) { maxPushPen = res.hitPen; maxPushEnt = res.hitEnt; maxPushNorm.copy(res.hitNormal); if (res.hitPt) maxPushPt.copy(res.hitPt); }
              }
              recordPad('thumb', midPos); if (i === bones.length - 1) recordPad('thumb', tipPos);
            }
          }
        }
      }

      armState.localPads[rig.side] = localPads;
      if (collectGuards) {
        if (guards.length > 0) { armState.fingerGuards[rig.side] = guards; armState.guardTTL[rig.side] = 1; }
        else if (armState.guardTTL[rig.side] > 0) armState.guardTTL[rig.side]--;
        else armState.fingerGuards[rig.side] = [];
      } else { armState.fingerGuards[rig.side] = []; armState.guardTTL[rig.side] = 0; }
      return { pen: maxPushPen, ent: maxPushEnt, normal: maxPushNorm, pt: maxPushPt };
    };

    const pushRes = solveAllFingersPass(!heldEnt);
    if (nearbyEnts.length && pushRes.pen > 0.0006 && !heldEnt) {
      let backToWrist = pushRes.pen;
      const ent = pushRes.ent, isMovable = ent && ent.grabbable !== false && !ent.meta?.isStatic && !ent.isHeld;
      if (isMovable) {
        const col = getEntityCollider(ent), compliance = THREE.MathUtils.clamp(1.6 / (1.6 + col.mass), 0.08, 0.92);
        backToWrist = applyContactPhysics(ent, { point: pushRes.pt, normal: pushRes.normal, pen: pushRes.pen }, armState.handVel[rig.side], armState.handDelta[rig.side], compliance, allInteractive, dt, isClosingSlowly);
      }
      if (backToWrist > 0.0006) {
        targetWristW.addScaledVector(pushRes.normal, Math.min(0.024, backToWrist * (isClosingSlowly ? 0.95 : 0.72)));
        if (sr.init) clampWristTether(targetWristW, sr.pos, 0.16);
        armState.virtualWrist[rig.side].copy(targetWristW); armState.prevVirtualWrist[rig.side].copy(targetWristW);
        placeArmBones(rig, wristQ, targetWristW, bodyRight, bodyFwd, headPos, false);
        solveAllFingersPass(true);
      }
    }
  }

  function hideUntrackedArm(rig, headPos, bodyFwd) {
    if (!rig) return;
    if (rig.upperArm) rig.upperArm.scale.setScalar(0.0001);
    if (rig.foreArm) rig.foreArm.scale.setScalar(0.0001);
    if (rig.hand) rig.hand.scale.setScalar(0.0001);
    const moveNode = rig.clavicle || rig.upperArm || rig.foreArm || rig.hand;
    if (moveNode && moveNode.parent) {
      moveNode.parent.updateMatrixWorld(true);
      tmpP.copy(headPos).addScaledVector(bodyFwd, -0.85); tmpP.y -= 0.65;
      moveNode.parent.worldToLocal(tmpP); moveNode.position.copy(tmpP);
      moveNode.updateMatrix(); moveNode.updateMatrixWorld(true);
    }
  }

  function setDefaultHandModelVisible(slot, visible) {
    const xrHand = slot?.xrHand; if (!xrHand) return;
    const jointSet = new Set(Object.values(xrHand.joints || {}));
    for (const child of xrHand.children) if (!jointSet.has(child)) child.visible = visible;
  }

  // ====================================================================
  // 9. GLB LOADER (assets/models/arms.glb) & FRAME LOOP
  // ====================================================================
  async function findArmsUrl(explicitUrl) {
    const candidates = explicitUrl ? [explicitUrl] : ['./assets/models/arms.glb', './assets/arms.glb', './models/arms.glb', './arms.glb'];
    for (const url of candidates) {
      try { const res = await fetch(url, { method: 'HEAD' }); if (res.ok) return { name: url.split('/').pop(), url }; } catch (_) {}
    }
    return null;
  }

  function detectConnectedTorsoMesh(root, rigL, rigR) {
    if (!rigL?.upperArm || !rigR?.upperArm) return false;
    const torsoBones = new Set();
    root.traverse((b) => { if (b.isBone && /spine|chest|torso|rib|pelvis/i.test(b.name) && (isDescendantOf(rigL.upperArm, b) || isDescendantOf(rigR.upperArm, b))) torsoBones.add(b); });
    return torsoBones.size > 0;
  }

  function unloadArms() {
    releaseCurlGrab('left', false); releaseCurlGrab('right', false);
    for (const ent of Array.from(armState.squeezedEnts.keys())) releaseSqueezedEntity(ent, false);
    armState.spinningEnts.clear();
    setDefaultHandModelVisible(APP.hands?.left, true); setDefaultHandModelVisible(APP.hands?.right, true);
    if (armState.root?.parent) armState.root.parent.remove(armState.root);
    armState.root = null; armState.loaded = false; armState.hasConnectedTorso = false;
    armState.sideMeshes = { left: [], right: [] }; armState.rigs = { left: null, right: null };
    armState.fingerGuards = { left: [], right: [] }; armState.guardTTL = { left: 0, right: 0 };
    armState.fingerAngles = { left: {}, right: {} }; armState.smoothFingers = { left: {}, right: {} }; armState.heldFingerAngles = { left: {}, right: {} };
    armState.localPads = { left: null, right: null };
    armState.smoothRaw.left.init = false; armState.smoothRaw.right.init = false;
    armState.smoothCurl.left.init = false; armState.smoothCurl.right.init = false;
    armState.virtualInit.left = false; armState.virtualInit.right = false;
    armState.prevInit.left = false; armState.prevInit.right = false;
  }

  async function loadRiggedArms(explicitUrl) {
    if (armState.loading) return { ok: false, error: 'Already loading arms.' };
    const found = await findArmsUrl(explicitUrl);
    if (!found) { armState.inspectReport = 'arms.glb not found at ./assets/models/arms.glb'; return { ok: false, error: armState.inspectReport }; }
    armState.loading = true; unloadArms();
    return new Promise((resolve) => {
      APP.gltfLoader.load(found.url, (gltf) => {
        armState.loading = false;
        const root = gltf.scene; root.name = 'VR_RIGGED_ARMS_ROOT'; root.visible = false;
        const allBones = [], sideMeshes = { left: [], right: [] };
        root.traverse((c) => {
          if (c.isBone) allBones.push(c);
          if (c.isMesh || c.isSkinnedMesh) { c.castShadow = false; c.receiveShadow = false; c.frustumCulled = false; const mSide = detectSide(c.name); if (mSide) sideMeshes[mSide].push(c); }
        });
        APP.scene.add(root); armState.root = root; armState.loaded = true; armState.sourceName = found.name; armState.sideMeshes = sideMeshes;
        const rigL = mapSideRig(allBones, 'left'), rigR = mapSideRig(allBones, 'right');
        const scaleInfo = normalizeArmScaleSafely(root, rigL, rigR);
        calibrateRig(rigL); calibrateRig(rigR);
        armState.rigs = { left: rigL, right: rigR };
        armState.hasConnectedTorso = detectConnectedTorsoMesh(root, rigL, rigR);
        if (armState.hasConnectedTorso && rigL?.upperArm && rigR?.upperArm) {
          root.updateMatrixWorld(true); const pL = new THREE.Vector3(), pR = new THREE.Vector3();
          rigL.upperArm.getWorldPosition(pL); rigR.upperArm.getWorldPosition(pR);
          armState.torsoShoulderLocalMid.copy(pL).add(pR).multiplyScalar(0.5); root.worldToLocal(armState.torsoShoulderLocalMid);
        }
        armState.inspectReport = `Loaded "${found.name}" (${allBones.length} bones, ${scaleInfo}).`;
        APP.ui?.toast?.(`VR Arms ready: ${found.name}`);
        resolve({ ok: true, message: armState.inspectReport });
      }, undefined, (err) => { armState.loading = false; resolve({ ok: false, error: err?.message || 'Failed to load arms.' }); });
    });
  }

  function updateVRArms(rawDt) {
    try {
      const dt = THREE.MathUtils.clamp(rawDt || 0.016, 0.004, 0.05);
      stepEntityPhysics(dt);

      const leftSlot = APP.hands?.left, rightSlot = APP.hands?.right;
      const leftTracked = isHandActivelyTracked('left', leftSlot);
      const rightTracked = isHandActivelyTracked('right', rightSlot);

      stepSelectedSceneDrag(leftSlot, rightSlot, leftTracked, rightTracked);
      stepControllerPhysics(leftSlot, rightSlot, dt);
      stepPhysicsHands(leftTracked, rightTracked, leftSlot, rightSlot, dt);

      if (!armState.loaded || !armState.root) return;

      const hasLeftRig = !!(armState.rigs.left && (armState.rigs.left.hand || armState.rigs.left.upperArm));
      const hasRightRig = !!(armState.rigs.right && (armState.rigs.right.hand || armState.rigs.right.upperArm));
      const leftHandActive = hasLeftRig && leftTracked;
      const rightHandActive = hasRightRig && rightTracked;
      const anyHandActive = leftHandActive || rightHandActive;

      armState.root.visible = anyHandActive;
      setDefaultHandModelVisible(leftSlot, !(armState.enabled && hasLeftRig && leftSlot?.isHand && leftHandActive));
      setDefaultHandModelVisible(rightSlot, !(armState.enabled && hasRightRig && rightSlot?.isHand && rightHandActive));
      armState.sideMeshes.left.forEach((m) => { m.visible = leftHandActive; });
      armState.sideMeshes.right.forEach((m) => { m.visible = rightHandActive; });
      if (!anyHandActive) return;

      const hf = APP.headFwd || new THREE.Vector3(0, 0, -1), hp = APP.headPos || new THREE.Vector3(0, 1.5, 0);
      if (Math.hypot(hf.x, hf.z) > 0.25) {
        const targetYaw = Math.atan2(-hf.x, -hf.z);
        if (!armState.yawInit) { armState.bodyYaw = targetYaw; armState.yawInit = true; }
        else { let diff = targetYaw - armState.bodyYaw; while (diff > Math.PI) diff -= Math.PI * 2; while (diff < -Math.PI) diff += Math.PI * 2; armState.bodyYaw += diff * Math.min(1, dt * 6.5); }
      } else if (!armState.yawInit) { armState.bodyYaw = 0; armState.yawInit = true; }

      tmpFwd.set(-Math.sin(armState.bodyYaw), 0, -Math.cos(armState.bodyYaw)).normalize();
      tmpRight.set(Math.cos(armState.bodyYaw), 0, -Math.sin(armState.bodyYaw)).normalize();

      if (armState.hasConnectedTorso) {
        armState.root.rotation.set(0, armState.bodyYaw, 0);
        const rotMid = armState.torsoShoulderLocalMid.clone().multiply(armState.root.scale).applyEuler(armState.root.rotation);
        armState.root.position.set(hp.x, hp.y - 0.21, hp.z).addScaledVector(tmpFwd, -0.04).sub(rotMid);
        armState.root.updateMatrixWorld(true);
      }

      if (leftHandActive) solveArmAndHand(armState.rigs.left, leftSlot, armState.virtualWrist.left, tmpRight, tmpFwd, hp, dt);
      else if (hasLeftRig && !armState.sideMeshes.left.length) hideUntrackedArm(armState.rigs.left, hp, tmpFwd);

      if (rightHandActive) solveArmAndHand(armState.rigs.right, rightSlot, armState.virtualWrist.right, tmpRight, tmpFwd, hp, dt);
      else if (hasRightRig && !armState.sideMeshes.right.length) hideUntrackedArm(armState.rigs.right, hp, tmpFwd);
    } catch (err) {
      if (!armState.loggedErr) { armState.loggedErr = true; console.error('[VR Arms Error]', err); }
    }
  }

  const unsubUpdate = APP.onUpdate ? APP.onUpdate(updateVRArms) : null;
  const api = {
    load: loadRiggedArms, unload: unloadArms,
    setEnabled: (v) => { armState.enabled = !!v; if (!armState.enabled) { releaseCurlGrab('left', false); releaseCurlGrab('right', false); for (const ent of Array.from(armState.squeezedEnts.keys())) releaseSqueezedEntity(ent, false); } },
    isEnabled: () => armState.enabled,
    hasLoadedArms: () => armState.loaded,
    inspect: () => armState.inspectReport,
    update: updateVRArms
  };
  APP.vrArms = api;
  APP._handsCleanup = () => {
    if (typeof unsubUpdate === 'function') unsubUpdate();
    if (palmRingMesh.parent) palmRingMesh.parent.remove(palmRingMesh);
    unloadArms();
  };

  loadRiggedArms().catch(() => {});
  return api;
}

