// visuals.js — Realistic dynamic lighting, soft shadows, textured PBR ground & sky dome
// (with AR shadow-catcher), real normal/roughness mapping, & per-pixel Motion + Depth Blur.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// Real screen-space velocity motion blur (no dead prev-frame texture needed)
const MotionBlurShader = {
  uniforms: {
    tDiffuse: { value: null },
    uVelocity: { value: new THREE.Vector2(0, 0) },
    uStrength: { value: 0.75 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uVelocity;
    uniform float uStrength;
    varying vec2 vUv;

    void main() {
      vec4 cur = texture2D(tDiffuse, vUv);
      vec2 vel = uVelocity * uStrength;
      float spd = length(vel);
      if (spd < 0.0008) {
        gl_FragColor = cur;
        return;
      }
      vec2 dir = vel / spd * min(spd, 0.038);
      vec4 sum = vec4(0.0);
      const int SAMPLES = 9;
      for (int i = 0; i < SAMPLES; i++) {
        float t = (float(i) / float(SAMPLES - 1)) - 0.5;
        vec2 suv = clamp(vUv + dir * t, vec2(0.001), vec2(0.999));
        sum += texture2D(tDiffuse, suv);
      }
      gl_FragColor = sum / float(SAMPLES);
    }
  `
};

function createProceduralSurfaceMaps() {
  const size = 256;
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size; roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  const rImg = rCtx.createImageData(size, size);

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size; albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d');
  const aImg = aCtx.createImageData(size, size);

  const heights = new Float32Array(size * size);
  let seed = 4242;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  for (let i = 0; i < heights.length; i++) heights[i] = rand();

  const smooth = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          sum += heights[((y + dy + size) % size) * size + ((x + dx + size) % size)];
        }
      }
      // Subtle tile / stone variation
      const tileEdge = (x % 64 < 2 || y % 64 < 2) ? -0.18 : 0.0;
      const h = sum / 9 + tileEdge;
      smooth[y * size + x] = h;

      const rVal = Math.max(80, Math.min(255, Math.round(165 + h * 75)));
      const p = (y * size + x) * 4;
      rImg.data[p] = rVal; rImg.data[p + 1] = rVal; rImg.data[p + 2] = rVal; rImg.data[p + 3] = 255;

      const shade = Math.max(60, Math.min(230, Math.round(145 + h * 48)));
      aImg.data[p] = shade; aImg.data[p + 1] = shade + 4; aImg.data[p + 2] = shade + 10; aImg.data[p + 3] = 255;
    }
  }
  rCtx.putImageData(rImg, 0, 0);
  aCtx.putImageData(aImg, 0, 0);

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(3, 3);

  const detailAlbedoMap = new THREE.CanvasTexture(albedoCanvas);
  detailAlbedoMap.colorSpace = THREE.SRGBColorSpace;
  detailAlbedoMap.wrapS = detailAlbedoMap.wrapT = THREE.RepeatWrapping;
  detailAlbedoMap.repeat.set(16, 16);

  const normCanvas = document.createElement('canvas');
  normCanvas.width = size; normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d');
  const nImg = nCtx.createImageData(size, size);
  const strength = 2.6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = smooth[y * size + ((x - 1 + size) % size)];
      const hR = smooth[y * size + ((x + 1) % size)];
      const hU = smooth[((y - 1 + size) % size) * size + x];
      const hD = smooth[((y + 1) % size) * size + x];
      const nx = (hL - hR) * strength, ny = (hU - hD) * strength, nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      const p = (y * size + x) * 4;
      nImg.data[p] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  const normalMap = new THREE.CanvasTexture(normCanvas);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(3, 3);

  const floorRough = roughnessMap.clone();
  floorRough.repeat.set(16, 16);
  floorRough.needsUpdate = true;

  const floorNormal = normalMap.clone();
  floorNormal.repeat.set(16, 16);
  floorNormal.needsUpdate = true;

  return { roughnessMap, normalMap, detailAlbedoMap, floorRough, floorNormal };
}

function createSkyDome() {
  const geo = new THREE.SphereGeometry(60, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: new THREE.Color(0x1e3a5f) },
      uHorizonColor: { value: new THREE.Color(0x94a3b8) },
      uGroundColor: { value: new THREE.Color(0x1e293b) }
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uTopColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      varying vec3 vWorldPos;
      void main() {
        float h = normalize(vWorldPos).y;
        vec3 col = h >= 0.0
          ? mix(uHorizonColor, uTopColor, pow(clamp(h, 0.0, 1.0), 0.55))
          : mix(uHorizonColor, uGroundColor, pow(clamp(-h, 0.0, 1.0), 0.45));
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.userData.skipRealism = true;
  mesh.renderOrder = -50;
  return mesh;
}

export class VisualsManager {
  constructor({ renderer, scene, camera, isQuest = false }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.isQuest = isQuest;

    this.settings = {
      shadows: true,
      dynamicSun: true,
      depthBlur: true,
      motionBlur: true,
      exposure: 1.12,
      focusDist: 1.35,
      aperture: 0.0028,
      motionStrength: 0.85
    };

    // 1. Filmic Tone Mapping & Soft Shadows
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = this.settings.exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 2. Realistic PBR Environment Map
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new RoomEnvironment();
    this._envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = this._envRT.texture;
    scene.environmentIntensity = 1.25;
    pmrem.dispose();
    envScene.dispose?.();

    // 3. Natural Sky Dome & Subtle Atmospheric Fog
    this.skyDome = createSkyDome();
    scene.add(this.skyDome);
    scene.fog = new THREE.FogExp2(0x64748b, 0.018);

    // 4. Dynamic Three-Point Natural Lighting
    this.hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x334155, 0.95);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.85);
    this.sunLight.position.set(3.2, 5.4, 2.8);
    this.sunLight.castShadow = true;
    const shadowSize = isQuest ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.sunLight.shadow.camera.near = 0.4;
    this.sunLight.shadow.camera.far = 22;
    const d = 4.5;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.02;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x93c5fd, 0.85);
    this.rimLight.position.set(-3.2, 2.8, -3.5);
    scene.add(this.rimLight);

    // 5. Procedural Maps + Textured PBR Ground Floor (VR) + ShadowCatcher (AR)
    this.maps = createProceduralSurfaceMaps();
    this.maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 4);
    this.maps.detailAlbedoMap.anisotropy = this.maxAniso;
    this.maps.floorNormal.anisotropy = this.maxAniso;
    this.maps.floorRough.anisotropy = this.maxAniso;

    this.vrFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(36, 36),
      new THREE.MeshStandardMaterial({
        map: this.maps.detailAlbedoMap,
        normalMap: this.maps.floorNormal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughnessMap: this.maps.floorRough,
        roughness: 0.78,
        metalness: 0.06,
        envMapIntensity: 0.9
      })
    );
    this.vrFloor.rotation.x = -Math.PI * 0.5;
    this.vrFloor.position.y = 0;
    this.vrFloor.receiveShadow = true;
    this.vrFloor.userData.skipRealism = true;
    scene.add(this.vrFloor);

    this.arShadowFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.ShadowMaterial({ opacity: 0.52 })
    );
    this.arShadowFloor.rotation.x = -Math.PI * 0.5;
    this.arShadowFloor.position.y = 0.001;
    this.arShadowFloor.receiveShadow = true;
    this.arShadowFloor.visible = false;
    this.arShadowFloor.userData.skipRealism = true;
    scene.add(this.arShadowFloor);

    // 6. Desktop Post-Processing (Depth Blur + Motion Blur)
    this._prevCamPos = new THREE.Vector3();
    this._prevCamQuat = new THREE.Quaternion();
    this._hasPrevCam = false;
    this._sunAngle = 0.65;
    this._initPostProcessing();
  }

  _initPostProcessing() {
    const w = Math.max(1, innerWidth);
    const h = Math.max(1, innerHeight);
    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);

    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.bokehPass = new BokehPass(this.scene, this.camera, {
      focus: this.settings.focusDist,
      aperture: this.settings.aperture,
      maxblur: 0.014
    });
    this.bokehPass.enabled = this.settings.depthBlur;
    this.composer.addPass(this.bokehPass);

    this.motionPass = new ShaderPass(MotionBlurShader);
    this.motionPass.uniforms.uStrength.value = this.settings.motionStrength;
    this.motionPass.enabled = this.settings.motionBlur;
    this.composer.addPass(this.motionPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  enhanceObject(root) {
    if (!root) return root;
    root.traverse((obj) => {
      if (!obj.isMesh || obj.userData?.isVsplat || obj.userData?.skipRealism) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.frustumCulled = false;

      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m || m.isShaderMaterial || m.isMeshBasicMaterial) continue;

        if (m.map) { m.map.colorSpace = THREE.SRGBColorSpace; m.map.anisotropy = this.maxAniso; m.map.needsUpdate = true; }
        if (m.normalMap) m.normalMap.anisotropy = this.maxAniso;
        if (m.roughnessMap) m.roughnessMap.anisotropy = this.maxAniso;

        if (!m.normalMap && m.isMeshStandardMaterial) {
          m.normalMap = this.maps.normalMap;
          m.normalScale = new THREE.Vector2(0.42, 0.42);
        }
        if (!m.roughnessMap && m.isMeshStandardMaterial) {
          m.roughnessMap = this.maps.roughnessMap;
          if (m.roughness === undefined || m.roughness > 0.85) m.roughness = 0.48;
        }
        if ('envMapIntensity' in m) {
          m.envMapIntensity = Math.max(m.envMapIntensity || 1.0, 1.38);
        }
        m.needsUpdate = true;
      }
    });
    return root;
  }

  setShadowsEnabled(v) {
    this.settings.shadows = !!v;
    this.sunLight.castShadow = this.settings.shadows;
    this.renderer.shadowMap.enabled = this.settings.shadows;
  }

  setDepthBlurEnabled(v) {
    this.settings.depthBlur = !!v;
    if (this.bokehPass) this.bokehPass.enabled = this.settings.depthBlur;
  }

  setMotionBlurEnabled(v) {
    this.settings.motionBlur = !!v;
    if (this.motionPass) this.motionPass.enabled = this.settings.motionBlur;
  }

  setExposure(v) {
    this.settings.exposure = Number(v) || 1.0;
    this.renderer.toneMappingExposure = this.settings.exposure;
  }

  setHasSpzScene(hasSpz) {
    // When an SPZ room is loaded in VR, hide the synthetic sky/floor so SPZ isn't occluded
    const showEnv = !hasSpz && !this._isAR;
    this.vrFloor.visible = showEnv;
    this.skyDome.visible = showEnv;
    this.arShadowFloor.visible = !showEnv;
  }

  setARMode(isAR) {
    this._isAR = !!isAR;
    this.vrFloor.visible = !isAR && !this._hasSpz;
    this.skyDome.visible = !isAR && !this._hasSpz;
    this.arShadowFloor.visible = isAR || !!this._hasSpz;
    this.scene.fog = isAR ? null : new THREE.FogExp2(0x64748b, 0.018);
  }

  update(dt, headPos, headFwd, entities = []) {
    if (this.settings.dynamicSun) {
      this._sunAngle += dt * 0.08;
    }

    const cx = headPos ? Math.round(headPos.x * 4) * 0.25 : 0;
    const cz = headPos ? Math.round(headPos.z * 4) * 0.25 : 0;
    const sunX = Math.cos(this._sunAngle) * 3.8;
    const sunZ = Math.sin(this._sunAngle) * 3.8;

    this.sunLight.position.set(cx + sunX, 5.4, cz + sunZ);
    this.sunLight.target.position.set(cx, 0, cz);
    this.sunLight.target.updateMatrixWorld();
    this.arShadowFloor.position.set(cx, 0.001, cz);

    if (headPos) {
      this.skyDome.position.set(headPos.x, 0, headPos.z);
    }

    // Smooth auto-focus Depth Blur onto nearest object in front of camera
    if (this.bokehPass?.enabled && headPos && headFwd) {
      let targetFocus = 1.4;
      let bestScore = Infinity;
      const toObj = new THREE.Vector3();
      for (let i = 0; i < entities.length; i++) {
        const e = entities[i];
        if (!e?.group?.parent) continue;
        toObj.subVectors(e.group.position, headPos);
        const dist = toObj.length();
        if (dist < 0.2 || dist > 10) continue;
        const align = toObj.dot(headFwd) / dist;
        if (align > 0.65) {
          const score = dist * (1.25 - align);
          if (score < bestScore) { bestScore = score; targetFocus = dist; }
        }
      }
      this.settings.focusDist += (targetFocus - this.settings.focusDist) * Math.min(1, dt * 8.0);
      this.bokehPass.uniforms.focus.value = this.settings.focusDist;
    }

    // Screen-space camera velocity for Motion Blur
    if (this.motionPass?.enabled && !this.renderer.xr.isPresenting) {
      if (!this._hasPrevCam) {
        this._prevCamPos.copy(this.camera.position);
        this._prevCamQuat.copy(this.camera.quaternion);
        this._hasPrevCam = true;
      } else {
        const dq = this.camera.quaternion.clone().multiply(this._prevCamQuat.clone().invert());
        const eul = new THREE.Euler().setFromQuaternion(dq, 'YXZ');
        const dp = this.camera.position.clone().sub(this._prevCamPos);
        const rightMove = dp.dot(new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion));
        const upMove = dp.dot(new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion));

        const vx = THREE.MathUtils.clamp(-eul.y * 0.65 - rightMove * 0.35, -0.05, 0.05);
        const vy = THREE.MathUtils.clamp(eul.x * 0.65 - upMove * 0.35, -0.05, 0.05);
        this.motionPass.uniforms.uVelocity.value.lerp(new THREE.Vector2(vx, vy), 0.55);

        this._prevCamPos.copy(this.camera.position);
        this._prevCamQuat.copy(this.camera.quaternion);
      }
    }
  }

  render() {
    const usePost = !this.renderer.xr.isPresenting && (this.settings.depthBlur || this.settings.motionBlur) && this.composer;
    if (usePost) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  resize(w, h) {
    if (!this.composer) return;
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
  }

  dispose() {
    this._envRT?.dispose();
    this.composer?.dispose?.();
    this.maps.roughnessMap.dispose();
    this.maps.normalMap.dispose();
    this.maps.detailAlbedoMap.dispose();
    this.maps.floorRough.dispose();
    this.maps.floorNormal.dispose();
  }
}