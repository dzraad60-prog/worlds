// hands.js — Anatomically constrained dual-arm driver (assets/models/arms.glb),
// 1-DOF hinge surface-wrap fingers (never bends backward/sideways),
// solid hand-to-surface stop collision, clean grab/release, & left-palm toolbar summon.
export function initHands(APP) {
  const THREE = APP.THREE;
  if (!THREE || !APP.scene || !APP.gltfLoader) return null;

  if (typeof APP._handsCleanup === 'function') {
    try { APP._handsCleanup(); } catch (_) {}
  }

  // Left-palm HUD summon ring
  const palmRingMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.9,
    depthTest: false
  });
  const palmRingMesh = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.034, 28), palmRingMat);
  palmRingMesh.visible = false;
  palmRingMesh.renderOrder = 998;
  APP.scene.add(palmRingMesh);

  function makeGrabSlot() {
    return {
      ent: null, mode: 'power', relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion(),
      grabTime: 0, releaseFrames: 0, lastReleasedEnt: null, lastReleasedTime: 0, history: []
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
    virtualWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevVirtualWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevWQuat: { left: new THREE.Quaternion(), right: new THREE.Quaternion() },
    virtualInit: { left: false, right: false },
    handVel: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    handDelta: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevRealWrist: { left: new THREE.Vector3(), right: new THREE.Vector3() },
    prevInit: { left: false, right: false },
    fingerAngles: { left: {}, right: {} },
    fingerGuards: { left: [], right: [] },
    curlGrab: { left: makeGrabSlot(), right: makeGrabSlot() }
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

  const _vA = new THREE.Vector3(), _vB = new THREE.Vector3(), _vC = new THREE.Vector3(), _vD = new THREE.Vector3();
  const _invM = new THREE.Matrix4();
  const _hit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), pen: 0, ent: null };
  const _axis = new THREE.Vector3(), _rotQ = new THREE.Quaternion(), _box = new THREE.Box3();

  // ====================================================================
  // 0. SMOOTH FILTERS
  // ====================================================================
  function adaptiveFilterAngle(prevVal, targetVal, dt, minHz = 20, maxHz = 72) {
    if (prevVal === undefined || !Number.isFinite(prevVal)) return targetVal;
    const diff = targetVal - prevVal;
    const speed = Math.abs(diff) / Math.max(0.004, dt);
    const hz = THREE.MathUtils.lerp(minHz, maxHz, THREE.MathUtils.clamp((speed - 0.12) / 3.0, 0, 1));
    return prevVal + diff * (1.0 - Math.exp(-Math.max(0.004, dt) * hz));
  }

  function adaptiveFilterDir(prevDir, targetDir, dt, minHz = 20, maxHz = 75) {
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
  // 1. SIDE & BONE ROLE MAPPER
  // ====================================================================
  function detectSide(name) {
    const s = String(name || '');
    const lW = /left/i.test(s), rW = /right/i.test(s);
    if (lW && !rW) return 'left';
    if (rW && !lW) return 'right';
    const lS = /(^|[_\.\-:\s])l([_\.\-:\s\d]|$)/i.test(s), rS = /(^|[_\.\-:\s])r([_\.\-:\s\d]|$)/i.test(s);
    if (lS && !rS) return 'left';
    if (rS && !lS) return 'right';
    const lC = /[a-z0-9]L([A-Z_\.\-\d]|$)/.test(s), rC = /[a-z0-9]R([A-Z_\.\-\d]|$)/.test(s);
    if (lC && !rC) return 'left';
    if (rC && !lC) return 'right';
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
  // 2. AUTO-SCALE & REST-POSE CALIBRATION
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
      if (span > 0.001 && (span < 0.34 || span > 0.85)) {
        factor = THREE.MathUtils.clamp(0.56 / span, 0.0005, 200.0);
        reason = `armSpan=${span.toFixed(3)} -> ${factor.toFixed(4)}x`;
      }
    }
    if (Math.abs(factor - 1.0) > 0.01) { root.scale.multiplyScalar(factor); root.updateMatrixWorld(true); }
    return reason;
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
    if (rig.clavicle && rig.upperArm && rig.clavLen > 1e-4) {
      const d = wp(rig.upperArm).sub(wp(rig.clavicle)).normalize(), u = safeUpForDir(d, new THREE.Vector3(0, 1, 0));
      rig.cal.clavDirLocal = d.clone().applyQuaternion(wq(rig.clavicle).invert()).normalize();
      rig.cal.clavUpLocal = u.clone().applyQuaternion(wq(rig.clavicle).invert()).normalize();
    }
    if (rig.upperArm && rig.foreArm) {
      const d = wp(rig.foreArm).sub(wp(rig.upperArm)).normalize(), u = safeUpForDir(d, dorsal);
      rig.cal.upperDirLocal = d.clone().applyQuaternion(wq(rig.upperArm).invert()).normalize();
      rig.cal.upperUpLocal = u.clone().applyQuaternion(wq(rig.upperArm).invert()).normalize();
    }
    if (rig.foreArm && rig.hand) {
      const d = wp(rig.hand).sub(wp(rig.foreArm)).normalize(), u = safeUpForDir(d, dorsal);
      rig.cal.foreDirLocal = d.clone().applyQuaternion(wq(rig.foreArm).invert()).normalize();
      rig.cal.foreUpLocal = u.clone().applyQuaternion(wq(rig.foreArm).invert()).normalize();
    }
    if (rig.foreTwist && rig.hand) {
      const d = wp(rig.hand).sub(wp(rig.foreArm || rig.foreTwist)).normalize(), u = safeUpForDir(d, dorsal);
      rig.cal.foreTwistDirLocal = d.clone().applyQuaternion(wq(rig.foreTwist).invert()).normalize();
      rig.cal.foreTwistUpLocal = u.clone().applyQuaternion(wq(rig.foreTwist).invert()).normalize();
    }

    let thumbUpRest = dorsal.clone().multiplyScalar(0.62).addScaledVector(across, 0.78).normalize();
    let thumbDirRest = fwd.clone().multiplyScalar(0.70).addScaledVector(across, 0.65).addScaledVector(dorsal, -0.28).normalize();
    const tBones = rig.fingers.thumb || [];
    if (tBones.length >= 2) {
      const d0 = wp(tBones[1]).sub(wp(tBones[0]));
      if (d0.lengthSq() > 1e-6) {
        d0.normalize(); thumbDirRest.copy(d0);
        if (tBones.length >= 3) {
          const d1 = wp(tBones[2]).sub(wp(tBones[1]));
          if (d1.lengthSq() > 1e-6) {
            d1.normalize();
            const bend = d1.clone().addScaledVector(d0, -d1.dot(d0));
            if (bend.length() > 0.14) {
              const candUp = bend.negate().normalize();
              if (candUp.dot(thumbUpRest) > 0.1) thumbUpRest.copy(candUp);
            }
          }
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
        const defRad = fKey === 'thumb' ? (i === 0 ? 0.011 : (i === 1 ? 0.0098 : 0.009)) : (i <= knk ? 0.0102 : (i === bones.length - 1 ? 0.0086 : 0.0092));
        rig.cal.fingers[fKey].push({
          dirLocal: segVec.clone().applyQuaternion(invQ).normalize(),
          upLocal: upW.clone().applyQuaternion(invQ).normalize(),
          segLen: THREE.MathUtils.clamp(segLen, 0.014, 0.075),
          segRad: defRad
        });
      }
    }
  }

  // ====================================================================
  // 3. O(1) ANALYTIC COLLIDER TESTS
  // ====================================================================
  function getEntityBroadR(ent) {
    const c = ent?.collider, sc = ent?.group?.scale?.x || 1;
    if (c?.kind === 'sphere') return c.radius * sc;
    if (c?.kind === 'box') return c.half.length() * sc;
    if (c?.kind === 'cylinder') return Math.hypot(c.radius, c.halfH) * sc;
    if (c?.kind === 'torus') return (c.majorR + c.tubeR) * sc;
    return 0.16 * sc;
  }

  function getEntityMinY(ent) {
    const c = ent?.collider, sc = ent?.group?.scale?.x || 1;
    if (c?.kind === 'sphere') return ent.group.position.y - c.radius * sc;
    _box.setFromObject(ent.group);
    return _box.isEmpty() ? ent.group.position.y : _box.min.y;
  }

  function testAnalyticContact(probePtW, probeRadius, ent, outHit) {
    const g = ent?.group; if (!g) return false;
    const c = ent.collider, sc = Math.max(0.05, g.scale.x || 1);

    if (!c || c.kind === 'sphere') {
      const r = (c ? c.radius : 0.10) * sc;
      _vA.subVectors(probePtW, g.position);
      const d = _vA.length(), need = r + probeRadius;
      if (d >= need) return false;
      if (d > 1e-6) outHit.normal.copy(_vA).divideScalar(d); else outHit.normal.set(0, 1, 0);
      outHit.point.copy(g.position).addScaledVector(outHit.normal, r);
      outHit.pen = need - d;
      return true;
    }

    _invM.copy(g.matrixWorld).invert();
    _vA.copy(probePtW).applyMatrix4(_invM);
    const prLocal = probeRadius / sc;

    if (c.kind === 'box') {
      const h = c.half;
      const dx = Math.abs(_vA.x) - h.x, dy = Math.abs(_vA.y) - h.y, dz = Math.abs(_vA.z) - h.z;
      const ox = Math.max(dx, 0), oy = Math.max(dy, 0), oz = Math.max(dz, 0);
      const outD = Math.hypot(ox, oy, oz), sdf = outD + Math.min(Math.max(dx, dy, dz), 0);
      if (sdf >= prLocal) return false;
      if (outD > 1e-6) _vB.set(Math.sign(_vA.x) * ox, Math.sign(_vA.y) * oy, Math.sign(_vA.z) * oz).divideScalar(outD);
      else if (dx >= dy && dx >= dz) _vB.set(_vA.x >= 0 ? 1 : -1, 0, 0);
      else if (dy >= dx && dy >= dz) _vB.set(0, _vA.y >= 0 ? 1 : -1, 0);
      else _vB.set(0, 0, _vA.z >= 0 ? 1 : -1);
      _vC.copy(_vA).addScaledVector(_vB, -sdf);
      outHit.point.copy(_vC).applyMatrix4(g.matrixWorld);
      outHit.normal.copy(_vB).transformDirection(g.matrixWorld).normalize();
      outHit.pen = (prLocal - sdf) * sc;
      return true;
    }

    if (c.kind === 'cylinder') {
      const rXZ = Math.hypot(_vA.x, _vA.z), dx = rXZ - c.radius, dy = Math.abs(_vA.y) - c.halfH;
      const ox = Math.max(dx, 0), oy = Math.max(dy, 0), outD = Math.hypot(ox, oy);
      const sdf = outD + Math.min(Math.max(dx, dy), 0);
      if (sdf >= prLocal) return false;
      if (outD > 1e-6) { const nxz = rXZ > 1e-6 ? ox / rXZ : 0; _vB.set(_vA.x * nxz, Math.sign(_vA.y) * oy, _vA.z * nxz).normalize(); }
      else if (dx > dy) { if (rXZ > 1e-6) _vB.set(_vA.x / rXZ, 0, _vA.z / rXZ); else _vB.set(1, 0, 0); }
      else _vB.set(0, _vA.y >= 0 ? 1 : -1, 0);
      _vC.copy(_vA).addScaledVector(_vB, -sdf);
      outHit.point.copy(_vC).applyMatrix4(g.matrixWorld);
      outHit.normal.copy(_vB).transformDirection(g.matrixWorld).normalize();
      outHit.pen = (prLocal - sdf) * sc;
      return true;
    }

    if (c.kind === 'torus') {
      const rXY = Math.hypot(_vA.x, _vA.y), qx = rXY - c.majorR, qy = _vA.z;
      const dist = Math.hypot(qx, qy), sdf = dist - c.tubeR;
      if (sdf >= prLocal) return false;
      const rx = rXY > 1e-6 ? _vA.x / rXY : 1, ry = rXY > 1e-6 ? _vA.y / rXY : 0;
      const nR = dist > 1e-6 ? qx / dist : 1, nZ = dist > 1e-6 ? qy / dist : 0;
      _vB.set(rx * nR, ry * nR, nZ).normalize();
      _vC.copy(_vA).addScaledVector(_vB, -sdf);
      outHit.point.copy(_vC).applyMatrix4(g.matrixWorld);
      outHit.normal.copy(_vB).transformDirection(g.matrixWorld).normalize();
      outHit.pen = (prLocal - sdf) * sc;
      return true;
    }
    return false;
  }

  // ====================================================================
  // 4. TRACKING WATCHDOG & LEFT-PALM TOOLBAR SUMMON CIRCLE
  // ====================================================================
  function isHandActivelyTracked(side, slot) {
    const xrHand = slot?.xrHand;
    if (!armState.enabled || !slot?.active || !slot?.isHand || !xrHand) {
      armState.trackWatch[side].lostFrames++;
      armState.smoothRaw[side].init = false;
      armState.smoothCurl[side].init = false;
      return false;
    }
    const jW = xrHand.joints?.['wrist'], jI = xrHand.joints?.['index-finger-tip'], jT = xrHand.joints?.['thumb-tip'];
    if (!jW?.visible || !jI?.visible || !jT?.visible) {
      armState.trackWatch[side].lostFrames++;
      if (armState.trackWatch[side].lostFrames > 2) { armState.smoothRaw[side].init = false; armState.smoothCurl[side].init = false; }
      return false;
    }
    jW.getWorldPosition(_vA); jW.getWorldQuaternion(_rotQ);
    if (!Number.isFinite(_vA.x) || !Number.isFinite(_vA.y)) { armState.trackWatch[side].lostFrames++; return false; }
    const w = armState.trackWatch[side];
    if (_vA.distanceToSquared(w.lastPos) < 1e-10 && (1.0 - Math.abs(_rotQ.dot(w.lastQuat))) < 1e-9) w.staleFrames++;
    else w.staleFrames = 0;
    w.lastPos.copy(_vA); w.lastQuat.copy(_rotQ);
    if (w.staleFrames > 5) { w.lostFrames++; return false; }
    w.lostFrames = 0;
    return true;
  }

  function updateFilteredWristPose(side, xrHand, dt, outPos, outQuat) {
    xrHand.joints['wrist'].getWorldPosition(outPos);
    xrHand.joints['wrist'].getWorldQuaternion(outQuat);
    const sr = armState.smoothRaw[side];
    if (!sr.init) { sr.pos.copy(outPos); sr.quat.copy(outQuat); sr.init = true; return; }
    const speed = sr.pos.distanceTo(outPos) / Math.max(0.004, dt);
    const angSpeed = sr.quat.angleTo(outQuat) / Math.max(0.004, dt);
    const posHz = THREE.MathUtils.lerp(24, 95, THREE.MathUtils.clamp((speed - 0.012) / 0.22, 0, 1));
    const rotHz = THREE.MathUtils.lerp(22, 92, THREE.MathUtils.clamp((angSpeed - 0.16) / 2.4, 0, 1));
    sr.pos.lerp(outPos, 1.0 - Math.exp(-Math.max(0.004, dt) * posHz));
    sr.quat.slerp(outQuat, 1.0 - Math.exp(-Math.max(0.004, dt) * rotHz));
    outPos.copy(sr.pos); outQuat.copy(sr.quat);
  }

  let palmTapWasNear = false, lastPalmTapMs = 0;
  function checkLeftPalmSummon(leftSlot, leftPose) {
    if (!leftPose || !APP.headPos || armState.curlGrab.left.ent) {
      palmRingMesh.visible = false; palmTapWasNear = false; return;
    }
    const jW = leftSlot?.xrHand?.joints?.['wrist'];
    const jI = leftSlot?.xrHand?.joints?.['index-finger-metacarpal'];
    const jP = leftSlot?.xrHand?.joints?.['pinky-finger-metacarpal'];
    if (jW?.visible && jI?.visible && jP?.visible) {
      jW.getWorldPosition(_vA); jI.getWorldPosition(_vB); jP.getWorldPosition(_vC);
      _vB.sub(_vA); _vC.sub(_vA); _vD.crossVectors(_vB, _vC);
      if (_vD.lengthSq() > 1e-6) _vD.normalize(); else _vD.copy(leftPose.palmDown);
    } else _vD.copy(leftPose.palmDown);

    _vA.subVectors(APP.headPos, leftPose.palmCenter);
    const dist = _vA.length();
    if (dist < 0.14 || dist > 0.95) { palmRingMesh.visible = false; palmTapWasNear = false; return; }
    _vA.divideScalar(dist);

    const facingHead = Math.abs(_vD.dot(_vA)) > 0.42 || leftPose.palmDown.dot(_vA) > 0.42;
    const handOpen = leftPose.curl < 0.30 && leftPose.thumbIndexDist > 0.036;
    if (!(facingHead && handOpen)) { palmRingMesh.visible = false; palmTapWasNear = false; return; }

    palmRingMesh.visible = true;
    palmRingMesh.position.copy(leftPose.palmCenter).addScaledVector(_vA, 0.028);
    palmRingMesh.lookAt(APP.headPos);

    const rIdx = APP.hands?.right?.xrHand?.joints?.['index-finger-tip'];
    let tapNear = false;
    if (rIdx?.visible) { rIdx.getWorldPosition(_vB); tapNear = _vB.distanceTo(palmRingMesh.position) < 0.048; }
    palmRingMat.color.setHex(tapNear ? 0x22c55e : 0x38bdf8);
    palmRingMesh.scale.setScalar(tapNear ? 1.18 : 1.0);

    const now = performance.now();
    if (tapNear && !palmTapWasNear && now - lastPalmTapMs > 650) {
      lastPalmTapMs = now;
      APP.toolbar?.toggle?.();
    }
    palmTapWasNear = tapNear;
  }

  function computeAngleCurl(xrHand, wristPos, wristQuat) {
    const palmFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQuat);
    const palmDown = new THREE.Vector3(0, -1, 0).applyQuaternion(wristQuat);
    const palmCenter = wristPos.clone().addScaledVector(palmFwd, 0.062).addScaledVector(palmDown, 0.015);
    let sum = 0, cnt = 0;
    for (const fName of ['index', 'middle', 'ring']) {
      const jm = xrHand.joints?.[fName + '-finger-metacarpal'] || xrHand.joints?.['wrist'];
      const jp = xrHand.joints?.[fName + '-finger-phalanx-proximal'];
      const jt = xrHand.joints?.[fName + '-finger-tip'];
      if (!jm?.visible || !jp?.visible || !jt?.visible) continue;
      jm.getWorldPosition(_vA); jp.getWorldPosition(_vB); jt.getWorldPosition(_vC);
      _vD.subVectors(_vB, _vA).normalize(); _vC.sub(_vB).normalize();
      sum += THREE.MathUtils.clamp((0.86 - _vD.dot(_vC)) / 1.12, 0, 1); cnt++;
    }
    let thumbIndexDist = 1.0;
    const jT = xrHand.joints?.['thumb-tip'], jI = xrHand.joints?.['index-finger-tip'];
    if (jT?.visible && jI?.visible) { jT.getWorldPosition(_vA); jI.getWorldPosition(_vB); thumbIndexDist = _vA.distanceTo(_vB); }
    return { curl: cnt ? sum / cnt : 0, thumbIndexDist, palmCenter, palmFwd, palmDown };
  }

  // ====================================================================
  // 5. LIGHTWEIGHT PHYSICS (GRAVITY, BOUNCE, SPIN, THROW)
  // ====================================================================
  function stepEntityPhysics(dt) {
    const ents = APP.entities || [];
    for (let i = 0; i < ents.length; i++) {
      const ent = ents[i];
      if (!ent?.group?.parent || ent.isHeld || !ent.physics || ent.floatingUntilGrab) continue;
      const vel = ent.physics.vel, angVel = ent.physics.angVel;
      if (ent.physics.gravity && APP.gravityEnabled !== false) vel.y -= 9.81 * dt;
      if (vel.lengthSq() > 1e-7) { ent.group.position.addScaledVector(vel, dt); vel.multiplyScalar(Math.exp(-dt * 0.35)); }
      if (angVel.lengthSq() > 0.0004) {
        const sp = angVel.length(); _axis.copy(angVel).divideScalar(sp);
        _rotQ.setFromAxisAngle(_axis, sp * dt); ent.group.quaternion.premultiply(_rotQ).normalize();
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

  function applyThrowVelocityFromHistory(ent, history) {
    if (!ent?.physics || !history || history.length < 2) return;
    const now = performance.now(), recent = history.filter((h) => now - h.t < 110);
    const pts = recent.length >= 2 ? recent : history.slice(-2);
    const first = pts[0], last = pts[pts.length - 1];
    const dtSeg = Math.max(0.014, (last.t - first.t) * 0.001);
    const v = last.p.clone().sub(first.p).divideScalar(dtSeg);
    if (v.length() > 12.0) v.setLength(12.0);
    ent.physics.vel.copy(v);

    const dq = last.q.clone().multiply(first.q.clone().invert());
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const angle = 2 * Math.acos(THREE.MathUtils.clamp(dq.w, -1, 1));
    if (angle > 0.015) {
      const s = Math.sqrt(Math.max(1e-8, 1 - dq.w * dq.w));
      ent.physics.angVel.set(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(Math.min(10, angle / dtSeg));
    }
  }

  function releaseCurlGrab(side, withThrow = true) {
    const g = armState.curlGrab[side], ent = g.ent;
    if (!ent) return;
    g.ent = null; g.releaseFrames = 0; g.lastReleasedEnt = ent; g.lastReleasedTime = performance.now();
    ent.isHeld = false; ent.heldBy = null; wakeEntityPhysics(ent);
    if (withThrow) applyThrowVelocityFromHistory(ent, g.history);
    g.history.length = 0;
  }

  // ====================================================================
  // 6. DRAG-TO-REPOSITION MODE FOR SELECTED SPZ / VSPLAT / GLB
  // ====================================================================
  function stepSelectedSceneDrag(leftSlot, rightSlot, leftTracked, rightTracked) {
    const importer = APP.importer;
    const sel = importer?.moveSelectedMode ? importer.getSelectedItem() : null;
    if (!sel?.object) { sceneDrag.active = false; return false; }

    if (sceneDrag.active) {
      const slot = sceneDrag.side === 'left' ? leftSlot : rightSlot;
      let stillDown = false;
      const anchor = new THREE.Vector3();
      if (!slot?.active) stillDown = false;
      else if (sceneDrag.isHand && slot.xrHand) {
        const jT = slot.xrHand.joints?.['thumb-tip'], jI = slot.xrHand.joints?.['index-finger-tip'];
        if (jT?.visible && jI?.visible) {
          jT.getWorldPosition(_vA); jI.getWorldPosition(_vB);
          anchor.copy(_vA).add(_vB).multiplyScalar(0.5);
          stillDown = _vA.distanceTo(_vB) < 0.048 || !!slot.pinching;
        }
      } else { anchor.copy(slot.pos); stillDown = !!(slot.gripping || slot.pinching); }

      if (!stillDown || sceneDrag.itemId !== sel.id) { sceneDrag.active = false; return false; }
      sel.object.position.copy(sceneDrag.startObjPos).add(_vC.subVectors(anchor, sceneDrag.startAnchor));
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
          jT.getWorldPosition(_vA); jI.getWorldPosition(_vB);
          if (_vA.distanceTo(_vB) < 0.032) { trigger = true; anchor.copy(_vA).add(_vB).multiplyScalar(0.5); }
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

  // ====================================================================
  // 7. CONTROLLER GRAB & BUMP PHYSICS
  // ====================================================================
  function stepControllerPhysics(leftSlot, rightSlot) {
    const ents = APP.entities || [], now = performance.now();
    for (const [side, slot] of [['left', leftSlot], ['right', rightSlot]]) {
      const isCtrl = !!(slot?.active && slot.isController && !slot.isHand), cg = ctrlGrab[side];
      if (!isCtrl) {
        if (cg.ent) { cg.ent.isHeld = false; cg.ent.heldBy = null; wakeEntityPhysics(cg.ent); cg.ent = null; cg.history.length = 0; }
        continue;
      }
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
        for (let i = 0; i < ents.length; i++) {
          const e = ents[i]; if (e.isHeld || !e.group?.parent) continue;
          const d = slot.pos.distanceTo(e.group.position);
          if (d < Math.max(bestD, getEntityBroadR(e) + 0.08)) { bestD = d; pick = e; }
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
      for (let i = 0; i < ents.length; i++) {
        const e = ents[i]; if (e.isHeld || !e.group?.parent) continue;
        if (testAnalyticContact(slot.pos, 0.05, e, _hit)) {
          wakeEntityPhysics(e);
          e.group.position.addScaledVector(_hit.normal, -_hit.pen * 0.85);
          e.physics.vel.addScaledVector(_hit.normal, -Math.max(0.25, -slot.vel.dot(_hit.normal)));
          if (now - controllerHapticCooldown[side] > 100) {
            controllerHapticCooldown[side] = now;
            try { slot.gamepad?.hapticActuators?.[0]?.pulse(0.2, 16); } catch (_) {}
          }
        }
      }
    }
  }

  // ====================================================================
  // 8. SOLID HAND-TO-SURFACE STOP COLLISION & GRAB/RELEASE
  // ====================================================================
  function buildPalmProbes(qW, guards) {
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(qW);
    const d = new THREE.Vector3(0, -1, 0).applyQuaternion(qW);
    const s = new THREE.Vector3(1, 0, 0).applyQuaternion(qW);
    const probes = [
      { off: new THREE.Vector3(0, 0, 0), r: 0.024 },
      { off: f.clone().multiplyScalar(0.048).addScaledVector(d, 0.008), r: 0.024 },
      { off: f.clone().multiplyScalar(0.045).addScaledVector(s, 0.028).addScaledVector(d, 0.006), r: 0.018 },
      { off: f.clone().multiplyScalar(0.045).addScaledVector(s, -0.028).addScaledVector(d, 0.006), r: 0.018 },
      { off: f.clone().multiplyScalar(0.078), r: 0.017 },
      { off: f.clone().multiplyScalar(0.074).addScaledVector(s, 0.026).addScaledVector(d, 0.005), r: 0.015 },
      { off: f.clone().multiplyScalar(0.074).addScaledVector(s, -0.026).addScaledVector(d, 0.005), r: 0.015 }
    ];
    if (guards?.length) {
      for (let i = 0; i < guards.length; i++) probes.push({ off: guards[i].localOffset.clone().applyQuaternion(qW), r: guards[i].r });
    }
    return probes;
  }

  function stepPhysicsHands(leftActive, rightActive, leftSlot, rightSlot, dt) {
    if (!armState.enabled) { releaseCurlGrab('left', false); releaseCurlGrab('right', false); }
    const ents = APP.entities || [], realPose = {};

    for (const [side, active, slot] of [['left', leftActive, leftSlot], ['right', rightActive, rightSlot]]) {
      if (!active) {
        if (armState.curlGrab[side].ent && armState.trackWatch[side].lostFrames > 2) releaseCurlGrab(side, false);
        armState.prevInit[side] = false; armState.virtualInit[side] = false;
        armState.fingerGuards[side].length = 0; armState.handDelta[side].set(0, 0, 0);
        if (armState.rigs[side]) armState.rigs[side].hasPrevForeRoll = false;
        continue;
      }

      const wPos = new THREE.Vector3(), wQuat = new THREE.Quaternion();
      updateFilteredWristPose(side, slot.xrHand, dt, wPos, wQuat);
      if (!armState.prevInit[side]) { armState.prevRealWrist[side].copy(wPos); armState.handVel[side].set(0, 0, 0); armState.prevInit[side] = true; }
      else {
        armState.handDelta[side].subVectors(wPos, armState.prevRealWrist[side]);
        armState.handVel[side].copy(armState.handDelta[side]).divideScalar(Math.max(0.005, dt));
        if (armState.handVel[side].lengthSq() > 144) armState.handVel[side].setLength(12);
        armState.prevRealWrist[side].copy(wPos);
      }
      if (!armState.virtualInit[side]) { armState.virtualWrist[side].copy(wPos); armState.prevVirtualWrist[side].copy(wPos); armState.prevWQuat[side].copy(wQuat); armState.virtualInit[side] = true; }
      else armState.prevVirtualWrist[side].copy(armState.virtualWrist[side]);

      const raw = computeAngleCurl(slot.xrHand, armState.virtualWrist[side], wQuat), sc = armState.smoothCurl[side];
      if (!sc.init) { sc.curl = raw.curl; sc.thumbIndexDist = raw.thumbIndexDist; sc.init = true; }
      else {
        const aC = 1.0 - Math.exp(-Math.max(0.004, dt) * 28.0);
        sc.curl += (raw.curl - sc.curl) * aC; sc.thumbIndexDist += (raw.thumbIndexDist - sc.thumbIndexDist) * aC;
      }
      realPose[side] = { xrHand: slot.xrHand, wPos, wQuat, vWrist: armState.virtualWrist[side], palmCenter: raw.palmCenter, palmFwd: raw.palmFwd, palmDown: raw.palmDown, curl: sc.curl, thumbIndexDist: sc.thumbIndexDist };
    }

    checkLeftPalmSummon(leftSlot, realPose.left);

    const now = performance.now();
    // 1) Active grabs
    for (const side of ['left', 'right']) {
      const g = armState.curlGrab[side], rp = realPose[side];
      if (!g.ent) continue;
      if (!rp || !g.ent.group?.parent || !ents.includes(g.ent)) { releaseCurlGrab(side, false); continue; }
      const slot = side === 'left' ? leftSlot : rightSlot;
      const wantRelease = g.mode === 'pinch'
        ? (rp.thumbIndexDist > 0.048 || (!slot.pinching && rp.thumbIndexDist > 0.043))
        : (rp.curl < 0.25);
      if (wantRelease) { g.releaseFrames++; if (g.releaseFrames >= 2) { releaseCurlGrab(side, true); continue; } }
      else g.releaseFrames = 0;

      rp.vWrist.copy(rp.wPos);
      g.ent.physics.gravity = false; g.ent.physics.vel.set(0, 0, 0); g.ent.physics.angVel.set(0, 0, 0);
      g.ent.group.position.copy(g.relPos).applyQuaternion(rp.wQuat).add(rp.vWrist);
      g.ent.group.quaternion.copy(rp.wQuat).multiply(g.relQuat).normalize();
      g.ent.group.updateMatrixWorld(true);
      g.history.push({ p: g.ent.group.position.clone(), q: g.ent.group.quaternion.clone(), t: now });
      if (g.history.length > 8) g.history.shift();
    }

    // 2) Free hands: 3-iteration solid stop collision against all nearby object surfaces
    for (const side of ['left', 'right']) {
      const rp = realPose[side];
      if (!rp || armState.curlGrab[side].ent) continue;
      rp.vWrist.copy(rp.wPos);
      const closing = rp.curl > 0.22 || rp.thumbIndexDist < 0.045;
      const probes = buildPalmProbes(rp.wQuat, armState.fingerGuards[side]);
      const pW = new THREE.Vector3();

      for (let iter = 0; iter < 3; iter++) {
        for (let ei = 0; ei < ents.length; ei++) {
          const ent = ents[ei]; if (ent.isHeld || !ent.group?.parent) continue;
          if (rp.vWrist.distanceToSquared(ent.group.position) > (getEntityBroadR(ent) + 0.22) ** 2) continue;

          for (let pi = 0; pi < probes.length; pi++) {
            pW.copy(rp.vWrist).add(probes[pi].off);
            if (testAnalyticContact(pW, probes[pi].r, ent, _hit)) {
              if (closing) {
                // Stop hand firmly on the object surface while closing to grab!
                rp.vWrist.addScaledVector(_hit.normal, _hit.pen + 0.001);
              } else {
                // Open hand stops solidly on surface and nudges object realistically
                rp.vWrist.addScaledVector(_hit.normal, _hit.pen * 0.65 + 0.001);
                if (iter === 0) {
                  wakeEntityPhysics(ent);
                  ent.group.position.addScaledVector(_hit.normal, -_hit.pen * 0.35);
                  const vInto = -armState.handVel[side].dot(_hit.normal);
                  if (vInto > 0.08) ent.physics.vel.addScaledVector(_hit.normal, -Math.min(4.0, vInto * 0.6));
                }
              }
            }
          }
        }
      }

      // Tether prevents visual hand from drifting weirdly far from tracked wrist
      _vA.subVectors(rp.vWrist, rp.wPos);
      if (_vA.lengthSq() > 0.16 * 0.16) rp.vWrist.copy(rp.wPos).add(_vA.setLength(0.16));
      rp.palmCenter.copy(rp.vWrist).addScaledVector(rp.palmFwd, 0.062).addScaledVector(rp.palmDown, 0.015);
    }

    // 3) Initiate new clean grab
    if (!APP.importer?.moveSelectedMode) {
      for (const side of ['left', 'right']) {
        const rp = realPose[side]; if (!rp || armState.curlGrab[side].ent) continue;
        const g = armState.curlGrab[side], slot = side === 'left' ? leftSlot : rightSlot;
        const isPinch = !!slot.pinching || rp.thumbIndexDist < 0.032, isFist = rp.curl > 0.34;
        if (!isPinch && !isFist) continue;

        const jT = rp.xrHand.joints?.['thumb-tip'], jI = rp.xrHand.joints?.['index-finger-tip'];
        const shift = _vD.subVectors(rp.vWrist, rp.wPos);
        let tPos = null, iPos = null;
        if (jT?.visible) { tPos = new THREE.Vector3(); jT.getWorldPosition(tPos); tPos.add(shift); }
        if (jI?.visible) { iPos = new THREE.Vector3(); jI.getWorldPosition(iPos); iPos.add(shift); }

        for (let ei = 0; ei < ents.length; ei++) {
          const ent = ents[ei]; if (ent.isHeld || !ent.group?.parent) continue;
          if (g.lastReleasedEnt === ent && now - g.lastReleasedTime < 650) continue;
          if (rp.palmCenter.distanceTo(ent.group.position) > getEntityBroadR(ent) + 0.14) continue;

          let grabbed = false, mode = 'power';
          if (isPinch && tPos && iPos) {
            const mid = _vA.copy(tPos).add(iPos).multiplyScalar(0.5);
            if (testAnalyticContact(mid, 0.036, ent, _hit) || (testAnalyticContact(tPos, 0.028, ent, _hit) && testAnalyticContact(iPos, 0.028, ent, _hit))) {
              grabbed = true; mode = 'pinch';
            }
          }
          if (!grabbed && isFist && testAnalyticContact(rp.palmCenter, 0.055, ent, _hit)) { grabbed = true; mode = 'power'; }

          if (grabbed) {
            g.ent = ent; g.mode = mode; g.grabTime = now; g.releaseFrames = 0;
            ent.isHeld = true; ent.heldBy = 'vr_arm_' + side; ent.floatingUntilGrab = false;
            ent.physics.gravity = false; ent.physics.vel.set(0, 0, 0); ent.physics.angVel.set(0, 0, 0);
            const invWQ = rp.wQuat.clone().invert();
            g.relPos.copy(ent.group.position).sub(rp.vWrist).applyQuaternion(invWQ);
            g.relQuat.copy(invWQ).multiply(ent.group.quaternion);
            g.history = [{ p: ent.group.position.clone(), q: ent.group.quaternion.clone(), t: now }];
            break;
          }
        }
      }
    }

    for (const side of ['left', 'right']) {
      if (realPose[side]) { armState.prevWQuat[side].copy(realPose[side].wQuat); armState.prevVirtualWrist[side].copy(realPose[side].vWrist); }
    }
  }

  // ====================================================================
  // 9. ANCHORED 2-BONE IK + STRICT 1-DOF HINGE FINGER SOLVER
  // ====================================================================
  const tmpP = new THREE.Vector3(), tmpParentQ = new THREE.Quaternion(), tmpTargetQ = new THREE.Quaternion();
  const tmpDir = new THREE.Vector3(), tmpPole = new THREE.Vector3(), tmpRight = new THREE.Vector3();
  const tmpFwd = new THREE.Vector3(), tmpShoulder = new THREE.Vector3(), tmpElbow = new THREE.Vector3();
  const tmpWrist = new THREE.Vector3(), tmpJPosA = new THREE.Vector3(), tmpJPosB = new THREE.Vector3();

  function setBoneWorldQuat(bone, targetWorldQ) {
    if (!bone?.parent) return;
    bone.parent.updateMatrixWorld(true); bone.parent.getWorldQuaternion(tmpParentQ);
    bone.quaternion.copy(tmpParentQ.invert().multiply(targetWorldQ)); bone.updateMatrix(); bone.updateMatrixWorld(true);
  }
  function computeAimWorldQuat(localDir, localUp, targetDirW, targetUpW) {
    const lF = localDir.clone().normalize(), lR = new THREE.Vector3().crossVectors(localUp, lF);
    if (lR.lengthSq() < 1e-6) lR.set(1, 0, 0); lR.normalize();
    const lU = new THREE.Vector3().crossVectors(lF, lR).normalize();
    const wF = targetDirW.clone().normalize(), wR = new THREE.Vector3().crossVectors(targetUpW, wF);
    if (wR.lengthSq() < 1e-6) wR.crossVectors(Math.abs(wF.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1), wF);
    wR.normalize();
    const wU = new THREE.Vector3().crossVectors(wF, wR).normalize();
    return makeBasisQuat(wR, wU, wF).multiply(makeBasisQuat(lR, lU, lF).invert());
  }
  function aimBone(bone, localDir, localUp, targetDirW, targetUpW) {
    if (bone && localDir && localUp) setBoneWorldQuat(bone, computeAimWorldQuat(localDir, localUp, targetDirW, targetUpW));
  }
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

  function placeArmBones(rig, wristQuat, targetWristW, bodyRight, bodyFwd, headPos) {
    tmpWrist.copy(targetWristW);
    const sideSign = rig.side === 'left' ? -1 : 1;
    const wristDorsal = new THREE.Vector3(0, 1, 0).applyQuaternion(wristQuat).normalize();
    const wristFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQuat).normalize();

    if (rig.upperArm) rig.upperArm.scale.copy(rig.restUpperScale);
    if (rig.foreArm) rig.foreArm.scale.copy(rig.restForeScale);
    if (rig.hand) rig.hand.scale.copy(rig.restHandScale);

    // Firmly anchor shoulder behind/beside head — NEVER pull shoulder forward in front of face!
    tmpShoulder.copy(headPos)
      .addScaledVector(bodyRight, sideSign * 0.19)
      .addScaledVector(bodyFwd, -0.06);
    tmpShoulder.y -= 0.22;

    if (rig.upperArm && rig.foreArm) {
      const L1 = rig.upperLen, L2 = rig.foreLen;
      if (!armState.hasConnectedTorso) {
        if (rig.clavicle?.parent && rig.clavLen > 0.015 && rig.cal.clavDirLocal) {
          const sternum = headPos.clone().addScaledVector(bodyRight, sideSign * 0.045).addScaledVector(bodyFwd, -0.06);
          sternum.y -= 0.22;
          const clavDirW = tmpShoulder.clone().sub(sternum).normalize();
          aimBone(rig.clavicle, rig.cal.clavDirLocal, rig.cal.clavUpLocal, clavDirW, new THREE.Vector3(0, 1, 0));
          rig.clavicle.parent.updateMatrixWorld(true);
          tmpP.copy(tmpShoulder).addScaledVector(clavDirW, -rig.clavLen);
          rig.clavicle.parent.worldToLocal(tmpP); rig.clavicle.position.copy(tmpP);
          rig.upperArm.position.copy(rig.restUpperPosLocal);
          rig.clavicle.updateMatrixWorld(true);
        } else if (rig.upperArm.parent) {
          rig.upperArm.parent.updateMatrixWorld(true);
          tmpP.copy(tmpShoulder); rig.upperArm.parent.worldToLocal(tmpP);
          rig.upperArm.position.copy(tmpP); rig.upperArm.updateMatrixWorld(true);
        }
      }

      rig.upperArm.getWorldPosition(tmpShoulder);
      tmpDir.subVectors(tmpWrist, tmpShoulder);
      const rawDist = tmpDir.length();
      const dist = THREE.MathUtils.clamp(rawDist, Math.max(0.06, Math.abs(L1 - L2) + 0.02), (L1 + L2) * 0.992);
      if (rawDist > 1e-4) tmpDir.divideScalar(rawDist); else tmpDir.set(0, -1, 0);

      tmpPole.set(0, -0.78, 0).addScaledVector(bodyFwd, -0.45).addScaledVector(bodyRight, sideSign * 0.42).normalize();
      const bendAxis = tmpPole.clone().addScaledVector(tmpDir, -tmpPole.dot(tmpDir));
      if (bendAxis.lengthSq() < 1e-5) bendAxis.set(sideSign, -1, 0);
      bendAxis.normalize();

      const cosA = THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
      tmpElbow.copy(tmpShoulder).addScaledVector(tmpDir, L1 * cosA).addScaledVector(bendAxis, L1 * Math.sqrt(Math.max(0, 1 - cosA * cosA)));

      const upperDirW = tmpElbow.clone().sub(tmpShoulder).normalize();
      const foreDirW = tmpWrist.clone().sub(tmpElbow).normalize();
      const elbowLateral = new THREE.Vector3().crossVectors(tmpDir, bendAxis.clone().negate()).normalize();
      const refUpperUp = new THREE.Vector3().crossVectors(elbowLateral, upperDirW).normalize();
      const refForeUp = new THREE.Vector3().crossVectors(elbowLateral, foreDirW).normalize();

      const foreDorsalTarget = wristFwd.dot(foreDirW) > -0.92
        ? wristDorsal.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(wristFwd, foreDirW)).normalize()
        : refForeUp.clone();

      let rawRoll = signedAngleAround(refForeUp, foreDorsalTarget, foreDirW);
      if (rig.hasPrevForeRoll) {
        let dR = rawRoll - rig.prevForeRoll;
        while (dR > Math.PI) dR -= Math.PI * 2; while (dR < -Math.PI) dR += Math.PI * 2;
        rawRoll = rig.prevForeRoll + dR;
      }
      const safeRoll = THREE.MathUtils.clamp(rawRoll, rig.side === 'right' ? -2.2 : -3.4, rig.side === 'right' ? 3.4 : 2.2);
      rig.prevForeRoll = safeRoll; rig.hasPrevForeRoll = true;

      aimBone(rig.upperArm, rig.cal.upperDirLocal, rig.cal.upperUpLocal, upperDirW, refUpperUp.clone().applyAxisAngle(upperDirW, safeRoll * 0.08).normalize());
      if (rig.foreTwist && rig.cal.foreTwistDirLocal) {
        aimBone(rig.foreArm, rig.cal.foreDirLocal, rig.cal.foreUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.25).normalize());
        aimBone(rig.foreTwist, rig.cal.foreTwistDirLocal, rig.cal.foreTwistUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.92).normalize());
      } else {
        aimBone(rig.foreArm, rig.cal.foreDirLocal, rig.cal.foreUpLocal, foreDirW, refForeUp.clone().applyAxisAngle(foreDirW, safeRoll * 0.80).normalize());
      }
    }

    if (rig.hand && rig.cal.handOffset) {
      tmpTargetQ.copy(wristQuat).multiply(rig.cal.handOffset);
      setBoneWorldQuat(rig.hand, tmpTargetQ);
    }
    armState.root.updateMatrixWorld(true);
  }

  // Strict 1-DOF hinge collision solver: ONLY curls within [minBack, maxFwd] around hingeAxis!
  const _segPt = new THREE.Vector3(), _tryDir = new THREE.Vector3(), _qHinge = new THREE.Quaternion();
  function segmentCollides(pStart, dir, segLen, rad, nearbyEnts, outHit) {
    let worstPen = 0;
    const wPt = new THREE.Vector3(), wN = new THREE.Vector3();
    for (const frac of [0.38, 0.68, 1.0]) {
      _segPt.copy(pStart).addScaledVector(dir, segLen * frac);
      for (let i = 0; i < nearbyEnts.length; i++) {
        if (testAnalyticContact(_segPt, rad, nearbyEnts[i], outHit) && outHit.pen > worstPen) {
          worstPen = outHit.pen; wPt.copy(outHit.point); wN.copy(outHit.normal);
        }
      }
    }
    if (worstPen > 0) { outHit.pen = worstPen; outHit.point.copy(wPt); outHit.normal.copy(wN); return true; }
    return false;
  }

  function solveFingerHingeAngle(pStart, prevDir, hingeAxis, segLen, segRad, minBack, maxFwd, rawAng, prevAng, nearbyEnts, dt) {
    const clampedRaw = THREE.MathUtils.clamp(rawAng, minBack, maxFwd);
    if (!nearbyEnts.length) {
      return { ang: adaptiveFilterAngle(prevAng, clampedRaw, dt, 22, 72), pen: 0, normal: null };
    }

    const testA = (a) => {
      _qHinge.setFromAxisAngle(hingeAxis, a);
      _tryDir.copy(prevDir).applyQuaternion(_qHinge).normalize();
      return segmentCollides(pStart, _tryDir, segLen, segRad, nearbyEnts, _hit);
    };

    // If even straight finger (minBack) collides, DO NOT bend backward — signal wrist push-out!
    if (testA(minBack)) {
      return { ang: minBack, pen: _hit.pen, normal: _hit.normal.clone() };
    }

    // Fast path: raw angle doesn't hit anything
    if (!testA(clampedRaw)) {
      return { ang: adaptiveFilterAngle(prevAng, clampedRaw, dt, 22, 72), pen: 0, normal: null };
    }

    // Binary search exact outer surface curl angle in [minBack, clampedRaw]
    let lo = minBack, hi = clampedRaw;
    for (let it = 0; it < 7; it++) {
      const mid = (lo + hi) * 0.5;
      if (testA(mid)) hi = mid;
      else lo = mid;
    }
    return { ang: lo, pen: 0, normal: null };
  }

  function solveArmAndHand(rig, slot, targetWristW, bodyRight, bodyFwd, headPos, dt) {
    const xrHand = slot.xrHand, jWrist = xrHand?.joints?.['wrist'];
    if (!rig || !jWrist?.visible) return;
    const wristQ = armState.smoothRaw[rig.side].init ? armState.smoothRaw[rig.side].quat.clone() : jWrist.getWorldQuaternion(new THREE.Quaternion());
    const invWristQ = wristQ.clone().invert();
    placeArmBones(rig, wristQ, targetWristW, bodyRight, bodyFwd, headPos);

    const ents = APP.entities || [], nearbyEnts = [];
    for (let i = 0; i < ents.length; i++) {
      const e = ents[i]; if (!e?.group?.parent) continue;
      if (targetWristW.distanceTo(e.group.position) < getEntityBroadR(e) + 0.24) nearbyEnts.push(e);
    }

    const wristDorsalW = new THREE.Vector3(0, 1, 0).applyQuaternion(wristQ).normalize();
    const wristAcrossW = new THREE.Vector3(rig.side === 'left' ? 1 : -1, 0, 0).applyQuaternion(wristQ).normalize();
    const wristFwdW = new THREE.Vector3(0, 0, -1).applyQuaternion(wristQ).normalize();
    const angleState = armState.fingerAngles[rig.side], smoothF = armState.smoothFingers[rig.side];
    const pCur = new THREE.Vector3(), qRot = new THREE.Quaternion();

    const solvePass = (collectGuards) => {
      let maxPen = 0;
      const pushN = new THREE.Vector3();
      const guards = [];

      for (const [fKey, bones] of Object.entries(rig.fingers)) {
        const chain = XR_CHAINS_4[fKey], calList = rig.cal.fingers[fKey], startOffset = rig.fingerStartOffset[fKey] ?? 0;
        if (!bones?.length || !chain || !calList) continue;
        if (!angleState[fKey]) angleState[fKey] = [];
        const sf = smoothF[fKey] || (smoothF[fKey] = { rawAngs: [] });

        if (fKey !== 'thumb') {
          const jM = xrHand.joints[chain[0]], jP = xrHand.joints[chain[1]];
          if (!jM?.visible || !jP?.visible) continue;
          jM.getWorldQuaternion(tmpTargetQ);
          const rawMetaDir = new THREE.Vector3(0, 0, -1).applyQuaternion(tmpTargetQ).normalize();
          const rawMetaUp = new THREE.Vector3(0, 1, 0).applyQuaternion(tmpTargetQ).normalize();
          const rawMetaDirL = rawMetaDir.clone().applyQuaternion(invWristQ).normalize();
          sf.metaDirL = sf.metaDirL ? adaptiveFilterDir(sf.metaDirL, rawMetaDirL, dt) : rawMetaDirL;
          const metaDir = sf.metaDirL.clone().applyQuaternion(wristQ).normalize();

          const projWristUp = wristDorsalW.clone().addScaledVector(metaDir, -wristDorsalW.dot(metaDir));
          let metaUp = rawMetaUp.clone().addScaledVector(metaDir, -rawMetaUp.dot(metaDir));
          if (projWristUp.lengthSq() > 1e-4 && metaUp.lengthSq() > 1e-4) {
            projWristUp.normalize(); metaUp.normalize();
            metaUp.copy(projWristUp).applyAxisAngle(metaDir, THREE.MathUtils.clamp(signedAngleAround(projWristUp, metaUp, metaDir), -0.25, 0.25)).normalize();
          } else metaUp = wristDorsalW.clone();

          const hingeAxis = new THREE.Vector3().crossVectors(metaUp, metaDir);
          if (hingeAxis.lengthSq() < 1e-6) hingeAxis.copy(wristAcrossW).multiplyScalar(rig.side === 'left' ? -1 : 1);
          hingeAxis.normalize();

          const prevDir = metaDir.clone(), rawPrevDir = metaDir.clone(), knuckleIdx = startOffset === 0 ? 1 : 0;

          for (let i = 0; i < bones.length; i++) {
            const jIdx = startOffset + i; if (jIdx + 1 >= chain.length) break;
            const jCur = xrHand.joints[chain[jIdx]], jNext = xrHand.joints[chain[jIdx + 1]], cal = calList[i];
            if (!jCur?.visible || !jNext?.visible || !cal) continue;
            bones[i].updateMatrixWorld(true); bones[i].getWorldPosition(pCur);
            jCur.getWorldPosition(tmpJPosA); jNext.getWorldPosition(tmpJPosB);
            const rawSeg = tmpJPosB.clone().sub(tmpJPosA); if (rawSeg.lengthSq() < 1e-8) continue; rawSeg.normalize();

            // Natural knuckle splay fades out as finger curls (never twists sideways!)
            if (i === knuckleIdx) {
              const curDorsal = new THREE.Vector3().crossVectors(prevDir, hingeAxis).normalize();
              const rawSplay = THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawSeg, curDorsal), -0.10, 0.10);
              const curlFade = 1.0 - THREE.MathUtils.clamp((angleState[fKey][i] || 0) / 1.2, 0, 1);
              sf.splay = adaptiveFilterAngle(sf.splay, rawSplay * curlFade, dt);
              qRot.setFromAxisAngle(curDorsal, sf.splay);
              hingeAxis.applyQuaternion(qRot).normalize(); prevDir.applyQuaternion(qRot).normalize(); rawPrevDir.applyQuaternion(qRot).normalize();
            }

            const rawPlanar = rawSeg.clone().addScaledVector(hingeAxis, -rawSeg.dot(hingeAxis));
            if (rawPlanar.lengthSq() < 1e-8) rawPlanar.copy(rawPrevDir); else rawPlanar.normalize();

            // Strict anatomical limits: NO backward bending on PIP/DIP!
            const minBack = (startOffset === 0 && i === 0) ? -0.04 : (i === knuckleIdx ? -0.04 : 0.0);
            const maxFwd = (startOffset === 0 && i === 0) ? 0.14 : (i === knuckleIdx ? 1.52 : (i === knuckleIdx + 1 ? 1.72 : 1.32));
            const rawAng = sf.rawAngs[i] = adaptiveFilterAngle(sf.rawAngs[i], THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawPlanar, hingeAxis), minBack, maxFwd), dt);

            const res = solveFingerHingeAngle(pCur, prevDir, hingeAxis, cal.segLen || 0.024, cal.segRad || 0.009, minBack, maxFwd, rawAng, angleState[fKey][i], nearbyEnts, dt);
            angleState[fKey][i] = res.ang;
            if (res.pen > maxPen && res.normal) { maxPen = res.pen; pushN.copy(res.normal); }

            qRot.setFromAxisAngle(hingeAxis, res.ang);
            const finalDir = prevDir.clone().applyQuaternion(qRot).normalize();
            const finalUp = new THREE.Vector3().crossVectors(finalDir, hingeAxis).normalize();
            aimBone(bones[i], cal.dirLocal, cal.upLocal, finalDir, finalUp);
            prevDir.copy(finalDir); rawPrevDir.copy(rawPlanar);

            if (collectGuards && i >= bones.length - 2) {
              const tipW = pCur.clone().addScaledVector(finalDir, cal.segLen || 0.024);
              guards.push({ localOffset: tipW.sub(targetWristW).applyQuaternion(invWristQ), r: cal.segRad || 0.009 });
            }
          }
        } else {
          // Thumb: strict cone around rest + 1-DOF IP/MCP curl (>= 0, never bends backward!)
          const restThumbDir = rig.cal.thumbRestDirLocal ? rig.cal.thumbRestDirLocal.clone().applyQuaternion(wristQ).normalize() : wristFwdW.clone().multiplyScalar(0.70).addScaledVector(wristAcrossW, 0.65).addScaledVector(wristDorsalW, -0.28).normalize();
          const restThumbUp = rig.cal.thumbRestUpLocal ? rig.cal.thumbRestUpLocal.clone().applyQuaternion(wristQ).normalize() : wristDorsalW.clone().multiplyScalar(0.62).addScaledVector(wristAcrossW, 0.78).normalize();
          let thumbHingeAxis = null, prevDir = null, rawPrevDir = null;

          for (let i = 0; i < bones.length; i++) {
            if (i + 1 >= chain.length) break;
            const jCur = xrHand.joints[chain[i]], jNext = xrHand.joints[chain[i + 1]], cal = calList[i];
            if (!jCur?.visible || !jNext?.visible || !cal) continue;
            bones[i].updateMatrixWorld(true); bones[i].getWorldPosition(pCur);
            jCur.getWorldPosition(tmpJPosA); jNext.getWorldPosition(tmpJPosB);
            const rawSeg = tmpJPosB.clone().sub(tmpJPosA); if (rawSeg.lengthSq() < 1e-8) continue; rawSeg.normalize();

            if (i === 0 || !thumbHingeAxis) {
              const dir0Target = rawSeg.clone(), dotRest = THREE.MathUtils.clamp(dir0Target.dot(restThumbDir), -1, 1);
              if (Math.acos(dotRest) > 0.62) {
                const ax = new THREE.Vector3().crossVectors(restThumbDir, dir0Target);
                if (ax.lengthSq() > 1e-8) dir0Target.copy(restThumbDir).applyAxisAngle(ax.normalize(), 0.62).normalize(); else dir0Target.copy(restThumbDir);
              }
              const dir0L = dir0Target.clone().applyQuaternion(invWristQ).normalize();
              sf.thumbDir0L = sf.thumbDir0L ? adaptiveFilterDir(sf.thumbDir0L, dir0L, dt) : dir0L;
              const dir0 = sf.thumbDir0L.clone().applyQuaternion(wristQ).normalize();
              const up0 = restThumbUp.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(restThumbDir, dir0));
              up0.addScaledVector(dir0, -up0.dot(dir0)).normalize();
              aimBone(bones[i], cal.dirLocal, cal.upLocal, dir0, up0);
              thumbHingeAxis = new THREE.Vector3().crossVectors(up0, dir0).normalize();
              prevDir = dir0.clone(); rawPrevDir = rawSeg.clone();
            } else {
              const rawPlanar = rawSeg.clone().addScaledVector(thumbHingeAxis, -rawSeg.dot(thumbHingeAxis));
              if (rawPlanar.lengthSq() < 1e-8) rawPlanar.copy(rawPrevDir); else rawPlanar.normalize();
              const maxFwd = i === 1 ? 1.15 : 1.38;
              const rawAng = sf.rawAngs[i] = adaptiveFilterAngle(sf.rawAngs[i], THREE.MathUtils.clamp(signedAngleAround(rawPrevDir, rawPlanar, thumbHingeAxis), 0.0, maxFwd), dt);
              const res = solveFingerHingeAngle(pCur, prevDir, thumbHingeAxis, cal.segLen || 0.025, cal.segRad || 0.009, 0.0, maxFwd, rawAng, angleState[fKey][i], nearbyEnts, dt);
              angleState[fKey][i] = res.ang;
              if (res.pen > maxPen && res.normal) { maxPen = res.pen; pushN.copy(res.normal); }
              qRot.setFromAxisAngle(thumbHingeAxis, res.ang);
              const finalDir = prevDir.clone().applyQuaternion(qRot).normalize();
              const finalUp = new THREE.Vector3().crossVectors(finalDir, thumbHingeAxis).normalize();
              aimBone(bones[i], cal.dirLocal, cal.upLocal, finalDir, finalUp);
              prevDir.copy(finalDir); rawPrevDir.copy(rawPlanar);
            }
          }
        }
      }
      if (collectGuards) armState.fingerGuards[rig.side] = guards;
      return { maxPen, pushN };
    };

    const res1 = solvePass(true);
    // If a straight finger still hits an object, push wrist outward along normal instead of bending backwards!
    if (res1.maxPen > 0.001 && !armState.curlGrab[rig.side].ent) {
      targetWristW.addScaledVector(res1.pushN, Math.min(0.032, res1.maxPen + 0.001));
      const sr = armState.smoothRaw[rig.side];
      if (sr.init) {
        _vA.subVectors(targetWristW, sr.pos);
        if (_vA.lengthSq() > 0.16 * 0.16) targetWristW.copy(sr.pos).add(_vA.setLength(0.16));
      }
      armState.virtualWrist[rig.side].copy(targetWristW);
      placeArmBones(rig, wristQ, targetWristW, bodyRight, bodyFwd, headPos);
      solvePass(true);
    }
  }

  function hideUntrackedArm(rig) {
    if (!rig) return;
    if (rig.upperArm) rig.upperArm.scale.setScalar(0.0001);
    if (rig.foreArm) rig.foreArm.scale.setScalar(0.0001);
    if (rig.hand) rig.hand.scale.setScalar(0.0001);
  }

  function setDefaultHandModelVisible(slot, visible) {
    const xrHand = slot?.xrHand; if (!xrHand) return;
    const jointSet = new Set(Object.values(xrHand.joints || {}));
    for (const child of xrHand.children) if (!jointSet.has(child)) child.visible = visible;
  }

  // ====================================================================
  // 10. GLB LOADER (assets/models/arms.glb) & FRAME LOOP
  // ====================================================================
  async function findArmsUrl(explicitUrl) {
    const candidates = explicitUrl ? [explicitUrl] : ['./assets/models/arms.glb', './assets/arms.glb', './models/arms.glb', './arms.glb'];
    for (const url of candidates) {
      try { const res = await fetch(url, { method: 'HEAD' }); if (res.ok) return { name: url.split('/').pop(), url }; } catch (_) {}
    }
    return null;
  }

  function unloadArms() {
    releaseCurlGrab('left', false); releaseCurlGrab('right', false);
    setDefaultHandModelVisible(APP.hands?.left, true); setDefaultHandModelVisible(APP.hands?.right, true);
    if (armState.root?.parent) armState.root.parent.remove(armState.root);
    armState.root = null; armState.loaded = false; armState.hasConnectedTorso = false;
    armState.sideMeshes = { left: [], right: [] }; armState.rigs = { left: null, right: null };
    armState.fingerGuards = { left: [], right: [] };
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
          if (c.isMesh || c.isSkinnedMesh) {
            c.castShadow = false; c.receiveShadow = false; c.frustumCulled = false;
            const mSide = detectSide(c.name); if (mSide) sideMeshes[mSide].push(c);
          }
        });
        APP.scene.add(root); armState.root = root; armState.loaded = true; armState.sourceName = found.name; armState.sideMeshes = sideMeshes;
        const rigL = mapSideRig(allBones, 'left'), rigR = mapSideRig(allBones, 'right');
        const scaleInfo = normalizeArmScaleSafely(root, rigL, rigR);
        calibrateRig(rigL); calibrateRig(rigR);
        armState.rigs = { left: rigL, right: rigR };
        armState.hasConnectedTorso = !!(rigL?.upperArm && rigR?.upperArm && (() => {
          let ok = false;
          root.traverse((b) => { if (b.isBone && /spine|chest|torso|pelvis/i.test(b.name) && (isDescendantOf(rigL.upperArm, b) || isDescendantOf(rigR.upperArm, b))) ok = true; });
          return ok;
        })());
        if (armState.hasConnectedTorso) {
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
      stepControllerPhysics(leftSlot, rightSlot);
      stepPhysicsHands(leftTracked, rightTracked, leftSlot, rightSlot, dt);

      if (!armState.loaded || !armState.root) return;
      const hasLeftRig = !!(armState.rigs.left && (armState.rigs.left.hand || armState.rigs.left.upperArm));
      const hasRightRig = !!(armState.rigs.right && (armState.rigs.right.hand || armState.rigs.right.upperArm));
      const leftHandActive = hasLeftRig && leftTracked;
      const rightHandActive = hasRightRig && rightTracked;
      const anyActive = leftHandActive || rightHandActive;

      armState.root.visible = anyActive;
      setDefaultHandModelVisible(leftSlot, !(armState.enabled && hasLeftRig && leftSlot?.isHand && leftHandActive));
      setDefaultHandModelVisible(rightSlot, !(armState.enabled && hasRightRig && rightSlot?.isHand && rightHandActive));
      if (armState.sideMeshes.left.length) armState.sideMeshes.left.forEach((m) => { m.visible = leftHandActive; });
      if (armState.sideMeshes.right.length) armState.sideMeshes.right.forEach((m) => { m.visible = rightHandActive; });
      if (!anyActive) return;

      const hf = APP.headFwd || new THREE.Vector3(0, 0, -1), hp = APP.headPos || new THREE.Vector3(0, 1.5, 0);
      if (Math.hypot(hf.x, hf.z) > 0.20) {
        const targetYaw = Math.atan2(-hf.x, -hf.z);
        if (!armState.yawInit) { armState.bodyYaw = targetYaw; armState.yawInit = true; }
        else { let diff = targetYaw - armState.bodyYaw; while (diff > Math.PI) diff -= Math.PI * 2; while (diff < -Math.PI) diff += Math.PI * 2; armState.bodyYaw += diff * Math.min(1, dt * 6.5); }
      }
      tmpFwd.set(-Math.sin(armState.bodyYaw), 0, -Math.cos(armState.bodyYaw)).normalize();
      tmpRight.set(Math.cos(armState.bodyYaw), 0, -Math.sin(armState.bodyYaw)).normalize();

      if (armState.hasConnectedTorso) {
        armState.root.rotation.set(0, armState.bodyYaw, 0);
        const rotMid = armState.torsoShoulderLocalMid.clone().multiply(armState.root.scale).applyEuler(armState.root.rotation);
        armState.root.position.set(hp.x, hp.y - 0.22, hp.z).addScaledVector(tmpFwd, -0.06).sub(rotMid);
      } else {
        // Keep root near player position so local IK math stays rock-solid while moving with joysticks!
        armState.root.position.set(hp.x, 0, hp.z);
        armState.root.rotation.set(0, armState.bodyYaw, 0);
      }
      armState.root.updateMatrixWorld(true);

      if (leftHandActive) solveArmAndHand(armState.rigs.left, leftSlot, armState.virtualWrist.left, tmpRight, tmpFwd, hp, dt);
      else if (hasLeftRig) hideUntrackedArm(armState.rigs.left);

      if (rightHandActive) solveArmAndHand(armState.rigs.right, rightSlot, armState.virtualWrist.right, tmpRight, tmpFwd, hp, dt);
      else if (hasRightRig) hideUntrackedArm(armState.rigs.right);
    } catch (err) {
      if (!armState.loggedErr) { armState.loggedErr = true; console.error('[VR Arms Error]', err); }
    }
  }

  const unsubUpdate = APP.onUpdate ? APP.onUpdate(updateVRArms) : null;
  const api = {
    load: loadRiggedArms, unload: unloadArms,
    setEnabled: (v) => { armState.enabled = !!v; if (!armState.enabled) { releaseCurlGrab('left', false); releaseCurlGrab('right', false); } },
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