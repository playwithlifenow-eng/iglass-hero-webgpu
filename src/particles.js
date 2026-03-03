/**
 * Particle Systems for iGlass Hero — WebGPU/TSL version
 *
 * Architecture: CPU drives position/orientation per particle via instanceMatrix.
 * TSL handles fragment appearance (UV gradient, emissive output for MRT bloom).
 * Per-instance 'aIntensity' attribute modulates lifecycle/speed fade.
 */
import * as THREE from 'three/webgpu';
import {
  attribute, uv, float, vec2, vec3, vec4,
  abs, add, sub, mul, clamp as tslClamp,
  smoothstep, mix, min as tslMin, normalize,
  Fn, uniform,
} from 'three/tsl';

// ─── Shared constants ───
const BASE_DIR = new THREE.Vector3(-1.0, -1.2, -0.4).normalize();

// Pre-allocated reusable objects (avoid GC)
const _worldPos = new THREE.Vector3();
const _curVel = new THREE.Vector3();
const _velDir = new THREE.Vector3();
const _toCamera = new THREE.Vector3();
const _right = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _deadMat = new THREE.Matrix4().makeScale(0.0001, 0.0001, 0.0001).setPosition(0, -500, 0);

// ─── METEOR SYSTEM ───
const METEOR_COUNT = 1500;

function createMeteorMaterial() {
  // Per-instance intensity (float, written by CPU each frame)
  const aIntensity = attribute('aIntensity', 'float');

  // UV-based within-particle gradient
  const uvCoord = uv();
  const centered = sub(uvCoord, vec2(0.5, 0.5));

  // Radial falloff (elliptical: tight on X, softer on Y)
  const xDist = mul(abs(centered.x), float(4.0));
  const coreFalloff = sub(float(1.0), smoothstep(float(0.0), float(0.15), xDist));
  const bodyFalloff = sub(float(1.0), smoothstep(float(0.0), float(0.35), xDist));

  // Length falloff (bright head at UV.y=1, dim tail at UV.y=0)
  const lengthFade = mul(
    smoothstep(float(0.0), float(0.5), uvCoord.y),
    sub(float(1.0), smoothstep(float(0.7), float(1.0), uvCoord.y))
  );
  const headGlow = mul(smoothstep(float(0.5), float(0.9), uvCoord.y), coreFalloff);

  // Three-stop color ramp
  const colorTail = vec3(0.9, 0.25, 0.02);
  const colorBody = vec3(1.0, 0.6, 0.15);
  const colorHead = vec3(1.0, 0.95, 0.85);

  const colorResult = add(
    add(
      mul(colorTail, bodyFalloff),
      mul(sub(colorBody, colorTail), lengthFade)
    ),
    mul(sub(colorHead, colorBody), headGlow)
  );

  // Alpha: body envelope + head glow, modulated by per-instance intensity
  const alpha = mul(
    tslMin(
      add(
        add(mul(bodyFalloff, lengthFade, float(2.5)), mul(headGlow, float(3.0))),
        mul(coreFalloff, smoothstep(float(0.0), float(0.7), uvCoord.y), float(1.5))
      ),
      float(1.5)
    ),
    aIntensity
  );

  const material = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
  });

  // Black diffuse — all light comes from emissive
  material.colorNode = vec3(0, 0, 0);
  // Emissive drives MRT bloom channel
  material.emissiveNode = mul(colorResult, alpha);
  material.opacityNode = alpha;

  return material;
}

export function createMeteorSystem(scene, camera) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = createMeteorMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, METEOR_COUNT);
  mesh.frustumCulled = false;

  // Per-instance data (CPU-side arrays)
  const spawnPos = new Float32Array(METEOR_COUNT * 3);
  const velocity = new Float32Array(METEOR_COUNT * 3);
  const birth    = new Float32Array(METEOR_COUNT);
  const life     = new Float32Array(METEOR_COUNT);
  const scale    = new Float32Array(METEOR_COUNT);
  const intensity = new Float32Array(METEOR_COUNT); // per-instance attribute

  // Instanced buffer attribute for fragment shader
  const intensityAttr = new THREE.InstancedBufferAttribute(intensity, 1);
  geometry.setAttribute('aIntensity', intensityAttr);

  function initParticle(i, time) {
    life[i] = 1.8 + Math.random() * 2.0;
    birth[i] = time;
    scale[i] = 0.6 + Math.random() * 1.2;

    spawnPos[i*3+0] = 4 + Math.random() * 16;
    spawnPos[i*3+1] = 5 + Math.random() * 14;
    spawnPos[i*3+2] = -6 + Math.random() * 12;

    const speed = 4.0 + Math.random() * 6.0;
    const v = 0.2;
    velocity[i*3+0] = (BASE_DIR.x + (Math.random()-0.5)*v) * speed;
    velocity[i*3+1] = (BASE_DIR.y + (Math.random()-0.5)*v) * speed;
    velocity[i*3+2] = (BASE_DIR.z + (Math.random()-0.5)*v) * speed;
  }

  // Pre-populate with staggered births
  for (let i = 0; i < METEOR_COUNT; i++) {
    initParticle(i, 0);
    birth[i] = -Math.random() * life[i]; // pre-spawned
    mesh.setMatrixAt(i, _deadMat);
  }
  mesh.instanceMatrix.needsUpdate = true;

  scene.add(mesh);

  let nextIdx = 0;
  const SPAWN_RATE = 250;

  function update(time, delta, cam) {
    const camPos = cam.position;

    // Recycle dead particles
    const toSpawn = Math.floor(SPAWN_RATE * delta);
    for (let n = 0; n < toSpawn; n++) {
      const i = nextIdx % METEOR_COUNT;
      nextIdx++;
      const age = time - birth[i];
      if (age < life[i]) continue; // still alive
      initParticle(i, time);
    }

    // Update all particles
    for (let i = 0; i < METEOR_COUNT; i++) {
      const age = time - birth[i];

      // Dead or unborn → hide
      if (age < 0 || age > life[i]) {
        mesh.setMatrixAt(i, _deadMat);
        intensity[i] = 0;
        continue;
      }

      // World position: spawn + velocity*age + gravity
      _worldPos.set(
        spawnPos[i*3+0] + velocity[i*3+0] * age,
        spawnPos[i*3+1] + velocity[i*3+1] * age - 0.4 * age * age,
        spawnPos[i*3+2] + velocity[i*3+2] * age
      );

      // Current velocity (including gravity)
      _curVel.set(
        velocity[i*3+0],
        velocity[i*3+1] - 0.8 * age,
        velocity[i*3+2]
      );
      const speed = _curVel.length();

      // Billboard orientation
      if (speed > 0.001) {
        _velDir.copy(_curVel).divideScalar(speed);
      } else {
        _velDir.set(0, -1, 0);
      }

      _toCamera.subVectors(camPos, _worldPos).normalize();
      _right.crossVectors(_toCamera, _velDir).normalize();

      // Guard against degenerate cross (camera aligned with velocity)
      if (_right.lengthSq() < 0.001) {
        _right.set(1, 0, 0);
      }
      _forward.crossVectors(_right, _velDir).normalize();

      // Scale: width × streakLength
      const width = 0.04 * scale[i];
      const streakLength = (0.3 + 0.8 * Math.min(speed / 6, 1)) * scale[i];
      _scale.set(width, streakLength, 0.001);

      // Build instance matrix
      _mat.makeBasis(_right, _velDir, _forward);
      _mat.scale(_scale);
      _mat.setPosition(_worldPos);
      mesh.setMatrixAt(i, _mat);

      // Per-instance intensity: lifecycle fade × speed factor
      const lifeRatio = age / life[i];
      const fadeIn  = Math.min(lifeRatio / 0.05, 1);
      const fadeOut = Math.max(1 - (lifeRatio - 0.7) / 0.3, 0);
      const speedFactor = Math.min(Math.max(speed / 6, 0.3), 1);
      intensity[i] = fadeIn * fadeOut * speedFactor;
    }

    mesh.instanceMatrix.needsUpdate = true;
    intensityAttr.needsUpdate = true;
  }

  return { mesh, update };
}

// ─── AMBIENT GLOW SYSTEM ───
const GLOW_COUNT = 200;

function createGlowMaterial() {
  const aIntensity = attribute('aIntensity', 'float');
  const uvCoord = uv();

  // Circular soft glow
  const dist = mul(sub(uvCoord, vec2(0.5, 0.5)).length(), float(2.0));
  const glow = mul(
    sub(float(1.0), smoothstep(float(0.0), float(1.0), dist)),
    sub(float(1.0), smoothstep(float(0.0), float(1.0), dist))
  );

  const glowColor = mix(vec3(1.0, 0.4, 0.05), vec3(1.0, 0.7, 0.3), glow);
  const alpha = mul(mul(glow, aIntensity), float(0.12));

  const material = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    roughness: 1.0,
    metalness: 0.0,
  });

  material.colorNode = vec3(0, 0, 0);
  material.emissiveNode = mul(glowColor, alpha);
  material.opacityNode = alpha;

  return material;
}

export function createGlowSystem(scene, camera) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const material = createGlowMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, GLOW_COUNT);
  mesh.frustumCulled = false;

  const spawnPos = new Float32Array(GLOW_COUNT * 3);
  const velocity = new Float32Array(GLOW_COUNT * 3);
  const birth = new Float32Array(GLOW_COUNT);
  const life = new Float32Array(GLOW_COUNT);
  const pScale = new Float32Array(GLOW_COUNT);
  const intensity = new Float32Array(GLOW_COUNT);

  const intensityAttr = new THREE.InstancedBufferAttribute(intensity, 1);
  geometry.setAttribute('aIntensity', intensityAttr);

  function initGlow(i, time) {
    spawnPos[i*3+0] = -5 + Math.random() * 25;
    spawnPos[i*3+1] = 2 + Math.random() * 18;
    spawnPos[i*3+2] = -8 + Math.random() * 16;
    const speed = 0.5 + Math.random() * 1.5;
    velocity[i*3+0] = (BASE_DIR.x + (Math.random()-0.5)*0.4) * speed;
    velocity[i*3+1] = (BASE_DIR.y + (Math.random()-0.5)*0.4) * speed;
    velocity[i*3+2] = (BASE_DIR.z + (Math.random()-0.5)*0.4) * speed;
    birth[i] = time;
    life[i] = 4 + Math.random() * 5;
    pScale[i] = 1.5 + Math.random() * 3.0;
  }

  for (let i = 0; i < GLOW_COUNT; i++) {
    initGlow(i, 0);
    birth[i] = -Math.random() * life[i];
    mesh.setMatrixAt(i, _deadMat);
  }
  mesh.instanceMatrix.needsUpdate = true;
  scene.add(mesh);

  let nextIdx = 0;

  // Pre-allocate for billboard (camera-facing, not velocity-aligned)
  const _gRight = new THREE.Vector3();
  const _gUp = new THREE.Vector3();
  const _gFwd = new THREE.Vector3();
  const _gPos = new THREE.Vector3();
  const _gScale = new THREE.Vector3();
  const _gMat = new THREE.Matrix4();

  function update(time, delta, cam) {
    const camPos = cam.position;

    const toSpawn = Math.floor(20 * delta);
    for (let n = 0; n < toSpawn; n++) {
      const i = nextIdx % GLOW_COUNT;
      nextIdx++;
      if (time - birth[i] < life[i]) continue;
      initGlow(i, time);
    }

    for (let i = 0; i < GLOW_COUNT; i++) {
      const age = time - birth[i];

      if (age < 0 || age > life[i]) {
        mesh.setMatrixAt(i, _deadMat);
        intensity[i] = 0;
        continue;
      }

      _gPos.set(
        spawnPos[i*3+0] + velocity[i*3+0] * age,
        spawnPos[i*3+1] + velocity[i*3+1] * age - 0.15 * age * age,
        spawnPos[i*3+2] + velocity[i*3+2] * age
      );

      // Camera-facing billboard
      _gFwd.subVectors(camPos, _gPos).normalize();
      _gRight.crossVectors(new THREE.Vector3(0, 1, 0), _gFwd).normalize();
      if (_gRight.lengthSq() < 0.001) _gRight.set(1, 0, 0);
      _gUp.crossVectors(_gFwd, _gRight).normalize();

      const size = 0.3 * pScale[i];
      _gScale.set(size, size, 0.001);

      _gMat.makeBasis(_gRight, _gUp, _gFwd);
      _gMat.scale(_gScale);
      _gMat.setPosition(_gPos);
      mesh.setMatrixAt(i, _gMat);

      const lifeRatio = age / life[i];
      const fadeIn = Math.min(lifeRatio / 0.15, 1);
      const fadeOut = Math.max(1 - (lifeRatio - 0.6) / 0.4, 0);
      intensity[i] = fadeIn * fadeOut;
    }

    mesh.instanceMatrix.needsUpdate = true;
    intensityAttr.needsUpdate = true;
  }

  return { mesh, update };
}
