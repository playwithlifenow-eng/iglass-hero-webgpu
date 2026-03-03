import * as THREE from 'three/webgpu';
import { pass, mrt, output, emissive, uniform, texture, uv, vec3, vec4, float, color, mix, smoothstep, sub, mul, add, Fn } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import gsap from 'gsap';
import { createMeteorSystem, createGlowSystem } from './particles.js';
import { createHeatmap } from './heatmap.js';

async function init() {
  // ── Renderer ──
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x000000, 1);
  document.body.appendChild(renderer.domElement);
  await renderer.init();

  console.log(`[iGlass] Backend: ${renderer.backend.constructor.name}`);

  // ── Scene + Camera ──
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.1,
    200
  );
  camera.position.set(14, 6, 14);
  camera.lookAt(0, 2, 0);

  // ── Post-Processing: MRT Selective Bloom ──
  const postProcessing = new THREE.PostProcessing(renderer);
  const scenePass = pass(scene, camera);
  scenePass.setMRT(
    mrt({
      output: output,
      emissive: emissive,
    })
  );
  const sceneColor = scenePass.getTextureNode('output');
  const emissiveTexture = scenePass.getTextureNode('emissive');

  // Bloom only on emissive channel
  const bloomPass = bloom(emissiveTexture, 0.5, 0.15, 0.7);
  postProcessing.outputNode = sceneColor.add(bloomPass);

  // ── Create Scene Objects ──
  const meteors = createMeteorSystem(scene, camera);
  const glows = createGlowSystem(scene, camera);
  const heatmap = createHeatmap(scene);

  // ── Animation State ──
  const progress = { value: 0 };
  const cameraState = {
    posX: 14, posY: 6, posZ: 14,
    lookX: 0, lookY: 2, lookZ: 0,
  };

  // ── GSAP Timelines ──
  const masterTL = gsap.timeline({ delay: 1.0 });

  // Reveal progress
  masterTL.to(progress, {
    value: 1,
    duration: 5.5,
    ease: 'power2.inOut',
  }, 0);

  // Camera arc
  const camTL = gsap.timeline({ delay: 0.8 });
  camTL.to(cameraState, {
    posX: 10, posY: 7, posZ: 10,
    lookX: 0, lookY: 1.5, lookZ: 0,
    duration: 2.5, ease: 'power1.inOut',
  });
  camTL.to(cameraState, {
    posX: 4, posY: 12, posZ: 5,
    lookX: 0, lookY: 0.5, lookZ: 0,
    duration: 2.5, ease: 'power2.inOut',
  });
  camTL.to(cameraState, {
    posX: 1, posY: 16, posZ: 2,
    lookX: 0, lookY: 0, lookZ: 0,
    duration: 1.5, ease: 'power2.inOut',
  });
  camTL.to(cameraState, {
    posX: 0, posY: 18, posZ: 0.3,
    lookX: 0, lookY: 0, lookZ: 0,
    duration: 1.5, ease: 'power2.out',
  });

  // ── Resize ──
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // ── Animation Loop ──
  const clock = new THREE.Clock();
  let elapsed = 0;

  renderer.setAnimationLoop(() => {
    const delta = Math.min(clock.getDelta(), 0.05);
    elapsed += delta;

    // Update camera from GSAP state
    camera.position.set(cameraState.posX, cameraState.posY, cameraState.posZ);
    camera.lookAt(cameraState.lookX, cameraState.lookY, cameraState.lookZ);

    // Update particle systems
    meteors.update(elapsed, delta, camera);
    glows.update(elapsed, delta, camera);

    // Update heatmap reveal
    heatmap.update(progress.value);

    // Render through post-processing pipeline
    postProcessing.render();
  });
}

init().catch((err) => {
  console.error('[iGlass] Init failed:', err);
  document.body.innerHTML = `<div style="color:#fff;padding:2em;font-family:system-ui">
    <h2>WebGPU initialization failed</h2>
    <p>${err.message}</p>
    <p>Try Chrome 113+ or Safari 18+</p>
  </div>`;
});
