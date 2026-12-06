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
import { PROJECT_ISLANDS } from './projects.js';
import { createSDFIslandMesh, getSceneSDF } from './sdfIslands.js';

export const FLOOR_OPTS = {
  size: 2800,
  segments: 220,
  deepDepth: 28,
  beachHeight: -18,
  shoreAxis: 'x',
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

function makeRock(radius, seed = 0, detail = 3) {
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
  return new Mesh(geo, new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 }));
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
    this.islands = [];
    this.rocks = [];
    this.stars = [];
    this._glbPromises = [];

    this._buildFloor();
    this._buildProjectIslands();
    this._buildOuterRocks();
    this._buildBeliChests();
  }

  async ready() {
    if (this._glbPromises.length) {
      await Promise.allSettled(this._glbPromises);
    }
  }

  _buildFloor() {
    this.floor = createOceanFloor({
      ...FLOOR_OPTS,
      timeNode: this.water.timeNode,
      preset: this.water.config.floor,
    });
    this.scene.add(this.floor.mesh);
  }

  rebuildFloor() {
    if (this.floor) {
      this.scene.remove(this.floor.mesh);
      this.floor.geometry.dispose();
      this.floor.material.dispose();
    }
    this._buildFloor();
  }

  rebuildBuoyancy() {
    this.buoyancy = this.water.createBuoyancy();
    for (const isl of this.islands) {
      this.buoyancy.add(isl.harborRing, { offset: 0.45, damping: 5, alignment: 0.9 });
      this.buoyancy.add(isl.buoyLeft, { offset: 0.55, damping: 5, alignment: 0.85 });
      this.buoyancy.add(isl.buoyRight, { offset: 0.55, damping: 5, alignment: 0.85 });
    }
    for (const s of this.stars) {
      this.buoyancy.add(s.group, { offset: 0.35, damping: 5, alignment: 0.85 });
    }
  }

  _makeBuoy(colorHex) {
    const group = new Group();
    const hull = new Mesh(
      new CylinderGeometry(1.5, 1.0, 2.8, 12),
      new MeshStandardNodeMaterial({ color: 0xe2e8f0, roughness: 0.5 })
    );
    hull.position.y = 0.5;
    const mast = new Mesh(
      new CylinderGeometry(0.3, 0.7, 4.4, 8),
      new MeshStandardNodeMaterial({ color: 0x334155, roughness: 0.6 })
    );
    mast.position.y = 3.2;
    const lantern = new Mesh(new SphereGeometry(0.95, 12, 10), new MeshBasicNodeMaterial({ color: colorHex }));
    lantern.position.y = 5.6;
    group.add(hull, mast, lantern);
    return group;
  }

  _buildProjectIslands() {
    const gltfLoader = new GLTFLoader();

    PROJECT_ISLANDS.forEach((data) => {
      const dirToCenter = new Vector3(-data.position.x, 0, -data.position.z).normalize();
      const dockAngle = Math.atan2(dirToCenter.x, dirToCenter.z);

      let sdfMesh = null;
      if (data.glbUrl) {
        const glbRoot = new Group();
        glbRoot.position.set(data.position.x, 0, data.position.z);
        glbRoot.rotation.y = dockAngle;
        glbRoot.matrixAutoUpdate = false;
        glbRoot.updateMatrix();
        this.scene.add(glbRoot);

        const p = new Promise((resolve) => {
          gltfLoader.load(
            data.glbUrl,
            (gltf) => {
              const model = gltf.scene;
              model.updateMatrixWorld(true);
              const box = new Box3().setFromObject(model);
              const size = new Vector3();
              const center = new Vector3();
              box.getSize(size);
              box.getCenter(center);

              const maxXZ = Math.max(size.x, size.z) || 1;
              const scale = (data.radius * 2.0) / maxXZ;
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
              resolve();
            },
            undefined,
            (err) => {
              console.error(`Failed to load ${data.glbUrl}:`, err);
              resolve();
            }
          );
        });
        this._glbPromises.push(p);
      } else {
        sdfMesh = createSDFIslandMesh(data, dockAngle, this.sharedUniforms);
        if (sdfMesh) this.scene.add(sdfMesh);
      }

      const dockDist = data.dockOffset ?? data.radius + 45;
      const dockX = data.position.x + dirToCenter.x * dockDist;
      const dockZ = data.position.z + dirToCenter.z * dockDist;
      const dockHeading = dockAngle + Math.PI;

      const harborRing = new Group();
      harborRing.position.set(dockX, 0, dockZ);
      const ringMat = new MeshBasicNodeMaterial({
        color: data.accentHex,
        transparent: true,
        opacity: 0.85,
        side: DoubleSide,
      });
      const ringMesh = new Mesh(new TorusGeometry(14, 0.58, 8, 40), ringMat);
      ringMesh.rotation.x = Math.PI / 2;
      ringMesh.position.y = 0.6;

      const beamMat = new MeshBasicNodeMaterial({
        color: data.accentHex,
        transparent: true,
        opacity: 0.14,
        side: DoubleSide,
        depthWrite: false,
      });
      const beam = new Mesh(new CylinderGeometry(0.8, 2.5, 100, 12, 1, true), beamMat);
      beam.position.y = 50;
      harborRing.add(ringMesh, beam);
      this.scene.add(harborRing);
      this.buoyancy.add(harborRing, { offset: 0.45, damping: 5, alignment: 0.9 });

      const perpX = -dirToCenter.z;
      const perpZ = dirToCenter.x;

      const buoyLeft = this._makeBuoy(data.accentHex);
      buoyLeft.position.set(dockX + perpX * 19, 0, dockZ + perpZ * 19);
      this.scene.add(buoyLeft);
      this.buoyancy.add(buoyLeft, { offset: 0.55, damping: 5, alignment: 0.85 });

      const buoyRight = this._makeBuoy(data.accentHex);
      buoyRight.position.set(dockX - perpX * 19, 0, dockZ - perpZ * 19);
      this.scene.add(buoyRight);
      this.buoyancy.add(buoyRight, { offset: 0.55, damping: 5, alignment: 0.85 });

      this.islands.push({
        ...data,
        dockAngle,
        sdfMesh,
        harborRing,
        ringMat,
        buoyLeft,
        buoyRight,
        dockX,
        dockZ,
        dockHeading,
        atmosphere: ISLAND_ATMOS[data.theme] || ISLAND_ATMOS.alabasta,
        visited: false,
      });
    });
  }

  _buildOuterRocks() {
    const spots = [
      [-430, -340, 1.3], [15, -455, 1.2], [445, -365, 1.25],
      [535, -110, 1.15], [515, 235, 1.3], [360, 445, 1.2],
      [-55, 495, 1.25], [-435, 395, 1.2], [-465, -15, 1.15],
    ];
    spots.forEach(([x, z, s], i) => {
      const radius = 18 * s;
      const mesh = makeRock(radius, i + 3);
      mesh.position.set(x, -radius * 0.25, z);
      mesh.rotation.set(Math.random() * 0.3, Math.random() * 6, Math.random() * 0.3);
      this.scene.add(mesh);
      this.rocks.push({ mesh, x, z, radius: radius * 0.9 });
    });
  }

  _buildBeliChests() {
    const chestSpots = [
      [-105, -120], [110, -130], [185, 20], [75, 165], [-135, 125],
      [5, -245], [295, -105], [260, 185], [-55, 295], [-240, 5],
    ];
    const boxGeo = new BoxGeometry(3.6, 2.5, 2.6);
    const bandGeo = new BoxGeometry(3.8, 0.6, 2.8);
    const haloGeo = new TorusGeometry(3.6, 0.25, 8, 24);

    chestSpots.forEach(([x, z], i) => {
      const group = new Group();
      const woodMat = new MeshStandardNodeMaterial({ color: 0x78350f, roughness: 0.7 });
      const goldMat = new MeshStandardNodeMaterial({
        color: 0xf5c451,
        emissive: 0x6b4700,
        metalness: 0.75,
        roughness: 0.25,
      });
      const haloMat = new MeshBasicNodeMaterial({ color: 0xfde047, transparent: true, opacity: 0.75 });

      const chest = new Mesh(boxGeo, woodMat);
      chest.position.y = 1.2;
      const band = new Mesh(bandGeo, goldMat);
      band.position.y = 2.0;
      const halo = new Mesh(haloGeo, haloMat);
      halo.rotation.x = Math.PI / 2;
      halo.position.y = 3.4;

      group.add(chest, band, halo);
      group.position.set(x, 0, z);
      this.scene.add(group);
      this.buoyancy.add(group, { offset: 0.35, damping: 5, alignment: 0.85 });

      this.stars.push({ group, star: chest, halo, x, z, phase: i * 0.8, collected: false });
    });
  }

  getIslandById(id) {
    return this.islands.find((i) => i.id === id) || null;
  }

  update(dt, elapsed, ship) {
    this.buoyancy.update(dt);

    for (const s of this.stars) {
      if (s.collected) continue;
      s.halo.rotation.z = elapsed * 2.1 + s.phase;
    }

    const sx = ship.position.x;
    const sz = ship.position.z;
    const shipR = ship.collisionRadius;

    let nearestDockIsland = null;
    let nearestDockDist = Infinity;
    let starCollected = false;
    let bumped = false;

    // Exact mathematical SDF collision against all 5 islands
    const sdfHit = getSceneSDF(this.islands, sx, 2.0, sz);
    if (sdfHit.dist < 0.25) {
      if (ship.applyImpact(sdfHit.nx, sdfHit.nz, 10)) bumped = true;
    }

    for (const isl of this.islands) {
      const dockDist = Math.hypot(sx - isl.dockX, sz - isl.dockZ);
      isl.ringMat.opacity = dockDist < 28 ? 0.95 : 0.55 + 0.2 * Math.sin(elapsed * 3.5);
      if (dockDist < 28 && dockDist < nearestDockDist) {
        nearestDockDist = dockDist;
        nearestDockIsland = isl;
      }
    }

    for (const s of this.stars) {
      if (s.collected) continue;
      if (Math.hypot(sx - s.x, sz - s.z) < shipR + 7.5) {
        s.collected = true;
        s.group.visible = false;
        starCollected = true;
      }
    }

    for (const r of this.rocks) {
      const dx = sx - r.x;
      const dz = sz - r.z;
      const dist = Math.hypot(dx, dz);
      if (dist < r.radius + shipR * 0.7) {
        const nx = dist > 0.01 ? dx / dist : 1;
        const nz = dist > 0.01 ? dz / dist : 0;
        if (ship.applyImpact(nx, nz, 12)) bumped = true;
      }
    }

    const radial = Math.hypot(sx, sz);
    if (radial > 1150) {
      ship.root.position.x = (sx / radial) * 1145;
      ship.root.position.z = (sz / radial) * 1145;
    }

    return { nearestDockIsland, starCollected, bumped };
  }
}
