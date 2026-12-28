// Relights the splat itself on the GPU: sun, hand lamp, gloss, and shadows cast onto splats.
import * as THREE from 'three';
import { dyno } from '@sparkjsdev/spark';

export function createSplatLight() {
  const u = {
    k: dyno.dynoVec3(new THREE.Vector3(0.6, 0.7, 0.35)), // light, shadow, gloss
    eye: dyno.dynoVec3(new THREE.Vector3(0, 1.5, 0)),
    lamp: dyno.dynoVec4(new THREE.Vector4()),            // xyz position, w strength
  };
  for (let i = 0; i < 4; i++) u['o' + i] = dyno.dynoVec4(new THREE.Vector4()); // xyz centre, w radius

  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    const d = new dyno.Dyno({
      inTypes: { gsplat: dyno.Gsplat, k: 'vec3', eye: 'vec3', lamp: 'vec4', o0: 'vec4', o1: 'vec4', o2: 'vec4', o3: 'vec4' },
      outTypes: { gsplat: dyno.Gsplat },
      globals: () => [dyno.unindent(`
        float rlShadow(vec3 p, vec3 L, vec4 o) {
          if (o.w <= 0.0) return 0.0;
          vec3 d = o.xyz - p;
          float t = dot(d, L);
          float cast = t > 0.0 ? 1.0 - smoothstep(o.w * 0.6, o.w * 1.5, length(d - L * t)) : 0.0;
          float contact = 1.0 - smoothstep(o.w * 0.5, o.w * 2.0, length(d));
          return max(cast, contact);
        }
      `)],
      statements: ({ inputs, outputs }) => dyno.unindentLines(`
        ${outputs.gsplat} = ${inputs.gsplat};
        vec3 p = ${inputs.gsplat}.center;
        vec3 s = ${inputs.gsplat}.scales;
        // a flat splat's shortest axis is its surface normal
        vec3 a = (s.x < s.y && s.x < s.z) ? vec3(1,0,0) : (s.y < s.z ? vec3(0,1,0) : vec3(0,0,1));
        vec3 V = normalize(${inputs.eye} - p);
        vec3 N = normalize(quatVec(${inputs.gsplat}.quaternion, a));
        if (dot(N, V) < 0.0) N = -N;
        vec3 L = normalize(vec3(0.5, 0.8, 0.35));
        float sh = max(max(rlShadow(p, L, ${inputs.o0}), rlShadow(p, L, ${inputs.o1})),
                       max(rlShadow(p, L, ${inputs.o2}), rlShadow(p, L, ${inputs.o3})));
        float lit = mix(1.0, 0.55 + 0.8 * max(dot(N, L), 0.0), ${inputs.k}.x);
        vec3 c = ${inputs.gsplat}.rgba.rgb * lit * (1.0 - sh * ${inputs.k}.y * 0.75);
        c += vec3(1.0, 0.95, 0.85) * pow(max(dot(N, normalize(L + V)), 0.0), 40.0) * ${inputs.k}.z * (1.0 - sh);
        vec3 h = ${inputs.lamp}.xyz - p;
        float fall = ${inputs.lamp}.w / (1.0 + 3.0 * dot(h, h));
        c += (${inputs.gsplat}.rgba.rgb + 0.08) * vec3(1.6, 1.0, 0.55) * fall * (0.3 + 0.7 * max(dot(N, normalize(h)), 0.0));
        ${outputs.gsplat}.rgba.rgb = c;
      `),
    });
    return { gsplat: d.apply({ gsplat, ...u }).gsplat };
  });

  let current = null, last = '', wait = 0;
  return {
    u,
    update(splat, dt) {
      if (!splat) { current = null; return; }
      if (splat !== current) { current = splat; splat.worldModifier = modifier; splat.updateGenerator(); last = ''; }
      wait -= dt;
      if (wait > 0) return;
      // only regenerate splats when something visibly changed
      const key = Object.values(u).map(x => x.value.toArray().map(n => Math.round(n * 20)).join()).join();
      if (key !== last) { last = key; wait = 0.05; splat.updateVersion(); }
    }
  };
}
