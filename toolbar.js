// toolbar.js — Diegetic 3D VR/AR Toolbar with folder-based GLB discovery
// (assets/models/<folder>/*.glb), Spawn & Scene (Select / Drag / Resize) tabs.
export function initToolbar(APP) {
  const THREE = APP.THREE;
  if (!THREE || !APP.scene) return null;

  const PANEL_W = 0.62;
  const PANEL_H = 0.52;
  const ITEMS_PER_PAGE = 6;
  const SYSTEM_GLBS = new Set(['arms.glb', 'skeleton.glb']);

  const group = new THREE.Group();
  group.name = 'VR_SPAWN_TOOLBAR';
  group.visible = false;
  group.renderOrder = 995;
  APP.scene.add(group);

  const backMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(PANEL_W, PANEL_H),
    new THREE.MeshBasicMaterial({ color: 0x09131f, transparent: true, opacity: 0.94, side: THREE.DoubleSide })
  );
  backMesh.position.z = -0.004;
  group.add(backMesh);

  const borderMesh = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(PANEL_W + 0.008, PANEL_H + 0.008)),
    new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.85 })
  );
  borderMesh.position.z = -0.002;
  group.add(borderMesh);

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

  // =========================================================================
  // FOLDER-BASED GLB DISCOVERY (assets/models/<folder>/*.glb)
  // =========================================================================
  const repoModels = new Map(); // id -> { id, label, folder, url, catalogId }
  let activeFolder = 'All';
  let folderOffset = 0;
  let activeTab = 'spawn'; // 'spawn' | 'scene'
  let spawnPage = 0;
  let scenePage = 0;
  let buttons = [];
  let lastClickMs = 0;
  let loadingModelId = null;

  function addRepoEntry(folder, fileName, url) {
    const cleanFile = fileName.split('/').pop();
    if (!/\.glb$/i.test(cleanFile) || SYSTEM_GLBS.has(cleanFile.toLowerCase())) return;
    const normFolder = folder ? folder.replace(/^\/+|\/+$/g, '') : 'models';
    const label = cleanFile.replace(/\.glb$/i, '').replace(/[_-]+/g, ' ').slice(0, 16);
    const id = `repo_${normFolder}_${cleanFile}`.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (!repoModels.has(id)) {
      repoModels.set(id, { id, label, folder: normFolder, url, catalogId: null });
    }
  }

  async function scanAutoIndex(baseUrl, folderName = '', depth = 0) {
    if (depth > 2) return;
    try {
      const res = await fetch(baseUrl);
      if (!res.ok) return;
      const ctype = res.headers.get('content-type') || '';
      if (!ctype.includes('html') && !ctype.includes('text')) return;
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const links = Array.from(doc.querySelectorAll('a[href]')).map((a) => a.getAttribute('href') || '');

      for (const rawHref of links) {
        if (!rawHref || rawHref.startsWith('?') || rawHref.startsWith('#') || rawHref === '../' || rawHref === '/') continue;
        const absUrl = new URL(rawHref, new URL(baseUrl, location.href)).href;
        if (!absUrl.startsWith(new URL(baseUrl, location.href).href)) continue;
        const clean = decodeURIComponent(rawHref).replace(/\/+$/, '');
        const seg = clean.split('/').pop();
        if (!seg || seg.startsWith('.')) continue;

        if (rawHref.endsWith('/')) {
          await scanAutoIndex(absUrl, folderName ? `${folderName}/${seg}` : seg, depth + 1);
        } else if (/\.glb$/i.test(seg)) {
          addRepoEntry(folderName || 'models', seg, absUrl);
        }
      }
    } catch (_) {}
  }

  async function scanGitHubPages(basePath) {
    if (!location.hostname.endsWith('github.io')) return;
    try {
      const owner = location.hostname.split('.')[0];
      const parts = location.pathname.split('/').filter(Boolean);
      const repo = parts[0];
      if (!owner || !repo) return;
      const cleanRel = basePath.replace(/^\.?\//, '').replace(/\/+$/, '');
      const walk = async (apiPath, subFolder) => {
        const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${apiPath}`);
        if (!res.ok) return;
        const items = await res.json();
        if (!Array.isArray(items)) return;
        for (const it of items) {
          if (it.type === 'dir') {
            await walk(it.path, subFolder ? `${subFolder}/${it.name}` : it.name);
          } else if (it.type === 'file' && /\.glb$/i.test(it.name)) {
            addRepoEntry(subFolder || 'models', it.name, it.download_url || `./${it.path}`);
          }
        }
      };
      await walk(cleanRel, '');
    } catch (_) {}
  }

  async function discoverRepoModels(basePath = './assets/models/') {
    const base = basePath.replace(/\/?$/, '/');
    repoModels.clear();

    // 1) Optional manifest.json inside assets/models/
    try {
      const res = await fetch(base + 'manifest.json');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          for (const item of data) {
            const p = String(item || '').replace(/^\/+/, '');
            const segs = p.split('/');
            const folder = segs.length > 1 ? segs.slice(0, -1).join('/') : 'models';
            addRepoEntry(folder, segs[segs.length - 1], base + p);
          }
        } else if (data && typeof data === 'object') {
          for (const [folder, files] of Object.entries(data)) {
            if (!Array.isArray(files)) continue;
            for (const f of files) {
              const clean = String(f || '').replace(/^\/+/, '');
              const url = clean.includes('/') ? base + clean : `${base}${folder}/${clean}`;
              addRepoEntry(folder, clean, url);
            }
          }
        }
      }
    } catch (_) {}

    // 2) Live server HTML directory listing fallback
    if (repoModels.size === 0) {
      await scanAutoIndex(base, '', 0);
    }

    // 3) GitHub Pages API fallback
    if (repoModels.size === 0) {
      await scanGitHubPages(base);
    }

    if (group.visible && activeTab === 'spawn') rebuildButtons();
    return repoModels.size;
  }

  if (APP.importer && !APP.importer.discoverRepoModels) {
    APP.importer.discoverRepoModels = discoverRepoModels;
  }

  // =========================================================================
  // UI DRAWING & BUTTON MANAGEMENT
  // =========================================================================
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
    headerCtx.fillText(activeTab === 'spawn' ? `VR TOOLBAR — ${activeFolder.toUpperCase()}` : 'VR TOOLBAR — SCENE', 28, 35);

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
      roundRect(ctx, 18, 18, 12, canvas.height - 36, 6);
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
    canvas.height = Math.max(88, Math.round(512 * (h / w)));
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

  async function spawnEntryInFront(entry) {
    if (!APP.importer) return;
    let spawnId = entry.id;

    // Lazy-load & cache folder GLB on first click inside VR!
    if (entry.isRepo) {
      if (loadingModelId) return;
      if (!entry.catalogId) {
        loadingModelId = entry.id;
        drawHeader(`Loading ${entry.label}...`);
        try {
          const res = await fetch(entry.url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const bytes = await res.arrayBuffer();
          const parsed = await new Promise((resolve, reject) => APP.gltfLoader.parse(bytes, '', resolve, reject));

          const tpl = parsed.scene;
          tpl.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(tpl);
          let unitFactor = 1.0;
          if (!box.isEmpty()) {
            const sz = new THREE.Vector3(); box.getSize(sz);
            const maxDim = Math.max(sz.x, sz.y, sz.z);
            if (maxDim > 80) unitFactor = 0.001;
            else if (maxDim > 8) unitFactor = 0.01;
            else if (maxDim < 0.015 && maxDim > 0) unitFactor = 0.35 / maxDim;
          }

          const catId = `repo_cat_${entry.id}`;
          APP.importer.modelCatalog.set(catId, { id: catId, label: entry.label, template: tpl, unitFactor });
          entry.catalogId = catId;
        } catch (err) {
          loadingModelId = null;
          APP.ui?.toast?.(`Failed loading ${entry.label}: ${err.message}`);
          drawHeader(`Error loading ${entry.label}`);
          return;
        }
        loadingModelId = null;
      }
      spawnId = entry.catalogId;
    }

    // Spawn cleanly in front of the user at real size!
    const ent = APP.importer.spawnEntity(spawnId, null, { floating: true });
    if (ent) {
      APP.entities.push(ent);
      APP.importer.selectItem(ent.id);
      APP.ui?.toast?.(`Spawned: ${ent.label}`);
      drawHeader(`Spawned ${ent.label}`);
    }
  }

  function getSpawnCatalogWithFolders() {
    const builtins = (APP.importer?.getCatalogEntries?.() || []).map((e) => ({
      ...e,
      folder: e.builtin ? 'Built-in' : 'Imported',
      isRepo: false
    }));
    const repos = Array.from(repoModels.values()).map((r) => ({
      id: r.id,
      label: r.label,
      folder: r.folder,
      url: r.url,
      catalogId: r.catalogId,
      isRepo: true,
      get catalogRef() { return r; }
    }));
    return [...builtins, ...repos];
  }

  function rebuildButtons() {
    clearButtons();

    const tabY = 0.172;
    const gridW = PANEL_W - 0.04;
    const tabW = (gridW - 0.014) * 0.5;
    makeButton({
      x: -tabW * 0.5 - 0.007, y: tabY, w: tabW, h: 0.042,
      label: 'Spawn Models', accent: '#38bdf8', active: activeTab === 'spawn',
      onClick: () => { activeTab = 'spawn'; rebuildButtons(); }
    });
    makeButton({
      x: tabW * 0.5 + 0.007, y: tabY, w: tabW, h: 0.042,
      label: 'Scene (Select / Resize)', accent: '#f59e0b', active: activeTab === 'scene',
      onClick: () => { activeTab = 'scene'; rebuildButtons(); }
    });

    const cols = 3, gapX = 0.014, gapY = 0.012;
    const cellW = (gridW - gapX * (cols - 1)) / cols;
    const startX = -gridW * 0.5 + cellW * 0.5;

    if (activeTab === 'spawn') {
      const allEntries = getSpawnCatalogWithFolders();
      const folders = ['All', ...Array.from(new Set(allEntries.map((e) => e.folder)))];
      if (!folders.includes(activeFolder)) activeFolder = 'All';

      // Folder Filter Pills Row (max 4 pills at a time; last pill cycles if >4 folders)
      const fY = 0.124;
      const maxPills = folders.length > 4 ? 3 : folders.length;
      const visibleFolders = folders.slice(folderOffset, folderOffset + maxPills);
      const pillCount = folders.length > 4 ? 4 : visibleFolders.length;
      const pGap = 0.010;
      const pW = (gridW - pGap * (pillCount - 1)) / pillCount;
      const pStartX = -gridW * 0.5 + pW * 0.5;

      visibleFolders.forEach((fName, idx) => {
        makeButton({
          x: pStartX + idx * (pW + pGap), y: fY, w: pW, h: 0.036,
          label: fName, accent: '#a855f7', active: activeFolder === fName,
          onClick: () => { activeFolder = fName; spawnPage = 0; rebuildButtons(); }
        });
      });
      if (folders.length > 4) {
        makeButton({
          x: pStartX + 3 * (pW + pGap), y: fY, w: pW, h: 0.036,
          label: 'Folders >', accent: '#64748b',
          onClick: () => { folderOffset = (folderOffset + 3) % folders.length; rebuildButtons(); }
        });
      }

      const filtered = activeFolder === 'All' ? allEntries : allEntries.filter((e) => e.folder === activeFolder);
      const totalPages = Math.max(1, Math.ceil(filtered.length / ITEMS_PER_PAGE));
      spawnPage = THREE.MathUtils.clamp(spawnPage, 0, totalPages - 1);
      const slice = filtered.slice(spawnPage * ITEMS_PER_PAGE, spawnPage * ITEMS_PER_PAGE + ITEMS_PER_PAGE);

      const cellH = 0.082;
      const rowYs = [0.056, -0.038];
      slice.forEach((entry, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const accent = entry.id === 'builtin_sphere' ? '#38bdf8' : (entry.builtin ? '#14b8a6' : (entry.isRepo ? '#a855f7' : '#f59e0b'));
        makeButton({
          x: startX + col * (cellW + gapX),
          y: rowYs[row],
          w: cellW, h: cellH,
          label: entry.label,
          sub: entry.folder,
          accent,
          onClick: () => spawnEntryInFront(entry.isRepo ? entry.catalogRef : entry)
        });
      });

      // Pagination + Rescan folders row
      const navY = -0.112;
      const nW = (gridW - 0.024) / 3;
      const nX = -gridW * 0.5 + nW * 0.5;
      if (totalPages > 1) {
        makeButton({ x: nX, y: navY, w: nW, h: 0.038, label: '< Prev', accent: '#64748b', onClick: () => { spawnPage = (spawnPage - 1 + totalPages) % totalPages; rebuildButtons(); } });
        makeButton({ x: nX + (nW + 0.012), y: navY, w: nW, h: 0.038, label: 'Rescan', accent: '#a855f7', onClick: () => discoverRepoModels('./assets/models/') });
        makeButton({ x: nX + 2 * (nW + 0.012), y: navY, w: nW, h: 0.038, label: 'Next >', accent: '#64748b', onClick: () => { spawnPage = (spawnPage + 1) % totalPages; rebuildButtons(); } });
      } else {
        makeButton({ x: 0, y: navY, w: nW * 1.3, h: 0.038, label: 'Scan assets/models', accent: '#a855f7', onClick: () => discoverRepoModels('./assets/models/') });
      }
      drawHeader(`${activeFolder} (${filtered.length}) — Page ${spawnPage + 1}/${totalPages}`);
    } else {
      const items = APP.importer?.getSelectableItems?.() || [];
      const sel = APP.importer?.getSelectedItem?.();
      const totalPages = Math.max(1, Math.ceil(Math.max(1, items.length) / ITEMS_PER_PAGE));
      scenePage = THREE.MathUtils.clamp(scenePage, 0, totalPages - 1);
      const slice = items.slice(scenePage * ITEMS_PER_PAGE, scenePage * ITEMS_PER_PAGE + ITEMS_PER_PAGE);

      const cellH = 0.064;
      const rowYs = [0.110, 0.036];
      slice.forEach((item, i) => {
        const col = i % cols, row = Math.floor(i / cols);
        const accent = item.type === 'spz' ? '#a855f7' : (item.type === 'vsplat' ? '#f59e0b' : '#38bdf8');
        makeButton({
          x: startX + col * (cellW + gapX),
          y: rowYs[row],
          w: cellW, h: cellH,
          label: item.label,
          sub: item.type.toUpperCase(),
          accent,
          active: sel?.id === item.id,
          onClick: () => { APP.importer?.selectItem(item.id); rebuildButtons(); }
        });
      });

      const tGap = 0.012;
      const r1Y = -0.040;
      const r1W = (gridW - tGap * 2) / 3;
      const r1X = -gridW * 0.5 + r1W * 0.5;
      const dragOn = !!APP.importer?.moveSelectedMode;

      makeButton({
        x: r1X, y: r1Y, w: r1W, h: 0.046,
        label: dragOn ? 'Drag: ON' : 'Drag: OFF', accent: '#22c55e', active: dragOn,
        onClick: () => {
          const next = APP.importer?.setMoveSelectedMode(!dragOn);
          APP.ui?.toast?.(next ? 'Drag ON — pinch or hold grip/trigger!' : 'Drag OFF');
          rebuildButtons();
        }
      });
      makeButton({
        x: r1X + (r1W + tGap), y: r1Y, w: r1W, h: 0.046, label: 'Size -', accent: '#38bdf8',
        onClick: () => { if (APP.importer?.scaleSelected(0.84)) drawHeader(`Scale: ${sel?.object?.scale?.x?.toFixed(2)}x`); }
      });
      makeButton({
        x: r1X + 2 * (r1W + tGap), y: r1Y, w: r1W, h: 0.046, label: 'Size +', accent: '#38bdf8',
        onClick: () => { if (APP.importer?.scaleSelected(1.19)) drawHeader(`Scale: ${sel?.object?.scale?.x?.toFixed(2)}x`); }
      });

      const r2Y = -0.098;
      const r2W = (gridW - tGap * 3) / 4;
      const r2X = -gridW * 0.5 + r2W * 0.5;
      makeButton({ x: r2X, y: r2Y, w: r2W, h: 0.046, label: 'Rot -45°', accent: '#f59e0b', onClick: () => APP.importer?.rotateSelectedY(-45) });
      makeButton({ x: r2X + (r2W + tGap), y: r2Y, w: r2W, h: 0.046, label: 'Rot +45°', accent: '#f59e0b', onClick: () => APP.importer?.rotateSelectedY(45) });
      makeButton({ x: r2X + 2 * (r2W + tGap), y: r2Y, w: r2W, h: 0.046, label: 'Reset', accent: '#64748b', onClick: () => APP.importer?.resetSelected() });
      makeButton({
        x: r2X + 3 * (r2W + tGap), y: r2Y, w: r2W, h: 0.046, label: 'Delete', accent: '#ef4444',
        onClick: () => {
          APP.importer?.deleteSelected((ent) => {
            const idx = APP.entities.indexOf(ent);
            if (idx >= 0) APP.entities.splice(idx, 1);
          });
          rebuildButtons();
        }
      });

      if (totalPages > 1) {
        makeButton({ x: -0.18, y: -0.150, w: 0.14, h: 0.036, label: '< Prev', accent: '#64748b', onClick: () => { scenePage = (scenePage - 1 + totalPages) % totalPages; rebuildButtons(); } });
        makeButton({ x: 0.18, y: -0.150, w: 0.14, h: 0.036, label: 'Next >', accent: '#64748b', onClick: () => { scenePage = (scenePage + 1) % totalPages; rebuildButtons(); } });
      }
      drawHeader(sel ? `Selected: ${sel.label} (${sel.object.scale.x.toFixed(2)}x)` : 'Tap any SPZ / VSplat / GLB');
    }

    // Footer row
    const utilY = -0.218;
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
        label: 'Close', accent: '#94a3b8',
        onClick: () => setVisible(false)
      }
    ];
    const uGap = 0.012;
    const uW = (gridW - uGap * (utilSpecs.length - 1)) / utilSpecs.length;
    const uStartX = -gridW * 0.5 + uW * 0.5;
    utilSpecs.forEach((spec, idx) => {
      makeButton({
        x: uStartX + idx * (uW + uGap), y: utilY, w: uW, h: 0.052,
        label: spec.label, accent: spec.accent, active: !!spec.active, onClick: spec.onClick
      });
    });
  }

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
  const handHoverState = { left: null, right: null };
  const prevTrigger = { left: false, right: false };
  const pokePrevBtn = { left: null, right: null };
  const _tipPos = new THREE.Vector3(), _localTip = new THREE.Vector3();

  function setVisible(v) {
    group.visible = !!v;
    if (!group.visible) {
      hoverState.left = null; hoverState.right = null;
      handHoverState.left = null; handHoverState.right = null;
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
    if (headFwd.lengthSq() < 0.04 && APP.headUp) {
      headFwd.copy(APP.headUp);
      if ((APP.headFwd?.y || 0) < 0) headFwd.negate();
      headFwd.y = 0;
    }
    if (headFwd.lengthSq() < 1e-4) headFwd.set(0, 0, -1);
    headFwd.normalize();

    const rigY = APP.playerRig?.position?.y || 0;
    group.position.copy(headPos).addScaledVector(headFwd, 0.58);
    group.position.y = Math.max(rigY + 0.55, headPos.y - 0.14);
    group.lookAt(headPos.x, headPos.y, headPos.z);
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
      const slot = APP.hands?.[side], rayHelper = rays[side];
      hoverState[side] = null; handHoverState[side] = null;

      if (!slot?.active) {
        rayHelper.line.visible = false; rayHelper.dot.visible = false;
        prevTrigger[side] = false; pokePrevBtn[side] = null;
        continue;
      }

      if (slot.isController && !slot.isHand) {
        const origin = slot.rayOrigin || slot.pos;
        const dir = slot.rayDir || new THREE.Vector3(0, 0, -1).applyQuaternion(slot.quat);
        raycaster.set(origin, dir); raycaster.far = 3.5;
        const hits = raycaster.intersectObjects(meshes, false);
        if (hits.length) {
          const hit = hits[0], btn = buttons.find((b) => b.mesh === hit.object);
          if (btn) {
            hoverState[side] = btn; hoveredSet.add(btn);
            const pa = rayHelper.line.geometry.attributes.position;
            pa.setXYZ(0, origin.x, origin.y, origin.z); pa.setXYZ(1, hit.point.x, hit.point.y, hit.point.z);
            pa.needsUpdate = true;
            rayHelper.line.visible = true; rayHelper.dot.position.copy(hit.point); rayHelper.dot.visible = true;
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

      rayHelper.line.visible = false; rayHelper.dot.visible = false;
      const idxTip = slot.xrHand?.joints?.['index-finger-tip'];
      let pokedBtn = null;
      if (idxTip?.visible) {
        idxTip.getWorldPosition(_tipPos);
        _localTip.copy(_tipPos); group.worldToLocal(_localTip);
        if (Math.abs(_localTip.z) < 0.06) {
          for (const btn of buttons) {
            if (Math.abs(_localTip.x - btn.mesh.position.x) <= btn.w * 0.52 &&
                Math.abs(_localTip.y - btn.mesh.position.y) <= btn.h * 0.52) {
              hoveredSet.add(btn); handHoverState[side] = btn;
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
    discoverRepoModels,
    summonInFrontOfUser,
    toggle: () => { if (!group.visible) summonInFrontOfUser(true); else setVisible(false); },
    setVisible,
    isVisible: () => group.visible,
    isControllerHovering: (side) => !!hoverState[side],
    isHandHovering: (side) => !!handHoverState[side],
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
  discoverRepoModels('./assets/models/').catch(() => {});
  rebuildButtons();
  return api;
}