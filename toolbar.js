// toolbar.js — Diegetic 3D VR/AR Toolbar with Spawn & Scene tabs
// (select SPZ / VSplat / GLB, drag to reposition, resize, rotate, reset, delete).
export function initToolbar(APP) {
  const THREE = APP.THREE;
  if (!THREE || !APP.scene) return null;

  const PANEL_W = 0.60;
  const PANEL_H = 0.48;
  const ITEMS_PER_PAGE = 6;

  const group = new THREE.Group();
  group.name = 'VR_SPAWN_TOOLBAR';
  group.visible = false;
  group.renderOrder = 995;
  APP.scene.add(group);

  // Backing plate
  const backMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(PANEL_W, PANEL_H),
    new THREE.MeshBasicMaterial({ color: 0x09131f, transparent: true, opacity: 0.93, side: THREE.DoubleSide })
  );
  backMesh.position.z = -0.004;
  group.add(backMesh);

  // Border frame
  const borderMesh = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(PANEL_W + 0.008, PANEL_H + 0.008)),
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 })
  );
  borderMesh.position.z = -0.002;
  group.add(borderMesh);

  // Header canvas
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
  headerMesh.position.set(0, PANEL_H * 0.5 - 0.035, 0.002);
  group.add(headerMesh);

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

  let activeTab = 'spawn'; // 'spawn' | 'scene'
  let spawnPage = 0;
  let scenePage = 0;
  let buttons = [];
  let lastClickMs = 0;

  const buttonsGroup = new THREE.Group();
  group.add(buttonsGroup);

  function drawHeader(subtitle) {
    headerCtx.clearRect(0, 0, 1024, 96);
    headerCtx.fillStyle = '#0f2236';
    roundRect(headerCtx, 0, 0, 1024, 96, 18);
    headerCtx.fill();
    headerCtx.strokeStyle = 'rgba(56,189,248,0.45)';
    headerCtx.lineWidth = 3;
    headerCtx.stroke();

    const sel = APP.importer?.getSelectedItem?.();
    headerCtx.fillStyle = '#38bdf8';
    headerCtx.font = 'bold 32px system-ui, sans-serif';
    headerCtx.textAlign = 'left';
    headerCtx.textBaseline = 'middle';
    headerCtx.fillText(activeTab === 'spawn' ? 'VR TOOLBAR — SPAWN' : 'VR TOOLBAR — SCENE', 28, 35);

    headerCtx.fillStyle = '#94a3b8';
    headerCtx.font = '21px system-ui, sans-serif';
    headerCtx.fillText(subtitle || (sel ? `Selected: ${sel.label}` : 'Poke or point + trigger'), 28, 70);

    const statusTxt = APP.importer?.moveSelectedMode ? 'DRAG ON' : `${APP.importer?.getSelectableItems?.()?.length || 0} items`;
    headerCtx.fillStyle = APP.importer?.moveSelectedMode ? '#22c55e' : '#7ce3c4';
    headerCtx.font = 'bold 26px system-ui, sans-serif';
    headerCtx.textAlign = 'right';
    headerCtx.fillText(statusTxt, 996, 48);

    headerTex.needsUpdate = true;
  }

  function renderButtonFace(btn) {
    const { ctx, canvas, label, sub, accent, hovered, pressed, active } = btn;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = pressed ? '#0c4a6e' : (active ? '#123e36' : (hovered ? '#1e3a5f' : '#132438'));
    roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 20);
    ctx.fill();

    ctx.strokeStyle = pressed ? '#22c55e' : (active ? '#34d399' : (hovered ? '#7dd3fc' : (accent || 'rgba(148,163,184,0.45)')));
    ctx.lineWidth = hovered || pressed || active ? 8 : 4;
    ctx.stroke();

    if (accent) {
      ctx.fillStyle = active ? '#34d399' : accent;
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

  function makeButton({ x, y, w, h, label, sub = '', accent = '#38bdf8', active = false, onClick }) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = Math.max(96, Math.round(512 * (h / w)));
    const ctx = canvas.getContext('2d');
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true })
    );
    mesh.position.set(x, y, 0.004);
    buttonsGroup.add(mesh);

    const btn = { mesh, w, h, label, sub, accent, active, onClick, canvas, ctx, tex, hovered: false, pressed: false, pressT: 0 };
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

  function spawnAtFront(entryId) {
    if (!APP.importer) return;
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion).normalize();
    const spawnPos = group.position.clone().addScaledVector(forward, 0.30).add(new THREE.Vector3(0, -0.02, 0));
    const ent = APP.importer.spawnEntity(entryId, spawnPos, { floating: true });
    if (ent) {
      APP.entities.push(ent);
      APP.importer.selectItem(ent.id);
      APP.ui?.toast?.(`Spawned: ${ent.label}`);
      drawHeader(`Spawned ${ent.label}`);
    }
  }

  function rebuildButtons() {
    clearButtons();

    // Top tab selector row
    const tabY = PANEL_H * 0.5 - 0.090;
    const tabW = (PANEL_W - 0.056) * 0.5;
    makeButton({
      x: -tabW * 0.5 - 0.008, y: tabY, w: tabW, h: 0.044,
      label: 'Spawn Models', accent: '#38bdf8', active: activeTab === 'spawn',
      onClick: () => { activeTab = 'spawn'; rebuildButtons(); }
    });
    makeButton({
      x: tabW * 0.5 + 0.008, y: tabY, w: tabW, h: 0.044,
      label: 'Scene (Select / Resize)', accent: '#f59e0b', active: activeTab === 'scene',
      onClick: () => { activeTab = 'scene'; rebuildButtons(); }
    });

    const cols = 3, gapX = 0.014, gapY = 0.014;
    const gridW = PANEL_W - 0.04;
    const cellW = (gridW - gapX * (cols - 1)) / cols;
    const startX = -gridW * 0.5 + cellW * 0.5;

    if (activeTab === 'spawn') {
      const catalog = APP.importer?.getCatalogEntries?.() || [{ id: 'builtin_sphere', label: 'Test Sphere', builtin: true }];
      const totalPages = Math.max(1, Math.ceil(catalog.length / ITEMS_PER_PAGE));
      spawnPage = THREE.MathUtils.clamp(spawnPage, 0, totalPages - 1);
      const slice = catalog.slice(spawnPage * ITEMS_PER_PAGE, spawnPage * ITEMS_PER_PAGE + ITEMS_PER_PAGE);

      const cellH = 0.092;
      const startY = PANEL_H * 0.5 - 0.172;
      slice.forEach((entry, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        makeButton({
          x: startX + col * (cellW + gapX),
          y: startY - row * (cellH + gapY),
          w: cellW, h: cellH,
          label: entry.label,
          sub: entry.builtin ? 'Built-in' : 'Imported GLB',
          accent: entry.id === 'builtin_sphere' ? '#38bdf8' : (entry.builtin ? '#14b8a6' : '#f59e0b'),
          onClick: () => spawnAtFront(entry.id)
        });
      });

      if (totalPages > 1) {
        const navY = -PANEL_H * 0.5 + 0.118;
        makeButton({ x: -0.18, y: navY, w: 0.14, h: 0.040, label: '< Prev', accent: '#64748b', onClick: () => { spawnPage = (spawnPage - 1 + totalPages) % totalPages; rebuildButtons(); } });
        makeButton({ x: 0.18, y: navY, w: 0.14, h: 0.040, label: 'Next >', accent: '#64748b', onClick: () => { spawnPage = (spawnPage + 1) % totalPages; rebuildButtons(); } });
      }
      drawHeader(`Page ${spawnPage + 1}/${totalPages} — tap to spawn`);
    } else {
      // SCENE TAB: Select any SPZ, VSplat, or GLB/shape + Transform Controls
      const items = APP.importer?.getSelectableItems?.() || [];
      const sel = APP.importer?.getSelectedItem?.();
      const totalPages = Math.max(1, Math.ceil(Math.max(1, items.length) / ITEMS_PER_PAGE));
      scenePage = THREE.MathUtils.clamp(scenePage, 0, totalPages - 1);
      const slice = items.slice(scenePage * ITEMS_PER_PAGE, scenePage * ITEMS_PER_PAGE + ITEMS_PER_PAGE);

      const cellH = 0.068;
      const startY = PANEL_H * 0.5 - 0.158;
      slice.forEach((item, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const accent = item.type === 'spz' ? '#a855f7' : (item.type === 'vsplat' ? '#f59e0b' : '#38bdf8');
        makeButton({
          x: startX + col * (cellW + gapX),
          y: startY - row * (cellH + gapY),
          w: cellW, h: cellH,
          label: item.label,
          sub: item.type.toUpperCase(),
          accent,
          active: sel?.id === item.id,
          onClick: () => { APP.importer?.selectItem(item.id); rebuildButtons(); }
        });
      });

      // Row 1 of transform controls: Drag, Size -, Size +
      const tGap = 0.012;
      const r1Y = -PANEL_H * 0.5 + 0.172;
      const r1W = (gridW - tGap * 2) / 3;
      const r1X = -gridW * 0.5 + r1W * 0.5;

      const dragOn = !!APP.importer?.moveSelectedMode;
      makeButton({
        x: r1X, y: r1Y, w: r1W, h: 0.048,
        label: dragOn ? 'Drag: ON' : 'Drag: OFF',
        accent: '#22c55e', active: dragOn,
        onClick: () => {
          const next = APP.importer?.setMoveSelectedMode(!dragOn);
          APP.ui?.toast?.(next ? 'Drag ON — pinch or hold grip/trigger to move!' : 'Drag OFF');
          rebuildButtons();
        }
      });
      makeButton({
        x: r1X + (r1W + tGap), y: r1Y, w: r1W, h: 0.048,
        label: 'Size -', accent: '#38bdf8',
        onClick: () => { if (APP.importer?.scaleSelected(0.84)) drawHeader(`Scale: ${sel?.object?.scale?.x?.toFixed(2)}x`); }
      });
      makeButton({
        x: r1X + 2 * (r1W + tGap), y: r1Y, w: r1W, h: 0.048,
        label: 'Size +', accent: '#38bdf8',
        onClick: () => { if (APP.importer?.scaleSelected(1.19)) drawHeader(`Scale: ${sel?.object?.scale?.x?.toFixed(2)}x`); }
      });

      // Row 2 of transform controls: Rot -, Rot +, Reset, Delete
      const r2Y = -PANEL_H * 0.5 + 0.114;
      const r2W = (gridW - tGap * 3) / 4;
      const r2X = -gridW * 0.5 + r2W * 0.5;
      makeButton({ x: r2X, y: r2Y, w: r2W, h: 0.046, label: 'Rot -45°', accent: '#f59e0b', onClick: () => APP.importer?.rotateSelectedY(-45) });
      makeButton({ x: r2X + (r2W + tGap), y: r2Y, w: r2W, h: 0.046, label: 'Rot +45°', accent: '#f59e0b', onClick: () => APP.importer?.rotateSelectedY(45) });
      makeButton({ x: r2X + 2 * (r2W + tGap), y: r2Y, w: r2W, h: 0.046, label: 'Reset', accent: '#64748b', onClick: () => APP.importer?.resetSelected() });
      makeButton({
        x: r2X + 3 * (r2W + tGap), y: r2Y, w: r2W, h: 0.046,
        label: 'Delete', accent: '#ef4444',
        onClick: () => {
          APP.importer?.deleteSelected((ent) => {
            const idx = APP.entities.indexOf(ent);
            if (idx >= 0) APP.entities.splice(idx, 1);
          });
          rebuildButtons();
        }
      });

      if (totalPages > 1) {
        drawHeader(`Page ${scenePage + 1}/${totalPages} | ${sel ? sel.label : 'Select an item'}`);
      } else {
        drawHeader(sel ? `Selected: ${sel.label} (${sel.object.scale.x.toFixed(2)}x)` : 'Tap any SPZ / VSplat / GLB');
      }
    }

    // Bottom utility footer row
    const utilY = -PANEL_H * 0.5 + 0.048;
    const utilSpecs = [
      {
        label: APP.gravityEnabled !== false ? 'Gravity: ON' : 'Gravity: OFF',
        accent: APP.gravityEnabled !== false ? '#22c55e' : '#64748b',
        active: APP.gravityEnabled !== false,
        onClick: () => {
          APP.gravityEnabled = APP.gravityEnabled === false;
          for (const e of APP.entities || []) if (e.physics && !e.floatingUntilGrab) e.physics.gravity = APP.gravityEnabled;
          rebuildButtons();
        }
      },
      {
        label: APP.vrArms?.isEnabled?.() !== false ? 'Arms: ON' : 'Arms: OFF',
        accent: '#38bdf8',
        active: APP.vrArms?.isEnabled?.() !== false,
        onClick: () => { if (APP.vrArms) APP.vrArms.setEnabled(!APP.vrArms.isEnabled()); rebuildButtons(); }
      },
      {
        label: APP.turnMode === 'smooth' ? 'Turn: Smooth' : 'Turn: Snap',
        accent: '#a855f7',
        onClick: () => { APP.turnMode = APP.turnMode === 'smooth' ? 'snap' : 'smooth'; rebuildButtons(); }
      },
      {
        label: 'Close',
        accent: '#94a3b8',
        onClick: () => setVisible(false)
      }
    ];
    const uGap = 0.012;
    const uW = (gridW - uGap * (utilSpecs.length - 1)) / utilSpecs.length;
    const uStartX = -gridW * 0.5 + uW * 0.5;
    utilSpecs.forEach((spec, idx) => {
      makeButton({
        x: uStartX + idx * (uW + uGap), y: utilY, w: uW, h: 0.056,
        label: spec.label, accent: spec.accent, active: !!spec.active, onClick: spec.onClick
      });
    });
  }

  // Controller ray pointers
  const rays = { left: makeRayHelper(0x38bdf8), right: makeRayHelper(0x22c55e) };
  function makeRayHelper(color) {
    const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.78 }));
    line.visible = false; line.renderOrder = 996;
    APP.scene.add(line);
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.008, 10, 10),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false })
    );
    dot.visible = false; dot.renderOrder = 997;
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
      hoverState.left = null; hoverState.right = null;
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

    group.position.copy(headPos).addScaledVector(headFwd, 0.56);
    group.position.y = Math.max(0.85, headPos.y - 0.12);
    group.lookAt(headPos.x, group.position.y + 0.04, headPos.z);
    group.updateMatrixWorld(true);
    setVisible(forceShow ? true : !group.visible);
  }

  function triggerButton(btn, slot) {
    const now = performance.now();
    if (now - lastClickMs < 210) return;
    lastClickMs = now;
    btn.pressed = true; btn.pressT = 0.16;
    renderButtonFace(btn);
    try { slot?.gamepad?.hapticActuators?.[0]?.pulse(0.45, 22); } catch (_) {}
    btn.onClick?.();
  }

  function updateToolbar(rawDt) {
    const dt = THREE.MathUtils.clamp(rawDt || 0.016, 0.004, 0.05);
    if (!group.visible) return;

    const hoveredSet = new Set();
    const meshes = buttons.map((b) => b.mesh);

    for (const side of ['left', 'right']) {
      const slot = APP.hands?.[side];
      const rayHelper = rays[side];
      hoverState[side] = null;

      if (!slot?.active) {
        rayHelper.line.visible = false; rayHelper.dot.visible = false;
        prevTrigger[side] = false; pokePrevBtn[side] = null;
        continue;
      }

      // Controller laser pointer
      if (slot.isController && !slot.isHand) {
        const origin = slot.rayOrigin || slot.pos;
        const dir = slot.rayDir || new THREE.Vector3(0, 0, -1).applyQuaternion(slot.quat);
        raycaster.set(origin, dir);
        raycaster.far = 3.5;
        const hits = raycaster.intersectObjects(meshes, false);
        if (hits.length) {
          const hit = hits[0];
          const btn = buttons.find((b) => b.mesh === hit.object);
          if (btn) {
            hoverState[side] = btn;
            hoveredSet.add(btn);
            const pa = rayHelper.line.geometry.attributes.position;
            pa.setXYZ(0, origin.x, origin.y, origin.z);
            pa.setXYZ(1, hit.point.x, hit.point.y, hit.point.z);
            pa.needsUpdate = true;
            rayHelper.line.visible = true;
            rayHelper.dot.position.copy(hit.point);
            rayHelper.dot.visible = true;

            const trigNow = !!(slot.pinching || slot.gripping);
            if (trigNow && !prevTrigger[side]) triggerButton(btn, slot);
            prevTrigger[side] = trigNow;
          }
        } else {
          rayHelper.line.visible = false; rayHelper.dot.visible = false;
          prevTrigger[side] = !!(slot.pinching || slot.gripping);
        }
        pokePrevBtn[side] = null;
        continue;
      }

      // Hand tracking direct index-finger poke
      rayHelper.line.visible = false; rayHelper.dot.visible = false;
      const idxTip = slot.xrHand?.joints?.['index-finger-tip'];
      let pokedBtn = null;
      if (idxTip?.visible) {
        idxTip.getWorldPosition(_tipPos);
        _localTip.copy(_tipPos);
        group.worldToLocal(_localTip);
        if (Math.abs(_localTip.z) < 0.05) {
          for (const btn of buttons) {
            if (Math.abs(_localTip.x - btn.mesh.position.x) <= btn.w * 0.52 &&
                Math.abs(_localTip.y - btn.mesh.position.y) <= btn.h * 0.52) {
              hoveredSet.add(btn);
              if (_localTip.z < 0.018 && _localTip.z > -0.028) pokedBtn = btn;
              break;
            }
          }
        }
      }
      if (pokedBtn && pokePrevBtn[side] !== pokedBtn) triggerButton(pokedBtn, slot);
      pokePrevBtn[side] = pokedBtn;
    }

    for (const btn of buttons) {
      let dirty = false;
      const nowHover = hoveredSet.has(btn);
      if (nowHover !== btn.hovered) { btn.hovered = nowHover; dirty = true; }
      if (btn.pressT > 0) {
        btn.pressT -= dt;
        if (btn.pressT <= 0) { btn.pressed = false; btn.pressT = 0; dirty = true; }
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
    refreshCatalog: () => { if (group.visible && activeTab === 'spawn') rebuildButtons(); },
    refreshSceneList: () => { if (group.visible && activeTab === 'scene') rebuildButtons(); },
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