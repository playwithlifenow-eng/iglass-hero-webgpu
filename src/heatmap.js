import * as THREE from 'three/webgpu';
import {
  texture, uv, uniform,
  float, vec2, vec3, vec4,
  abs, add, sub, mul, div,
  smoothstep, mix, sin, cos, fract, floor, dot,
  max as tslMax, min as tslMin,
  clamp as tslClamp,
  Fn,
} from 'three/tsl';

const hash = Fn(([p]) => {
  return fract(sin(add(mul(p.x, float(127.1)), mul(p.y, float(311.7)))).mul(43758.5453));
});

const valueNoise2D = Fn(([st]) => {
  const i = floor(st);
  const f = fract(st);
  const a = hash(i);
  const b = hash(add(i, vec2(1.0, 0.0)));
  const c = hash(add(i, vec2(0.0, 1.0)));
  const d = hash(add(i, vec2(1.0, 1.0)));
  const u = mul(f, mul(f, sub(float(3.0), mul(float(2.0), f))));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

export function createHeatmap(scene) {
  const loader = new THREE.TextureLoader();
  const maskTex = loader.load('/iglass_mask.png');
  maskTex.minFilter = THREE.LinearFilter;
  maskTex.magFilter = THREE.LinearFilter;

  const uProgress = uniform(0.0);

  const material = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
  });

  const uvCoord = uv();
  const maskNode = texture(maskTex, uvCoord);
  const maskValue = maskNode.r;

  const noiseVal = valueNoise2D(mul(uvCoord, float(8.0)));
  const threshold = add(mul(uProgress, float(1.4)), mul(noiseVal, float(0.3)));
  const dissolveEdge = smoothstep(sub(threshold, float(0.15)), threshold, maskValue);

  const edgeBand = mul(
    smoothstep(sub(threshold, float(0.2)), sub(threshold, float(0.05)), maskValue),
    sub(float(1.0), smoothstep(sub(threshold, float(0.05)), threshold, maskValue))
  );

  const colorCold  = vec3(0.15, 0.02, 0.0);
  const colorWarm  = vec3(0.9, 0.25, 0.02);
  const colorAmber = vec3(1.0, 0.65, 0.15);
  const colorHot   = vec3(1.0, 0.95, 0.85);

  const rampColor = mix(
    mix(colorCold, colorWarm, smoothstep(float(0.0), float(0.3), dissolveEdge)),
    mix(colorAmber, colorHot, smoothstep(float(0.5), float(0.95), dissolveEdge)),
    smoothstep(float(0.25), float(0.6), dissolveEdge)
  );

  const edgeGlowColor = mul(colorHot, edgeBand);
  const finalColor = add(mul(rampColor, dissolveEdge), mul(edgeGlowColor, float(2.0)));
  const alpha = mul(dissolveEdge, maskValue);

  material.colorNode = vec3(0, 0, 0);
  material.emissiveNode = add(
    mul(finalColor, dissolveEdge),
    mul(edgeGlowColor, float(4.0))
  );
  material.opacityNode = tslClamp(alpha, float(0.0), float(1.0));

  const planeWidth = 12;
  const planeHeight = planeWidth / 3.7;
  const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.01;
  scene.add(mesh);

  function update(progress) {
    uProgress.value = progress;
  }

  return { mesh, update };
}
