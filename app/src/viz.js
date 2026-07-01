// Three.js retro visualizer: a stylized bow that rotates with the device and
// glows with motion intensity.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const PURPLE  = 0xb026ff;
const MAGENTA = 0xe0aaff;
const LINE    = 0x3a1f5c;

export class Visualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    this.camera.position.set(0, 0, 9.5);

    this.scene.add(new THREE.AmbientLight(0x442266, 0.7));
    const light = new THREE.PointLight(PURPLE, 2.2, 60);
    light.position.set(3, 4, 6);
    this.scene.add(light);

    // ---- The "bow" object ----
    // The IMU is physically on the END of the bow, so we pivot about that end:
    //   this.obj      = pivot point (at the IMU / left end) — gets the rotation
    //   this.bow      = the bow mesh, shifted so its left tip sits on the pivot
    this.obj = new THREE.Group();
    this.bow = new THREE.Group();
    this.bow.position.x = 2.2;                  // left tip lands on the pivot origin
    this.obj.add(this.bow);

    const stickGeo = new THREE.CylinderGeometry(0.05, 0.05, 4.4, 20);
    this.stickMat = new THREE.MeshStandardMaterial({
      color: 0x2a0a40, emissive: PURPLE, emissiveIntensity: 0.6,
      metalness: 0.3, roughness: 0.4,
    });
    const stick = new THREE.Mesh(stickGeo, this.stickMat);
    stick.rotation.z = Math.PI * 0.5;          // lay the bow horizontal
    this.bow.add(stick);

    // glowing core gem — sits at the IMU / pivot end (it *is* the sensor)
    const coreGeo = new THREE.IcosahedronGeometry(0.55, 0);
    this.coreMat = new THREE.MeshStandardMaterial({
      color: 0x1a0830, emissive: MAGENTA, emissiveIntensity: 0.9,
      metalness: 0.5, roughness: 0.2, flatShading: true,
    });
    this.core = new THREE.Mesh(coreGeo, this.coreMat);
    this.core.position.x = -2.0;               // near the left tip (IMU end)
    this.bow.add(this.core);

    const wire = new THREE.LineSegments(
      new THREE.EdgesGeometry(coreGeo),
      new THREE.LineBasicMaterial({ color: MAGENTA }));
    this.core.add(wire);

    // tip markers at each end of the bow
    for (const sx of [-1, 1]) {
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.10, 12, 12),
        new THREE.MeshStandardMaterial({ color: 0x1a0830, emissive: MAGENTA, emissiveIntensity: 1.0 }));
      tip.position.set(sx * 2.2, 0, 0);
      this.bow.add(tip);
    }

    // Frame it: keep the pivot toward the left so the bow sweeps from its end.
    this.obj.position.x = -2.2;
    this.scene.add(this.obj);

    // static reference cage so rotation reads clearly
    this.cage = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(3.2, 1)),
      new THREE.LineBasicMaterial({ color: LINE }));
    this.scene.add(this.cage);

    // ---- Bloom ----
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.9, 0.6, 0.15);
    this.composer.addPass(this.bloom);

    this.targetQuat = new THREE.Quaternion();
    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  _resize() {
    const w = this.canvas.clientWidth || 600;
    const h = this.canvas.clientHeight || 400;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // q = {w,x,y,z}
  setOrientation(q) {
    this.targetQuat.set(q.x, q.y, q.z, q.w);
  }

  render(speed = 0) {
    this.obj.quaternion.slerp(this.targetQuat, 0.35);   // smooth follow

    const glow = 0.6 + speed * 2.6;
    this.coreMat.emissiveIntensity = glow;
    this.stickMat.emissiveIntensity = 0.4 + speed * 1.6;
    this.core.scale.setScalar(1 + speed * 0.3);
    this.core.rotation.y += 0.01 + speed * 0.05;
    this.bloom.strength = 0.7 + speed * 1.3;

    this.cage.rotation.y += 0.0015;
    this.cage.rotation.x += 0.0008;

    this.composer.render();
  }
}
