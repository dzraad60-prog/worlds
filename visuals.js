// visuals.js — Realistic dynamic lighting, soft shadows (including AR floor shadow-catcher),
// procedural PBR micro-normal/roughness mapping, & desktop Depth Blur + Motion Blur passes.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const MotionBlurShader = {
  uniforms: {
    tDiffuse: { value: null },
    tPrev: { value: null },
    uVelocity: { value: new THREE.Vector2(0, 0) },
    uStrength: { value: 0.42 }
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
    uniform sampler2D tPrev;
    uniform vec2 uVelocity;
    uniform float uStrength;
    varying vec2 vUv;

    void main() {
      vec4 cur = texture2D(tDiffuse, vUv);
      float speed = length(uVelocity);
      if (uStrength <= 0.001 || speed < 0.0005) {
        gl_FragColor = cur;
        return;
      }
      vec2 dir = clamp(uVelocity * uStrength, vec2(-0.025), vec2(0.025));
      vec4 accum = cur;
      const int SAMPLES = 5;
      for (int i = 1; i < SAMPLES; i++) {
        float t = float(i) / float(SAMPLES - 1);
        vec2 suv = clamp(vUv - dir * t, vec2(0.001), vec2(0.999));
        accum += texture2D(tDiffuse, suv);
      }
      vec4 directional = accum / float(SAMPLES);
      vec4 prev = texture2D(tPrev, vUv);
      float trail = clamp(speed * 14.0, 0.0, 0.35) * uStrength;
      gl_FragColor = mix(directional, prev, trail);
    }
  `
};

function createProceduralSurfaceMaps() {
  const size = 256;

  // 1. Subtle micro-grain roughness map (breaks flat plastic look into realistic satin/stone/metal feel)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d');
  const rImg = rCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < heights.length; i++) {
    heights[i] = rand();
  }
  // Smooth 1-pass box blur so grain is natural & organic
  const smooth = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const sx = (x + dx + size) % size;
          const sy = (y + dy + size) % size;
          sum += heights[sy * size + sx];
        }
      }
      const h = sum / 9;
      smooth[y * size + x] = h;
      const val = Math.round(185 + h * 65);
      const p = (y * size + x) * 4;
      rImg.data[p] = val;
      rImg.data[p + 1] = val;
      rImg.data[p + 2] = val;
      rImg.data[p + 3] = 255;
    }
  }
  rCtx.putImageData(rImg, 0, 0);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(3, 3);

  // 2. Matching tangent-space micro normal map
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d');
  const nImg = nCtx.createImageData(size, size);
  const strength = 1.6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = smooth[y * size + ((x - 1 + size) % size)];
      const hR = smooth[y * size + ((x + 1) % size)];
      const hU = smooth[((y - 1 + size) % size) * size + x];
      const hD = smooth[((y + 1) % size) * size + x];
      const nx = (hL - hR) * strength;
      const ny = (hU - hD) * strength;
      const nz = 1.0;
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

  return { roughnessMap, normalMap };
}

export class VisualsManager {
  constructor({ renderer, scene, camera, isQuest = false }) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.isQuest = isQuest;

    this.settings = {
      shadows: true,
      depthBlur: !isQuest,
      motionBlur: !isQuest,
      exposure: 1.08,
      focusDist: 1.4,
      aperture: 0.00018,
      motionStrength: 0.45
    };

    // 1. Filmic Tone Mapping & Shadows
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = this.settings.exposure;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 2. Realistic PBR IBL Environment Map
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new RoomEnvironment();
    this._envRT = pmrem.fromScene(envScene, 0.04);
    scene.environment = this._envRT.texture;
    scene.environmentIntensity = 0.95;
    pmrem.dispose();
    envScene.dispose?.();

    // 3. Dynamic Three-Point Natural Lighting
    this.hemiLight = new THREE.HemisphereLight(0xf1f5f9, 0x334155, 0.72);
    scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4e6, 2.15);
    this.sunLight.position.set(3.2, 5.8, 3.0);
    this.sunLight.castShadow = true;
    const shadowSize = isQuest ? 1024 : 2048;
    this.sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    this.sunLight.shadow.camera.near = 0.4;
    this.sunLight.shadow.camera.far = 20;
    const d = 4.5;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.022;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0xbae6fd, 0.65);
    this.rimLight.position.set(-3.0, 2.8, -3.5);
    scene.add(this.rimLight);

    // 4. Floor Shadow Catcher (subtle in VR, pure ShadowMaterial in AR passthrough)
    this.shadowFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.ShadowMaterial({ opacity: 0.42 })
    );
    this.shadowFloor.rotation.x = -Math.PI * 0.5;
    this.shadowFloor.position.y = 0.001;
    this.shadowFloor.receiveShadow = true;
    this.shadowFloor.renderOrder = -1;
    scene.add(this.shadowFloor);

    // 5. Procedural Normal + Roughness Maps
    this.maps = createProceduralSurfaceMaps();
    this.maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy?.() || 4);

    // 6. Desktop Post-Processing (Depth Blur + Motion Blur)
    this._prevCamPos = new THREE.Vector3();
    this._prevCamQuat = new THREE.Quaternion();
    this._hasPrevCam = false;
    this._prevFrameRT = null;
    this.composer = null;
    this.bokehPass = null;
    this.motionPass = null;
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

    // Depth Blur (Depth of Field)
    this.bokehPass = new BokehPass(this.scene, this.camera, {
      focus: this.settings.focusDist,
      aperture: this.settings.aperture,
      maxblur: 0.0065
    });
    this.bokehPass.enabled = this.settings.depthBlur;
    this.composer.addPass(this.bokehPass);

    // Motion Blur
    this._prevFrameRT = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter
    });
    this.motionPass = new ShaderPass(MotionBlurShader);
    this.motionPass.uniforms.tPrev.value = this._prevFrameRT.texture;
    this.motionPass.uniforms.uStrength.value = this.settings.motionStrength;
    this.motionPass.enabled = this.settings.motionBlur;
    this.composer.addPass(this.motionPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  /**
   * Upgrades materials on any spawned primitive or imported GLB with realistic
   * micro-normal/roughness mapping, anisotropic texture filtering, & shadow casting.
   */
  enhanceObject(root) {
    if (!root) return root;
    root.traverse((obj) => {
      if (!obj.isMesh || obj.userData?.isVsplat || obj.userData?.skipRealism) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (!m || m.isShaderMaterial || m.isMeshBasicMaterial) continue;

        if (m.map) {
          m.map.colorSpace = THREE.SRGBColorSpace;
          m.map.anisotropy = this.maxAniso;
          m.map.needsUpdate = true;
        }
        if (m.normalMap) m.normalMap.anisotropy = this.maxAniso;
        if (m.roughnessMap) m.roughnessMap.anisotropy = this.maxAniso;

        if (!m.normalMap && m.isMeshStandardMaterial) {
          m.normalMap = this.maps.normalMap;
          m.normalScale = new THREE.Vector2(0.18, 0.18);
        }
        if (!m.roughnessMap && m.isMeshStandardMaterial) {
          m.roughnessMap = this.maps.roughnessMap;
          if (m.roughness === undefined || m.roughness > 0.85) m.roughness = 0.52;
        }
        if ('envMapIntensity' in m) {
          m.envMapIntensity = Math.max(m.envMapIntensity || 1.0, 1.2);
        }
        m.needsUpdate = true;
      }
    });
    return root;
  }

  setShadowsEnabled(v) {
    this.settings.shadows = !!v;
    this.sunLight.castShadow = this.settings.shadows;
    this.shadowFloor.visible = this.settings.shadows;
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

  setARMode(isAR) {
    this.shadowFloor.material.opacity = isAR ? 0.48 : 0.36;
    this.scene.environmentIntensity = isAR ? 0.85 : 0.95;
  }

  update(dt, headPos, headFwd, entities = []) {
    // Keep shadow frustum centered near user so shadows stay razor-sharp when walking
    if (headPos && this.settings.shadows) {
      const cx = Math.round(headPos.x * 4) * 0.25;
      const cz = Math.round(headPos.z * 4) * 0.25;
      this.sunLight.position.set(cx + 3.2, 5.8, cz + 3.0);
      this.sunLight.target.position.set(cx, 0, cz);
      this.sunLight.target.updateMatrixWorld();
      this.shadowFloor.position.set(cx, 0.001, cz);
    }

    // Auto-focus Depth Blur smoothly onto nearest object in front of camera
    if (this.bokehPass?.enabled && headPos && headFwd) {
      let targetFocus = 1.6;
      let bestScore = Infinity;
      const toObj = new THREE.Vector3();
      for (let i = 0; i < entities.length; i++) {
        const e = entities[i];
        if (!e?.group?.parent) continue;
        toObj.subVectors(e.group.position, headPos);
        const dist = toObj.length();
        if (dist < 0.2 || dist > 12) continue;
        const align = toObj.dot(headFwd) / dist;
        if (align > 0.72) {
          const score = dist * (1.2 - align);
          if (score < bestScore) { bestScore = score; targetFocus = dist; }
        }
      }
      this.settings.focusDist += (targetFocus - this.settings.focusDist) * Math.min(1, dt * 6.0);
      this.bokehPass.uniforms.focus.value = this.settings.focusDist;
    }

    // Compute camera angular/linear velocity for Motion Blur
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
        this.motionPass.uniforms.uVelocity.value.set(
          THREE.MathUtils.clamp(-eul.y * 0.45 + rightMove * 0.25, -0.05, 0.05),
          THREE.MathUtils.clamp(eul.x * 0.45 + upMove * 0.25, -0.05, 0.05)
        );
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
    this._prevFrameRT?.setSize(w, h);
  }

  dispose() {
    this._envRT?.dispose();
    this._prevFrameRT?.dispose();
    this.composer?.dispose?.();
    this.maps.roughnessMap.dispose();
    this.maps.normalMap.dispose();
  }
}