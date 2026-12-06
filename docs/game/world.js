import {
  Group,
  Mesh,
  Box3,
  Color,
  Vector3,
  IcosahedronGeometry,
  CylinderGeometry,
  SphereGeometry,
  BoxGeometry,
  TorusGeometry,
  BufferAttribute,
  MeshStandardNodeMaterial,
  MeshBasicNodeMaterial,
  DoubleSide,
} from 'three/webgpu';
import { uniform } from 'three/tsl';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createOceanFloor } from '../lib/index.js';
import { PROJECT_ISLANDS, WORLD_CONFIG } from './config.js';
import { createSDFIslandMesh, getSceneSDF } from './sdfIslands.js';
import { PROCEDURAL_ISLAND_BUILDERS } from './islands.js';

export const FLOOR_OPTS = {
  size: WORLD_CONFIG.floor.size,
  segments: WORLD_CONFIG.floor.segments,
  deepDepth: WORLD_CONFIG.floor.deepDepth,
  beachHeight: WORLD_CONFIG.floor.beachHeight,
  shoreAxis: WORLD_CONFIG.floor.shoreAxis,
};

export function floorHeightAt(x, z = 0) {
  const dunes =
    Math.sin(x * 0.006) * Math.cos(z * 0.007) * 2.4 +
    Math.sin(x * 0.02 + z * 0.018) * 0.8;
  return -28 + dunes;
}

function hash3(x, y, z) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return n - Math.floor(n);
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const c = (i, j, k) => hash3(xi + i, yi + j, zi + k);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w
  );
}
function fbm3(x, y, z) {
  let a = 0, amp = 0.5, f = 1;
  for (let o = 0; o < 4; o++) {
    a += amp * (noise3(x * f, y * f, z * f) * 2 - 1);
    f *= 2;
    amp *= 0.5;
  }
  return a;
}

function makeRockGeometry(radius, seed = 0, detail = 2) {
  const geo = mergeVertices(new IcosahedronGeometry(radius, detail));
  const p = geo.attributes.position;
  const v = new Vector3();
  const ox = seed * 13.1, oy = seed * 7.7, oz = seed * 3.3;

  const colors = new Float32Array(p.count * 3);
  const dark = new Color(0x2f2a21), light = new Color(0x8c7e63), moss = new Color(0x55603a);
  const col = new Color();

  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const nx = v.x, ny = v.y, nz = v.z;
    const big = fbm3(nx * 1.1 + ox, ny * 1.1 + oy, nz * 1.1 + oz);
    const ridge = 1 - Math.abs(fbm3(nx * 2.4 + ox, ny * 2.4 + oy, nz * 2.4 + oz));
    const detailSum = big * 0.36 + (ridge - 0.5) * 0.36;
    v.multiplyScalar(radius * (1 + detailSum));
    p.setXYZ(i, v.x, v.y, v.z);

    col.copy(dark).lerp(light, big * 0.4 + 0.45);
    if (ny > 0.15) col.lerp(moss, Math.min(0.35, (ny - 0.15) * 0.5));
    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

const ISLAND_ATMOS = {
  arlong_park: { fogColor: 0xbfe9f9, fogDensity: 0.00018, sunColor: 0xfff5db, sunIntensity: 2.85 },
  alabasta: { fogColor: 0xf2d29b, fogDensity: 0.00024, sunColor: 0xffe4a8, sunIntensity: 2.95 },
  marineford: { fogColor: 0xc5d5e4, fogDensity: 0.00022, sunColor: 0xe6eff7, sunIntensity: 2.6 },
  egghead: { fogColor: 0xcffafe, fogDensity: 0.00018, sunColor: 0xf0fdfa, sunIntensity: 3.0 },
};

export class GameWorld {
  constructor(scene, water) {
    this.scene = scene;
    this.water = water;
    this.buoyancy = water.createBuoyancy();

    this.sharedUniforms = {
      sunDir: uniform(new Vector3(0.4, 0.75, 0.5).normalize()),
      sunColor: uniform(new Color(0xfff4e0)),
      fogColor: uniform(new Color(0xcfe8f7)),
      fogDensity: uniform(0.00006),
    };

    this.floor = null;
    this._floorSegments = null;
    this.islands = [];
    this.rocks = [];
    this.stars = [];
    this._glbPromises = [];
    this._sharedGeos = [];
    this._sharedMats = [];
    this._proceduralGroups = [];

    this._initSharedAssets();
    this._buildFloor();
    this._buildProjectIslands();
    this._buildOuterRocks();
    this._buildBeliChests();
  }

  _initSharedAssets() {
    // Shared buoy assets
    this._buoyHullGeo = new CylinderGeometry(1.5, 1.0, 2.8, 12);
    this._buoyMastGeo = new CylinderGeometry(0.3, 0.7, 4.4, 8);
    this._buoyLanternGeo = new SphereGeometry(0.95, 12, 10);
    this._buoyHullMat = new MeshStandardNodeMaterial({ color: 0xe2e8f0, roughness: 0.5 });
    this._buoyMastMat = new MeshStandardNodeMaterial({ color: 0x334155, roughness: 0.6 });

    // Shared harbor ring & beam geometries
    this._harborRingGeo = new TorusGeometry(14, 0.58, 8, 36);
    this._harborBeamGeo = new CylinderGeometry(0.8, 2.5, 100, 10, 1, true);

    // Shared Beli chest geometries & materials
    this._chestBoxGeo = new BoxGeometry(3.6, 2.5, 2.6);
    this._chestBandGeo = new BoxGeometry(3.8, 0.6, 2.8);
    this._chestHaloGeo = new TorusGeometry(3.6, 0.25, 8, 22);
    this._chestWoodMat = new MeshStandardNodeMaterial({ color: 0x78350f, roughness: 0.7 });
    this._chestGoldMat = new MeshStandardNodeMaterial({
      color: 0xf5c451,
      emissive: 0x6b4700,
      metalness: 0.75,
      roughness: 0.25,
    });
    this._chestHaloMat = new MeshBasicNodeMaterial({ color: 0xfde047, transparent: true, opacity: 0.75 });

    // Shared rock material & 3 rock geometry variants
    this._rockMat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 });
    this._rockGeos = [
      makeRockGeometry(18, 3, 2),
      makeRockGeometry(18, 7, 2),
      makeRockGeometry(18, 11, 2),
    ];

    this._sharedGeos.push(
      this._buoyHullGeo,
      this._buoyMastGeo,
      this._buoyLanternGeo,
      this._harborRingGeo,
      this._harborBeamGeo,
      this._chestBoxGeo,
      this._chestBandGeo,
      this._chestHaloGeo,
      ...this._rockGeos
    );
    this._sharedMats.push(
      this._buoyHullMat,
      this._buoyMastMat,
      this._chestWoodMat,
      this._chestGoldMat,
      this._chestHaloMat,
      this._rockMat
    );
  }

  async ready() {
    if (this._glbPromises.length) {
      await Promise.allSettled(this._glbPromises);
    }
  }

  _desiredFloorSegments() {
    return this.water.quality === 'low'
      ? WORLD_CONFIG.floor.lowSegments
      : WORLD_CONFIG.floor.segments;
  }

  _buildFloor() {
    const segments = this._desiredFloorSegments();
    this._floorSegments = segments;
    this.floor = createOceanFloor({
      ...FLOOR_OPTS,
      segments,
      timeNode: this.water.timeNode,
      preset: this.water.config.floor,
    });
    this.floor.mesh.receiveShadow = false;
    this.scene.add(this.floor.mesh);
  }

  rebuildFloor(force = false) {
    const nextSegs = this._desiredFloorSegments();
    if (!force && this.floor && this._floorSegments === nextSegs) {
      // Update floor colors/caustics uniforms in place without regenerating 40k+ vertices!
      const p = this.water.config.floor || {};
      const u = this.floor.uniforms;
      if (p.sandShallow !== undefined) u.sandShallow.value.set(p.sandShallow);
      if (p.sandDeep !== undefined) u.sandDeep.value.set(p.sandDeep);
      if (p.causticColor !== undefined) u.causticColor.value.set(p.causticColor);
      if (p.causticIntensity !== undefined) u.causticIntensity.value = p.causticIntensity;
      return;
    }
    if (this.floor) {
      this.scene.remove(this.floor.mesh);
      this.floor.geometry.dispose();
      this.floor.material.dispose();
    }
    this._buildFloor();
  }

  rebuildBuoyancy() {
    const cullDist = WORLD_CONFIG.buoyancyCullDistance;
    this.buoyancy = this.water.createBuoyancy();
    for (const isl of this.islands) {
      this.buoyancy.add(isl.harborRing, { offset: 0.45, damping: 5, alignment: 0.9, singlePoint: true, maxDistance: cullDist });
      this.buoyancy.add(isl.buoyLeft, { offset: 0.55, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });
      this.buoyancy.add(isl.buoyRight, { offset: 0.55, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });
    }
    for (const s of this.stars) {
      this.buoyancy.add(s.group, { offset: 0.35, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });
    }
  }

  _makeBuoy(lanternMat) {
    const group = new Group();
    const hull = new Mesh(this._buoyHullGeo, this._buoyHullMat);
    hull.position.y = 0.5;
    const mast = new Mesh(this._buoyMastGeo, this._buoyMastMat);
    mast.position.y = 3.2;
    const lantern = new Mesh(this._buoyLanternGeo, lanternMat);
    lantern.position.y = 5.6;
    group.add(hull, mast, lantern);
    return group;
  }

  _attachProceduralFallback(islandRecord, dockAngle) {
    const key = islandRecord.proceduralBuilder || islandRecord.theme;
    const builder = PROCEDURAL_ISLAND_BUILDERS[key];
    if (!builder) return false;

    const built = builder(islandRecord, dockAngle);
    if (!built?.group) return false;

    built.group.position.set(islandRecord.position.x, 0, islandRecord.position.z);
    this.scene.add(built.group);
    this._proceduralGroups.push(built.group);
    islandRecord.proceduralGroup = built.group;
    islandRecord.animators = built.animators || [];
    if (Array.isArray(built.colliders) && built.colliders.length) {
      islandRecord.colliders = built.colliders;
    }
    if (built.atmosphere) {
      islandRecord.atmosphere = built.atmosphere;
    }
    return true;
  }

  async _loadGlbWithFallback(loader, urls, glbRoot, islandRecord, dockAngle) {
    let gltf = null;
    for (const url of urls) {
      try {
        gltf = await new Promise((resolve, reject) => {
          loader.load(url, resolve, undefined, reject);
        });
        break;
      } catch {
        // try next URL or fall back procedurally
      }
    }

    if (!gltf) {
      this._attachProceduralFallback(islandRecord, dockAngle);
      return;
    }

    const model = gltf.scene;
    model.updateMatrixWorld(true);
    const box = new Box3().setFromObject(model);
    const size = new Vector3();
    const center = new Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxXZ = Math.max(size.x, size.z) || 1;
    const scale = (islandRecord.radius * 2.0) / maxXZ;
    model.scale.setScalar(scale);
    model.position.set(
      -center.x * scale,
      -box.min.y * scale - 2.0,
      -center.z * scale
    );
    model.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = false;
        obj.receiveShadow = false;
        obj.frustumCulled = true;
        if (obj.material) obj.material.side = DoubleSide;
      }
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
    });
    glbRoot.add(model);
    glbRoot.updateMatrixWorld(true);
  }

  _buildProjectIslands() {
    const gltfLoader = new GLTFLoader();
    const cullDist = WORLD_CONFIG.buoyancyCullDistance;

    PROJECT_ISLANDS.forEach((data) => {
      const dirToCenter = new Vector3(-data.position.x, 0, -data.position.z).normalize();
      const dockAngle = Math.atan2(dirToCenter.x, dirToCenter.z);

      const dockDist = data.dockOffset ?? data.radius + 45;
      const dockX = data.position.x + dirToCenter.x * dockDist;
      const dockZ = data.position.z + dirToCenter.z * dockDist;
      const dockHeading = dockAngle + Math.PI;

      const ringMat = new MeshBasicNodeMaterial({
        color: data.accentHex,
        transparent: true,
        opacity: 0.85,
        side: DoubleSide,
      });
      const beamMat = new MeshBasicNodeMaterial({
        color: data.accentHex,
        transparent: true,
        opacity: 0.14,
        side: DoubleSide,
        depthWrite: false,
      });
      const lanternMat = new MeshBasicNodeMaterial({ color: data.accentHex });
      this._sharedMats.push(ringMat, beamMat, lanternMat);

      const harborRing = new Group();
      harborRing.position.set(dockX, 0, dockZ);
      const ringMesh = new Mesh(this._harborRingGeo, ringMat);
      ringMesh.rotation.x = Math.PI / 2;
      ringMesh.position.y = 0.6;
      const beam = new Mesh(this._harborBeamGeo, beamMat);
      beam.position.y = 50;
      harborRing.add(ringMesh, beam);
      this.scene.add(harborRing);
      this.buoyancy.add(harborRing, { offset: 0.45, damping: 5, alignment: 0.9, singlePoint: true, maxDistance: cullDist });

      const perpX = -dirToCenter.z;
      const perpZ = dirToCenter.x;

      const buoyLeft = this._makeBuoy(lanternMat);
      buoyLeft.position.set(dockX + perpX * 19, 0, dockZ + perpZ * 19);
      this.scene.add(buoyLeft);
      this.buoyancy.add(buoyLeft, { offset: 0.55, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });

      const buoyRight = this._makeBuoy(lanternMat);
      buoyRight.position.set(dockX - perpX * 19, 0, dockZ - perpZ * 19);
      this.scene.add(buoyRight);
      this.buoyancy.add(buoyRight, { offset: 0.55, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });

      const islandRecord = {
        ...data,
        dockAngle,
        _cosNegDock: Math.cos(-dockAngle),
        _sinNegDock: Math.sin(-dockAngle),
        sdfMesh: null,
        proceduralGroup: null,
        animators: [],
        colliders: null,
        harborRing,
        ringMat,
        buoyLeft,
        buoyRight,
        dockX,
        dockZ,
        dockHeading,
        atmosphere: ISLAND_ATMOS[data.theme] || ISLAND_ATMOS.alabasta,
        visited: false,
      };

      const glbUrls = Array.isArray(data.glbUrls)
        ? data.glbUrls
        : data.glbUrl
        ? [data.glbUrl]
        : null;

      if (glbUrls && glbUrls.length > 0) {
        const glbRoot = new Group();
        glbRoot.position.set(data.position.x, 0, data.position.z);
        glbRoot.rotation.y = dockAngle;
        glbRoot.matrixAutoUpdate = false;
        glbRoot.updateMatrix();
        this.scene.add(glbRoot);
        islandRecord.glbRoot = glbRoot;
        this._glbPromises.push(this._loadGlbWithFallback(gltfLoader, glbUrls, glbRoot, islandRecord, dockAngle));
      } else if (data.proceduralBuilder && data.proceduralBuilder !== 'sdf') {
        this._attachProceduralFallback(islandRecord, dockAngle);
      } else {
        const sdfMesh = createSDFIslandMesh(data, dockAngle, this.sharedUniforms);
        if (sdfMesh) {
          this.scene.add(sdfMesh);
          islandRecord.sdfMesh = sdfMesh;
        } else {
          this._attachProceduralFallback(islandRecord, dockAngle);
        }
      }

      this.islands.push(islandRecord);
    });
  }

  _buildOuterRocks() {
    WORLD_CONFIG.outerRocks.forEach(([x, z, s], i) => {
      const geo = this._rockGeos[i % this._rockGeos.length];
      const mesh = new Mesh(geo, this._rockMat);
      const radius = 18 * s;
      mesh.scale.setScalar(s);
      mesh.position.set(x, -radius * 0.25, z);
      mesh.rotation.set(((i * 0.7) % 0.3) - 0.15, i * 1.9, ((i * 0.5) % 0.3) - 0.15);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.scene.add(mesh);
      this.rocks.push({ mesh, x, z, radius: radius * 0.9 });
    });
  }

  _buildBeliChests() {
    const cullDist = WORLD_CONFIG.buoyancyCullDistance;
    WORLD_CONFIG.chestSpots.forEach(([x, z], i) => {
      const group = new Group();
      const chest = new Mesh(this._chestBoxGeo, this._chestWoodMat);
      chest.position.y = 1.2;
      const band = new Mesh(this._chestBandGeo, this._chestGoldMat);
      band.position.y = 2.0;
      const halo = new Mesh(this._chestHaloGeo, this._chestHaloMat);
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 3.4;

      group.add(chest, band, halo);
      group.position.set(x, 0, z);
      this.scene.add(group);
      this.buoyancy.add(group, { offset: 0.35, damping: 5, alignment: 0.85, singlePoint: true, maxDistance: cullDist });

      this.stars.push({ group, star: chest, halo, x, z, phase: i * 0.8, collected: false });
    });
  }

  getIslandById(id) {
    return this.islands.find((i) => i.id === id) || null;
  }

  update(dt, elapsed, ship, isPlaying = true) {
    this.buoyancy.update(dt, ship.position);

    const sx = ship.position.x;
    const sz = ship.position.z;

    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      if (s.collected) continue;
      const dx = sx - s.x;
      const dz = sz - s.z;
      if (dx * dx + dz * dz < 250 * 250) {
        s.halo.rotation.z = elapsed * 2.1 + s.phase;
      }
    }

    // Animate procedural islands near the ship/camera
    for (let i = 0; i < this.islands.length; i++) {
      const isl = this.islands[i];
      if (!isl.animators.length) continue;
      const dx = sx - isl.position.x;
      const dz = sz - isl.position.z;
      if (dx * dx + dz * dz < 420 * 420) {
        for (let j = 0; j < isl.animators.length; j++) {
          isl.animators[j](elapsed, dt);
        }
      }
    }

    let nearestDockIsland = null;
    let nearestDockDist = Infinity;
    let starCollected = false;
    let bumped = false;

    const dockRadius = WORLD_CONFIG.dockPromptRadius;
    for (let i = 0; i < this.islands.length; i++) {
      const isl = this.islands[i];
      const dockDist = Math.hypot(sx - isl.dockX, sz - isl.dockZ);
      isl.ringMat.opacity = dockDist < dockRadius ? 0.95 : 0.55 + 0.2 * Math.sin(elapsed * 3.5);
      if (dockDist < dockRadius && dockDist < nearestDockDist) {
        nearestDockDist = dockDist;
        nearestDockIsland = isl;
      }
    }

    if (!isPlaying) {
      return { nearestDockIsland, starCollected, bumped };
    }

    const shipR = ship.collisionRadius;

    // Mathematical SDF collision against SDF islands + fallback circle colliders
    const sdfHit = getSceneSDF(this.islands, sx, 2.0, sz, 4.0);
    if (sdfHit.dist < 0.25) {
      if (ship.applyImpact(sdfHit.nx, sdfHit.nz, 10)) bumped = true;
    }

    // Procedural island specific colliders (e.g. secondary islets)
    for (let i = 0; i < this.islands.length; i++) {
      const cols = this.islands[i].colliders;
      if (!cols) continue;
      for (let j = 0; j < cols.length; j++) {
        const c = cols[j];
        const dx = sx - c.x;
        const dz = sz - c.z;
        const limit = c.radius + shipR * 0.55;
        const distSq = dx * dx + dz * dz;
        if (distSq < limit * limit) {
          const dist = Math.sqrt(distSq);
          const nx = dist > 0.01 ? dx / dist : 1;
          const nz = dist > 0.01 ? dz / dist : 0;
          if (ship.applyImpact(nx, nz, 10)) bumped = true;
        }
      }
    }

    const pickupRadiusSq = (shipR + 7.5) * (shipR + 7.5);
    for (let i = 0; i < this.stars.length; i++) {
      const s = this.stars[i];
      if (s.collected) continue;
      const dx = sx - s.x;
      const dz = sz - s.z;
      if (dx * dx + dz * dz < pickupRadiusSq) {
        s.collected = true;
        s.group.visible = false;
        starCollected = true;
      }
    }

    for (let i = 0; i < this.rocks.length; i++) {
      const r = this.rocks[i];
      const dx = sx - r.x;
      const dz = sz - r.z;
      const limit = r.radius + shipR * 0.7;
      const distSq = dx * dx + dz * dz;
      if (distSq < limit * limit) {
        const dist = Math.sqrt(distSq);
        const nx = dist > 0.01 ? dx / dist : 1;
        const nz = dist > 0.01 ? dz / dist : 0;
        if (ship.applyImpact(nx, nz, 12)) bumped = true;
      }
    }

    const radial = Math.hypot(sx, sz);
    if (radial > WORLD_CONFIG.worldMaxRadius) {
      ship.root.position.x = (sx / radial) * WORLD_CONFIG.worldClampRadius;
      ship.root.position.z = (sz / radial) * WORLD_CONFIG.worldClampRadius;
    }

    return { nearestDockIsland, starCollected, bumped };
  }

  dispose() {
    if (this.floor) {
      this.scene.remove(this.floor.mesh);
      this.floor.geometry.dispose();
      this.floor.material.dispose();
      this.floor = null;
    }

    for (const isl of this.islands) {
      this.scene.remove(isl.harborRing, isl.buoyLeft, isl.buoyRight);
      if (isl.sdfMesh) {
        this.scene.remove(isl.sdfMesh);
        isl.sdfMesh.geometry.dispose();
        isl.sdfMesh.material.dispose();
      }
      if (isl.glbRoot) this.scene.remove(isl.glbRoot);
      if (isl.proceduralGroup) {
        this.scene.remove(isl.proceduralGroup);
        isl.proceduralGroup.traverse((obj) => {
          if (obj.isMesh) {
            obj.geometry?.dispose();
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material?.dispose();
          }
        });
      }
    }
    for (const r of this.rocks) this.scene.remove(r.mesh);
    for (const s of this.stars) this.scene.remove(s.group);
    for (const g of this._sharedGeos) g.dispose();
    for (const m of this._sharedMats) m.dispose();
  }
}
