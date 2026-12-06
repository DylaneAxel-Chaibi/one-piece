import {
  Group,
  Vector3,
  Box3,
  Mesh,
  SphereGeometry,
  MeshBasicNodeMaterial,
  DoubleSide,
} from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const SAIL_LABELS = ['ANCHORED', 'HALF SAIL', 'FULL SAIL', 'FLANK SPEED'];
const SAIL_TARGET_FACTORS = [0.0, 0.48, 0.86, 1.08];

export class ShipController {
  constructor(scene, options = {}) {
    this.scene = scene;
    this.root = new Group();
    this.root.name = 'PlayerShipRoot';
    this.tilt = new Group();
    this.tilt.name = 'PlayerShipTilt';
    this.root.add(this.tilt);
    this.scene.add(this.root);

    this.model = null;
    this.sailsNode = null;
    this.sailsBaseScale = new Vector3(1, 1, 1);

    // Dimensions & hydrodynamics
    this.collisionRadius = 9.5;
    this.waterlineOffset = 2.4;
    this.bowSternHalf = 13.5;
    this.beamHalf = 4.2;

    // Motion state
    this.heading = options.heading ?? -Math.PI * 0.5; // -X (toward open sea) or customized
    this.speed = 0; // m/s (forward positive, reverse negative)
    this.maxSpeed = 28; // ~54 knots arcade-responsive sailing speed
    this.sailThrottle = 0.0; // continuous 0..1 when using W/S, or -0.35..1
    this.sailLevel = 1; // 0..3 display index
    this.rudder = 0; // -1 (right/starboard) .. +1 (left/port)
    this.pitch = 0;
    this.roll = 0;
    this.lastWaterY = 0;

    // Boost (Wind Gust)
    this.boostEnergy = 1.0; // 0..1
    this.isBoosting = false;
    this.windEfficiency = 1.0;

    // Damage / invulnerability timer
    this.hitCooldown = 0;
    this.wakeTimer = 0;
    this.particles = [];
    this._initWakeParticles();

    // Reusable vectors
    this._fwd = new Vector3();
    this._right = new Vector3();
  }

  _initWakeParticles() {
    const geo = new SphereGeometry(1, 8, 6);
    for (let i = 0; i < 64; i++) {
      const mat = new MeshBasicNodeMaterial({
        color: 0xeaf8ff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new Mesh(geo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        mat,
        life: 0,
        maxLife: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        startScale: 1,
      });
    }
  }

  _spawnWake(x, y, z, vx, vy, vz, scale = 1.2, life = 1.1) {
    for (const p of this.particles) {
      if (p.life <= 0) {
        p.life = life;
        p.maxLife = life;
        p.vx = vx;
        p.vy = vy;
        p.vz = vz;
        p.startScale = scale;
        p.mesh.position.set(x, y, z);
        p.mesh.scale.set(scale, scale * 0.35, scale);
        p.mat.opacity = 0.65;
        p.mesh.visible = true;
        return;
      }
    }
  }

  async load(urls = ['./public/ship.glb', '../public/ship.glb', '../../public/ship.glb'], onProgress) {
    const loader = new GLTFLoader();
    let gltf = null;
    let lastErr = null;

    for (const url of urls) {
      try {
        gltf = await new Promise((resolve, reject) => {
          loader.load(url, resolve, onProgress, reject);
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!gltf) {
      throw new Error(`Could not load ship.glb: ${lastErr?.message || 'Unknown error'}`);
    }

    this.model = gltf.scene;
    this.model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
        if (obj.material) {
          obj.material.side = DoubleSide;
          if (obj.name.includes('sails') || obj.material.name?.includes('sails')) {
            obj.material.alphaTest = 0.45;
          }
        }
      }
      if (obj.name === 'ship_pinnace_sails') {
        this.sailsNode = obj;
        this.sailsBaseScale.copy(obj.scale);
      }
    });

    // Normalize scale so any ship.glb (cm, mm, or m) fits the ~34m game scale
    const rawBox = new Box3().setFromObject(this.model);
    const rawSize = new Vector3();
    rawBox.getSize(rawSize);
    const targetLength = 34;
    const shipScale = rawSize.z > 0 ? targetLength / rawSize.z : 1;
    this.model.scale.multiplyScalar(shipScale);
    this.model.updateMatrixWorld(true);

    // Center XZ and place keel cleanly at the waterline offset
    const box = new Box3().setFromObject(this.model);
    const center = new Vector3();
    const size = new Vector3();
    box.getCenter(center);
    box.getSize(size);

    this.waterlineOffset = Math.max(2.2, Math.min(4.5, size.y * 0.14));
    this.bowSternHalf = Math.max(8, size.z * 0.38);
    this.beamHalf = Math.max(3.5, Math.min(7, size.x * 0.25));
    this.collisionRadius = Math.max(8, size.z * 0.28);

    this.model.position.x = -center.x;
    this.model.position.z = -center.z;
    this.model.position.y = -box.min.y - this.waterlineOffset;

    this.tilt.add(this.model);
    return this;
  }

  reset(x = -260, z = 0, heading = -Math.PI * 0.5) {
    this.root.position.set(x, 0, z);
    this.heading = heading;
    this.root.rotation.set(0, heading, 0);
    this.tilt.rotation.set(0, 0, 0);
    this.speed = 0;
    this.sailThrottle = 0.35;
    this.rudder = 0;
    this.pitch = 0;
    this.roll = 0;
    this.boostEnergy = 1.0;
    this.isBoosting = false;
    this.hitCooldown = 0;
    for (const p of this.particles) {
      p.life = 0;
      p.mesh.visible = false;
    }
  }

  get position() {
    return this.root.position;
  }

  get knots() {
    return Math.abs(this.speed) * 1.94384;
  }

  get sailLabel() {
    return SAIL_LABELS[this.sailLevel] || 'FULL SAIL';
  }

  getForwardVector(out = new Vector3()) {
    return out.set(Math.sin(this.heading), 0, Math.cos(this.heading)).normalize();
  }

  getHelmCameraPose(outPos = new Vector3(), outTarget = new Vector3()) {
    // Quarterdeck helmsman position in tilt-local coordinates
    const helmLocal = new Vector3(0, 8.6, -9.2);
    const lookLocal = new Vector3(0, 8.2, 24);
    this.tilt.updateMatrixWorld(true);
    outPos.copy(helmLocal).applyMatrix4(this.tilt.matrixWorld);
    outTarget.copy(lookLocal).applyMatrix4(this.tilt.matrixWorld);
    return { position: outPos, target: outTarget };
  }

  getTopFloorCameraPose(outPos = new Vector3(), outTarget = new Vector3()) {
    // Top floor / upper deck 1st-person lookout position in tilt-local coordinates
    const topLocal = new Vector3(0, 14.8, -5.0);
    const lookLocal = new Vector3(0, 13.4, 32);
    this.tilt.updateMatrixWorld(true);
    outPos.copy(topLocal).applyMatrix4(this.tilt.matrixWorld);
    outTarget.copy(lookLocal).applyMatrix4(this.tilt.matrixWorld);
    return { position: outPos, target: outTarget };
  }

  applyImpact(nx, nz, pushSpeed = 12) {
    if (this.hitCooldown > 0) return false;
    this.hitCooldown = 0.85;
    this.root.position.x += nx * 3.5;
    this.root.position.z += nz * 3.5;
    // Reflect / damp forward speed
    this.speed = -Math.sign(this.speed || 1) * Math.min(8, Math.max(4, Math.abs(this.speed) * 0.45));
    // Spawn splash burst around bow/hull
    const wy = this.lastWaterY;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      this._spawnWake(
        this.root.position.x + Math.cos(a) * 5,
        wy + 0.6,
        this.root.position.z + Math.sin(a) * 5,
        Math.cos(a) * (4 + Math.random() * 4) + nx * pushSpeed * 0.3,
        3.5 + Math.random() * 4,
        Math.sin(a) * (4 + Math.random() * 4) + nz * pushSpeed * 0.3,
        1.8,
        0.95
      );
    }
    return true;
  }

  update(dt, water, input, allowControl = true) {
    if (this.hitCooldown > 0) this.hitCooldown = Math.max(0, this.hitCooldown - dt);

    // 1. Controls & Sail Throttle
    let steerInput = 0;
    let boostWanted = false;

    if (allowControl) {
      if (input.forward) this.sailThrottle = Math.min(1.0, this.sailThrottle + dt * 0.72);
      if (input.backward) this.sailThrottle = Math.max(-0.35, this.sailThrottle - dt * 0.85);
      if (!input.forward && !input.backward && this.sailThrottle < 0) {
        // Return gently from reverse backing to anchored when S is released
        this.sailThrottle = Math.min(0, this.sailThrottle + dt * 0.65);
      }
      steerInput = (input.left ? 1 : 0) - (input.right ? 1 : 0);
      boostWanted = !!input.boost && this.sailThrottle > 0.1;
    } else {
      // Gentle idle drift on title screen
      this.sailThrottle = 0.0;
    }

    // Boost stamina
    if (boostWanted && this.boostEnergy > 0.05) {
      this.isBoosting = true;
      this.boostEnergy = Math.max(0, this.boostEnergy - dt * 0.34);
    } else {
      this.isBoosting = false;
      this.boostEnergy = Math.min(1, this.boostEnergy + dt * 0.16);
    }

    // Sail level label (0..3)
    if (this.isBoosting) this.sailLevel = 3;
    else if (this.sailThrottle <= 0.08) this.sailLevel = 0;
    else if (this.sailThrottle < 0.6) this.sailLevel = 1;
    else this.sailLevel = 2;

    // 2. Wind alignment bonus from active ocean cascade
    const windDir = water.config?.ocean?.cascades?.[0]?.windDir ?? 0.35;
    const windVecX = Math.cos(windDir);
    const windVecZ = Math.sin(windDir);
    this.getForwardVector(this._fwd);
    const windDot = this._fwd.x * windVecX + this._fwd.z * windVecZ; // -1 headwind .. +1 tailwind
    this.windEfficiency = 0.76 + (windDot + 1) * 0.17; // 0.76 .. 1.10

    // 3. Speed & Turning Physics
    const boostMult = this.isBoosting ? 1.48 : 1.0;
    const targetSpeed =
      this.sailThrottle >= 0
        ? this.sailThrottle * this.maxSpeed * this.windEfficiency * boostMult
        : this.sailThrottle * 14; // backing speed

    const accelRate = this.isBoosting ? 18 : this.sailThrottle >= 0 ? 11 : 14;
    this.speed += (targetSpeed - this.speed) * Math.min(1, dt * (accelRate / 10));

    // Rudder smoothing and turn rate (scales with forward motion + slight stationary pivot)
    this.rudder += (steerInput - this.rudder) * Math.min(1, dt * 5.5);
    const speedNorm = Math.min(1.2, Math.abs(this.speed) / 14);
    const turnAuthority = 0.25 + 0.85 * speedNorm;
    const reverseSign = this.speed < -0.5 ? -1 : 1;
    const turnRate = 0.78; // rad/s max
    this.heading += this.rudder * turnRate * turnAuthority * reverseSign * dt;

    this.getForwardVector(this._fwd);
    this.root.position.x += this._fwd.x * this.speed * dt;
    this.root.position.z += this._fwd.z * this.speed * dt;
    this.root.rotation.y = this.heading;

    // 4. Multi-Point Rotated Hull Buoyancy on exact FFT ocean
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    // Forward = (sinH, cosH), Left/Port = (cosH, -sinH)
    const cx = this.root.position.x;
    const cz = this.root.position.z;

    const bowInfo = water.getWaterInfo(cx + sinH * this.bowSternHalf, cz + cosH * this.bowSternHalf);
    const sternInfo = water.getWaterInfo(cx - sinH * this.bowSternHalf, cz - cosH * this.bowSternHalf);
    const portInfo = water.getWaterInfo(cx + cosH * this.beamHalf, cz - sinH * this.beamHalf);
    const stbdInfo = water.getWaterInfo(cx - cosH * this.beamHalf, cz + sinH * this.beamHalf);
    const midInfo = water.getWaterInfo(cx, cz);

    const avgY = (bowInfo.height + sternInfo.height + portInfo.height + stbdInfo.height + midInfo.height * 2) / 6;
    this.lastWaterY = avgY;

    // Heave smoothing
    const heaveT = Math.min(1, dt * 5.2);
    this.root.position.y += (avgY - this.root.position.y) * heaveT;

    // Pitch & Roll from wave slopes + rudder heel
    const rawPitch = -Math.atan2(bowInfo.height - sternInfo.height, this.bowSternHalf * 2);
    const waveRoll = Math.atan2(portInfo.height - stbdInfo.height, this.beamHalf * 2);
    const turnHeel = this.rudder * Math.min(1, Math.abs(this.speed) / this.maxSpeed) * 0.16;

    const targetPitch = Math.max(-0.34, Math.min(0.34, rawPitch));
    const targetRoll = Math.max(-0.38, Math.min(0.38, waveRoll + turnHeel));

    const attT = Math.min(1, dt * 4.4);
    this.pitch += (targetPitch - this.pitch) * attT;
    this.roll += (targetRoll - this.roll) * attT;
    this.tilt.rotation.set(this.pitch, 0, this.roll);

    // Subtle sail billow visual
    if (this.sailsNode) {
      const billow = SAIL_TARGET_FACTORS[this.sailLevel] ?? 0.8;
      const targetScaleZ = this.sailsBaseScale.z * (0.86 + billow * 0.18);
      this.sailsNode.scale.z += (targetScaleZ - this.sailsNode.scale.z) * Math.min(1, dt * 4);
    }

    // 5. Wake & Bow Spray Particles
    const absSpeed = Math.abs(this.speed);
    if (absSpeed > 2.5) {
      this.wakeTimer += dt * (4 + absSpeed * 0.75);
      while (this.wakeTimer >= 1) {
        this.wakeTimer -= 1;
        // Stern wake trail
        const sx = cx - sinH * 15.5 + (Math.random() - 0.5) * 3.5;
        const sz = cz - cosH * 15.5 + (Math.random() - 0.5) * 3.5;
        const sy = sternInfo.height + 0.15;
        this._spawnWake(
          sx,
          sy,
          sz,
          -sinH * 1.5 + (Math.random() - 0.5) * 1.4,
          0.35 + Math.random() * 0.4,
          -cosH * 1.5 + (Math.random() - 0.5) * 1.4,
          1.4 + (absSpeed / this.maxSpeed) * 1.8,
          1.15
        );

        // Bow cutwater spray at higher speeds
        if (absSpeed > 10) {
          const side = Math.random() < 0.5 ? 1 : -1;
          const bx = cx + sinH * 14 + cosH * side * 2.2;
          const bz = cz + cosH * 14 - sinH * side * 2.2;
          this._spawnWake(
            bx,
            bowInfo.height + 0.25,
            bz,
            cosH * side * (2.5 + Math.random() * 2.2),
            1.4 + Math.random() * 1.6,
            -sinH * side * (2.5 + Math.random() * 2.2),
            0.8 + (absSpeed / this.maxSpeed) * 0.9,
            0.75
          );
        }
      }
    }

    // Update active wake particles
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      const prog = 1 - p.life / p.maxLife;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.vy -= 2.8 * dt;
      const sc = p.startScale * (1 + prog * 1.6);
      p.mesh.scale.set(sc, sc * 0.28, sc);
      p.mat.opacity = 0.55 * (1 - prog);
    }
  }
}
