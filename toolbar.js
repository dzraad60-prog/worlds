// toolbar.js — Diegetic 3D VR/AR Toolbar for spawning test shapes & imported .glb models
// via direct index-finger poke or XR controller laser pointer.
export function initToolbar(APP) {
  const THREE = APP.THREE;
  if (!THREE || !APP.scene) return null;

  const PANEL_W = 0.56;
  const PANEL_H = 0.42;
  const ITEMS_PER_PAGE = 6;

  const group = new THREE.Group();
  group.name = 'VR_SPAWN_TOOLBAR';
  group.visible = false;
  group.renderOrder = 995;
  APP.scene.add(group);

  // Subtle curved-feel backing plate
  const backMat = new THREE.MeshBasicMaterial({
    color: 0x09131f,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide
  });
  const backMesh = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), backMat);
  backMesh.position.z = -0.004;
  group.add(backMesh);

  // Border frame
  const borderGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(PANEL_W + 0.008, PANEL_H + 0.008));
  const borderMesh = new THREE.LineSegments(
    borderGeo,
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 })
  );
  borderMesh.position.z = -0.002;
  group.add(borderMesh);

  // Header bar (canvas texture)
  const headerCanvas = document.createElement('canvas');
  headerCanvas.width = 1024;
  headerCanvas.height = 96;
  const headerCtx = headerCanvas.getContext('2d');
  const headerTex = new THREE.CanvasTexture(headerCanvas);
  headerTex.colorSpace = THREE.SRGBColorSpace;
  const headerMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(PANEL_W - 0.03, 0.048),
    new THREE.MeshBasicMaterial({ map: headerTex, transparent: true })
  );
  headerMesh.position.set(0, PANEL_H * 0.5 - 0.036, 0.002);
  group.add(headerMesh);

  function drawHeader(subtitle = 'Poke with finger or point + trigger') {
    headerCtx.clearRect(0, 0, headerCanvas.width, headerCanvas.height);
    headerCtx.fillStyle = '#0f2236';
    roundRect(headerCtx, 0, 0, 1024, 96, 18);
    headerCtx.fill();
    headerCtx.strokeStyle = 'rgba(56,189,248,0.45)';
    headerCtx.lineWidth = 3;
    headerCtx.stroke();

    headerCtx.fillStyle = '#38bdf8';
    headerCtx.font = 'bold 34px system-ui, sans-serif';
    headerCtx.textAlign = 'left';
    headerCtx.textBaseline = 'middle';
    headerCtx.fillText('VR SPAWN TOOLBAR', 30, 36);

    headerCtx.fillStyle = '#94a3b8';
    headerCtx.font = '22px system-ui, sans-serif';
    headerCtx.fillText(subtitle, 30, 72);

    const total = APP.entities?.length || 0;
    headerCtx.fillStyle = '#7ce3c4';
    headerCtx.font = 'bold 26px system-ui, sans-serif';
    headerCtx.textAlign = 'right';
    headerCtx.fillText(`Objects: ${total}`, 994, 48);

    headerTex.needsUpdate = true;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // Dynamic buttons container
  const buttonsGroup = new THREE.Group();
  group.add(buttonsGroup);

  let buttons = []; // [{ mesh, w, h, id, label, accent, onClick, tex, canvas, ctx, hovered, pressT }]
  let page = 0;
  let lastCount = -1;
  let lastClickMs = 0;

  function renderButtonFace(btn) {
    const { ctx, canvas, label, sub, accent, hovered, pressed } = btn;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = pressed ? '#0c4a6e' : (hovered ? '#1e3a5f' : '#132438');
    roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 20);
    ctx.fill();

    ctx.strokeStyle = pressed ? '#22c55e' : (hovered ? '#7dd3fc' : (accent || 'rgba(148,163,184,0.45)'));
    ctx.lineWidth = hovered || pressed ? 7 : 4;
    ctx.stroke();

    // Accent strip
    if (accent) {
      ctx.fillStyle = accent;
      roundRect(ctx, 18, 20, 12, canvas.height - 40, 6);
      ctx.fill();
    }

    ctx.fillStyle = '#f1f5f9';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const textY = sub ? canvas.height * 0.42 : canvas.height * 0.52;
    ctx.fillText(label, canvas.width * 0.5 + (accent ? 6 : 0), textY, canvas.width - 52);

    if (sub) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '22px system-ui, sans-serif';
      ctx.fillText(sub, canvas.width * 0.5 + (accent ? 6 : 0), canvas.height * 0.72, canvas.width - 48);
    }

    btn.tex.needsUpdate = true;
  }

  function makeButton({ x, y, w, h, label, sub = '', accent = '#38bdf8', onClick }) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = Math.round(512 * (h / w));
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, 0.004);
    buttonsGroup.add(mesh);

    const btn = {
      mesh, w, h, label, sub, accent, onClick,
      canvas, ctx, tex, hovered: false, pressed: false, pressT: 0
    };
    renderButtonFace(btn);
    buttons.push(btn);
    return btn;
  }

  function clearButtons() {
    for (const b of buttons) {
      buttonsGroup.remove(b.mesh);
      b.mesh.geometry.dispose();
      b.mesh.material.dispose();
      b.tex.dispose();
    }
    buttons = [];
  }

  function spawnAtToolbarFront(entryId) {
    if (!APP.importer) return;
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion).normalize();
    const spawnPos = group.position.clone()
      .addScaledVector(forward, 0.28)
      .add(new THREE.Vector3(0, -0.02, 0));
    const ent = APP.importer.spawnEntity(entryId, spawnPos, { floating: true });
    if (ent) {
      APP.entities.push(ent);
      APP.ui?.toast?.(`Spawned: ${ent.label}`);
      drawHeader(`Spawned ${ent.label}`);
    }
  }

  function rebuildButtons() {
    clearButtons();
    const catalog = APP.importer?.getCatalogEntries?.() || [
      { id: 'builtin_sphere', label: 'Test Sphere', builtin: true }
    ];
    const totalPages = Math.max(1, Math.ceil(catalog.length / ITEMS_PER_PAGE));
    page = THREE.MathUtils.clamp(page, 0, totalPages - 1);
    const slice = catalog.slice(page * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE + ITEMS_PER_PAGE);

    // 3x2 grid of spawnable models
    const cols = 3;
    const gapX = 0.016;
    const gapY = 0.016;
    const cellW = (PANEL_W - 0.04 - gapX * (cols - 1)) / cols;
    const cellH = 0.095;
    const startX = -(PANEL_W - 0.04) * 0.5 + cellW * 0.5;
    const startY = PANEL_H * 0.5 - 0.125;

    slice.forEach((entry, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const isSphere = entry.id === 'builtin_sphere';
      makeButton({
        x: startX + col * (cellW + gapX),
        y: startY - row * (cellH + gapY),
        w: cellW,
        h: cellH,
        label: entry.label,
        sub: entry.builtin ? 'Built-in' : 'Imported GLB',
        accent: isSphere ? '#38bdf8' : (entry.builtin ? '#14b8a6' : '#f59e0b'),
        onClick: () => spawnAtToolbarFront(entry.id)
      });
    });

    // Pagination row (if more than 1 page)
    const navY = startY - 2 * (cellH + gapY) + 0.008;
    if (totalPages > 1) {
      makeButton({
        x: -0.17,
        y: navY - 0.008,
        w: 0.12,
        h: 0.042,
        label: '< Prev',
        accent: '#64748b',
        onClick: () => { page = (page - 1 + totalPages) % totalPages; rebuildButtons(); }
      });
      makeButton({
        x: 0.17,
        y: navY - 0.008,
        w: 0.12,
        h: 0.042,
        label: `Next >`,
        accent: '#64748b',
        onClick: () => { page = (page + 1) % totalPages; rebuildButtons(); }
      });
    }

    // Bottom utility actions row
    const utilY = -PANEL_H * 0.5 + 0.056;
    const utilSpecs = [
      {
        label: APP.gravityEnabled !== false ? 'Gravity: ON' : 'Gravity: OFF',
        accent: APP.gravityEnabled !== false ? '#22c55e' : '#64748b',
        onClick: () => {
          APP.gravityEnabled = APP.gravityEnabled === false;
          for (const e of APP.entities || []) {
            if (e.physics && !e.floatingUntilGrab) e.physics.gravity = APP.gravityEnabled;
          }
          rebuildButtons();
        }
      },
      {
        label: APP.vrArms?.isEnabled?.() !== false ? 'Arms: ON' : 'Arms: OFF',
        accent: '#38bdf8',
        onClick: () => {
          if (APP.vrArms) APP.vrArms.setEnabled(!APP.vrArms.isEnabled());
          rebuildButtons();
        }
      },
      {
        label: 'Clear',
        accent: '#ef4444',
        onClick: () => {
          APP.clearSpawnedEntities?.();
          drawHeader('Cleared objects');
        }
      },
      {
        label: 'Close',
        accent: '#94a3b8',
        onClick: () => setVisible(false)
      }
    ];

    const uGap = 0.012;
    const uW = (PANEL_W - 0.04 - uGap * (utilSpecs.length - 1)) / utilSpecs.length;
    const uStartX = -(PANEL_W - 0.04) * 0.5 + uW * 0.5;
    utilSpecs.forEach((spec, idx) => {
      makeButton({
        x: uStartX + idx * (uW + uGap),
        y: utilY,
        w: uW,
        h: 0.062,
        label: spec.label,
        accent: spec.accent,
        onClick: spec.onClick
      });
    });

    drawHeader(totalPages > 1 ? `Page ${page + 1} / ${totalPages}` : 'Poke with finger or point + trigger');
  }

  // Controller laser lines & hit cursor dots
  const rays = { left: makeRayHelper(0x38bdf8), right: makeRayHelper(0x22c55e) };
  function makeRayHelper(color) {
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.72 }));
    line.visible = false;
    line.renderOrder = 996;
    APP.scene.add(line);

    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.008, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })
    );
    dot.visible = false;
    dot.renderOrder = 997;
    APP.scene.add(dot);
    return { line, dot };
  }

  const raycaster = new THREE.Raycaster();
  const hoverState = { left: null, right: null };
  const prevTrigger = { left: false, right: false };
  const pokePrevBtn = { left: null, right: null };
  const _tipPos = new THREE.Vector3();
  const _localTip = new THREE.Vector3();

  function setVisible(v) {
    group.visible = !!v;
    if (!group.visible) {
      hoverState.left = null;
      hoverState.right = null;
      rays.left.line.visible = false; rays.left.dot.visible = false;
      rays.right.line.visible = false; rays.right.dot.visible = false;
    } else {
      rebuildButtons();
    }
  }

  function summonInFrontOfUser(forceShow = true) {
    const headPos = APP.headPos || new THREE.Vector3(0, 1.5, 0);
    const headFwd = (APP.headFwd || new THREE.Vector3(0, 0, -1)).clone();
    headFwd.y = 0;
    if (headFwd.lengthSq() < 1e-4) headFwd.set(0, 0, -1);
    headFwd.normalize();

    group.position.copy(headPos).addScaledVector(headFwd, 0.58);
    group.position.y = Math.max(0.85, headPos.y - 0.14);
    group.lookAt(headPos.x, group.position.y + 0.05, headPos.z);
    group.updateMatrixWorld(true);
    setVisible(forceShow ? true : !group.visible);
  }

  function triggerButton(btn, slot) {
    const now = performance.now();
    if (now - lastClickMs < 240) return;
    lastClickMs = now;
    btn.pressed = true;
    btn.pressT = 0.18;
    renderButtonFace(btn);
    try { slot?.gamepad?.hapticActuators?.[0]?.pulse(0.45, 24); } catch (_) {}
    btn.onClick?.();
  }

  function updateToolbar(rawDt) {
    const dt = THREE.MathUtils.clamp(rawDt || 0.016, 0.004, 0.05);
    if (!group.visible) return;

    const entCount = APP.entities?.length || 0;
    if (entCount !== lastCount) {
      lastCount = entCount;
      drawHeader();
    }

    const hoveredSet = new Set();
    const meshes = buttons.map((b) => b.mesh);

    for (const side of ['left', 'right']) {
      const slot = APP.hands?.[side];
      const rayHelper = rays[side];
      hoverState[side] = null;

      if (!slot?.active) {
        rayHelper.line.visible = false;
        rayHelper.dot.visible = false;
        prevTrigger[side] = false;
        pokePrevBtn[side] = null;
        continue;
      }

      // 1) Controller laser ray interaction
      if (slot.isController && !slot.isHand) {
        const origin = slot.pos;
        const dir = slot.rayDir || new THREE.Vector3(0, 0, -1).applyQuaternion(slot.quat);
        raycaster.set(origin, dir);
        raycaster.far = 3.0;
        const hits = raycaster.intersectObjects(meshes, false);
        if (hits.length) {
          const hit = hits[0];
          const btn = buttons.find((b) => b.mesh === hit.object);
          if (btn) {
            hoverState[side] = btn;
            hoveredSet.add(btn);

            const posAttr = rayHelper.line.geometry.attributes.position;
            posAttr.setXYZ(0, origin.x, origin.y, origin.z);
            posAttr.setXYZ(1, hit.point.x, hit.point.y, hit.point.z);
            posAttr.needsUpdate = true;
            rayHelper.line.visible = true;
            rayHelper.dot.position.copy(hit.point);
            rayHelper.dot.visible = true;

            const trigNow = !!(slot.pinching || slot.gripping);
            if (trigNow && !prevTrigger[side]) triggerButton(btn, slot);
            prevTrigger[side] = trigNow;
          }
        } else {
          rayHelper.line.visible = false;
          rayHelper.dot.visible = false;
          prevTrigger[side] = !!(slot.pinching || slot.gripping);
        }
        pokePrevBtn[side] = null;
        continue;
      }

      // 2) Hand tracking direct index-finger poke interaction
      rayHelper.line.visible = false;
      rayHelper.dot.visible = false;
      const idxTip = slot.xrHand?.joints?.['index-finger-tip'];
      let pokedBtn = null;
      if (idxTip?.visible) {
        idxTip.getWorldPosition(_tipPos);
        _localTip.copy(_tipPos);
        group.worldToLocal(_localTip);

        if (Math.abs(_localTip.z) < 0.048) {
          for (const btn of buttons) {
            const dx = Math.abs(_localTip.x - btn.mesh.position.x);
            const dy = Math.abs(_localTip.y - btn.mesh.position.y);
            if (dx <= btn.w * 0.52 && dy <= btn.h * 0.52) {
              hoveredSet.add(btn);
              if (_localTip.z < 0.016 && _localTip.z > -0.025) {
                pokedBtn = btn;
              }
              break;
            }
          }
        }
      }
      if (pokedBtn && pokePrevBtn[side] !== pokedBtn) {
        triggerButton(pokedBtn, slot);
      }
      pokePrevBtn[side] = pokedBtn;
    }

    // Update hover & press visuals
    for (const btn of buttons) {
      let dirty = false;
      const nowHover = hoveredSet.has(btn);
      if (nowHover !== btn.hovered) {
        btn.hovered = nowHover;
        dirty = true;
      }
      if (btn.pressT > 0) {
        btn.pressT -= dt;
        if (btn.pressT <= 0) {
          btn.pressed = false;
          btn.pressT = 0;
          dirty = true;
        }
      }
      btn.mesh.position.z = btn.pressed ? 0.0005 : (btn.hovered ? 0.009 : 0.004);
      if (dirty) renderButtonFace(btn);
    }
  }

  const unsub = APP.onUpdate ? APP.onUpdate(updateToolbar) : null;

  const api = {
    group,
    summonInFrontOfUser,
    toggle: () => {
      if (!group.visible) summonInFrontOfUser(true);
      else setVisible(false);
    },
    setVisible,
    isVisible: () => group.visible,
    isControllerHovering: (side) => !!hoverState[side],
    refreshCatalog: () => { if (group.visible) rebuildButtons(); },
    update: updateToolbar,
    dispose: () => {
      if (typeof unsub === 'function') unsub();
      clearButtons();
      if (group.parent) group.parent.remove(group);
      for (const r of Object.values(rays)) {
        if (r.line.parent) r.line.parent.remove(r.line);
        if (r.dot.parent) r.dot.parent.remove(r.dot);
      }
    }
  };

  APP.toolbar = api;
  rebuildButtons();
  return api;
}