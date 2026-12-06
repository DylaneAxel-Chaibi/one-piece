import {
  Group,
  Mesh,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Euler,
  Vector3,
  Color,
  CanvasTexture,
  SRGBColorSpace,
  PlaneGeometry,
  BoxGeometry,
  CylinderGeometry,
  ConeGeometry,
  SphereGeometry,
  TorusGeometry,
  IcosahedronGeometry,
  BufferAttribute,
  MeshStandardNodeMaterial,
  MeshBasicNodeMaterial,
  DoubleSide,
} from 'three/webgpu';
import {
  Fn,
  uv,
  vec2,
  vec3,
  float,
  uniform,
  sin,
  cos,
  fract,
  smoothstep,
  mix,
  abs,
} from 'three/tsl';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------------------
// Deterministic noise & geometry helpers
// ---------------------------------------------------------------------------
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
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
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

function seededRand(seed) {
  let s = (seed * 9301 + 49297) % 233280;
  return () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };
}

const _tmpMat = new Matrix4();
const _tmpQuat = new Quaternion();
const _tmpEuler = new Euler();
const _tmpPos = new Vector3();
const _tmpScale = new Vector3();
const _tmpCol = new Color();

/**
 * Normalizes a BufferGeometry (non-indexed, position + normal + vertex color only)
 * and applies an optional transform matrix so it can be safely merged.
 */
function prepareGeo(geo, colorHex, px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== 'position' && name !== 'normal') {
      g.deleteAttribute(name);
    }
  }
  _tmpEuler.set(rx, ry, rz);
  _tmpQuat.setFromEuler(_tmpEuler);
  _tmpPos.set(px, py, pz);
  _tmpScale.set(sx, sy, sz);
  _tmpMat.compose(_tmpPos, _tmpQuat, _tmpScale);
  g.applyMatrix4(_tmpMat);
  g.computeVertexNormals();

  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  _tmpCol.setHex(colorHex);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = _tmpCol.r;
    colors[i * 3 + 1] = _tmpCol.g;
    colors[i * 3 + 2] = _tmpCol.b;
  }
  g.setAttribute('color', new BufferAttribute(colors, 3));
  return g;
}

function buildMergedMesh(geos, materialOpts = {}) {
  if (!geos.length) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  const mesh = new Mesh(
    merged,
    new MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.78,
      metalness: 0.04,
      ...materialOpts,
    })
  );
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

function createInstanced(geo, mat, transforms, colors = null) {
  const mesh = new InstancedMesh(geo, mat, transforms.length);
  transforms.forEach((t, i) => {
    _tmpEuler.set(t.rx || 0, t.ry || 0, t.rz || 0);
    _tmpQuat.setFromEuler(_tmpEuler);
    _tmpPos.set(t.x || 0, t.y || 0, t.z || 0);
    _tmpScale.set(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1);
    _tmpMat.compose(_tmpPos, _tmpQuat, _tmpScale);
    mesh.setMatrixAt(i, _tmpMat);
    if (colors && colors[i] !== undefined) {
      _tmpCol.setHex(colors[i]);
      mesh.setColorAt(i, _tmpCol);
    }
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/**
 * Creates a standard wooden harbor pier extending along +Z from `pierStart`
 * with warm glowing harbor lanterns at the tip.
 */
function buildHarborPier(pierStart, pierLen, accentHex, woodColor = 0x7c4d2b) {
  const parts = [];
  const deckGeo = new BoxGeometry(7.2, 0.8, pierLen);
  parts.push(prepareGeo(deckGeo, woodColor, 0, 2.2, pierStart + pierLen * 0.5));
  deckGeo.dispose();

  const postGeo = new CylinderGeometry(0.32, 0.38, 7.6, 7);
  const steps = Math.max(4, Math.floor(pierLen / 5.5));
  for (let p = 0; p < steps; p++) {
    const pz = pierStart + 3 + p * ((pierLen - 5) / Math.max(1, steps - 1));
    parts.push(prepareGeo(postGeo, 0x54331c, -3.0, -0.4, pz));
    parts.push(prepareGeo(postGeo, 0x54331c, 3.0, -0.4, pz));
  }
  postGeo.dispose();

  const lampPostGeo = new CylinderGeometry(0.2, 0.25, 3.6, 7);
  parts.push(prepareGeo(lampPostGeo, 0x432818, -3.1, 3.8, pierStart + pierLen - 1.2));
  parts.push(prepareGeo(lampPostGeo, 0x432818, 3.1, 3.8, pierStart + pierLen - 1.2));
  lampPostGeo.dispose();

  const g = new Group();
  g.add(buildMergedMesh(parts, { roughness: 0.85 }));

  const bulbGeo = new SphereGeometry(0.68, 10, 8);
  const bulbMat = new MeshBasicNodeMaterial({ color: accentHex });
  [-3.1, 3.1].forEach((px) => {
    const bulb = new Mesh(bulbGeo, bulbMat);
    bulb.position.set(px, 5.8, pierStart + pierLen - 1.2);
    g.add(bulb);
  });

  return g;
}

/**
 * Creates a lightweight InstancedMesh particle cloud animated each frame.
 */
function makeParticleSystem({ count, geo, mat, initFn, updateFn }) {
  const mesh = new InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  const state = [];
  for (let i = 0; i < count; i++) {
    const s = initFn(i);
    state.push(s);
    _tmpEuler.set(s.rx || 0, s.ry || 0, s.rz || 0);
    _tmpQuat.setFromEuler(_tmpEuler);
    _tmpPos.set(s.x, s.y, s.z);
    _tmpScale.set(s.sx ?? 1, s.sy ?? 1, s.sz ?? 1);
    _tmpMat.compose(_tmpPos, _tmpQuat, _tmpScale);
    mesh.setMatrixAt(i, _tmpMat);
  }
  mesh.instanceMatrix.needsUpdate = true;

  const animator = (elapsed, dt) => {
    for (let i = 0; i < count; i++) {
      const s = state[i];
      updateFn(s, elapsed, dt, i);
      _tmpEuler.set(s.rx || 0, s.ry || 0, s.rz || 0);
      _tmpQuat.setFromEuler(_tmpEuler);
      _tmpPos.set(s.x, s.y, s.z);
      _tmpScale.set(s.sx ?? 1, s.sy ?? 1, s.sz ?? 1);
      _tmpMat.compose(_tmpPos, _tmpQuat, _tmpScale);
      mesh.setMatrixAt(i, _tmpMat);
    }
    mesh.instanceMatrix.needsUpdate = true;
  };
  return { mesh, animator };
}

/**
 * Creates a TSL UV-scrolling water / waterfall material.
 */
function makeScrollingWaterMaterial({
  baseHex = 0x38bdf8,
  foamHex = 0xe0f7ff,
  speedY = -0.85,
  speedX = 0.0,
  opacity = 0.84,
  streaks = 10.0,
}) {
  const uTime = uniform(0);
  const cBase = vec3(new Color(baseHex).r, new Color(baseHex).g, new Color(baseHex).b);
  const cFoam = vec3(new Color(foamHex).r, new Color(foamHex).g, new Color(foamHex).b);

  const colorNode = Fn(() => {
    const p = uv();
    const flow = vec2(p.x.mul(streaks).add(uTime.mul(speedX)), p.y.mul(4.0).add(uTime.mul(speedY)));
    const wave1 = sin(flow.x.mul(6.283).add(sin(flow.y.mul(4.0)).mul(1.2))).mul(0.5).add(0.5);
    const wave2 = cos(flow.y.mul(10.0).sub(flow.x.mul(3.0))).mul(0.5).add(0.5);
    const band = smoothstep(0.58, 0.96, wave1.mul(0.65).add(wave2.mul(0.35)));
    const rimFoam = smoothstep(0.84, 1.0, p.y).add(smoothstep(0.16, 0.0, p.y)).mul(0.55);
    const f = fract(band.add(rimFoam).clamp(0.0, 1.0));
    return mix(cBase, cFoam, f);
  })();

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    opacity,
    side: DoubleSide,
    depthWrite: false,
  });
  mat.colorNode = colorNode;
  return { mat, uTime };
}

function makeBannerTexture(text, bgCss = '#0f294a', fgCss = '#f8fafc', borderCss = '#f5c451') {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bgCss;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = borderCss;
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  ctx.fillStyle = fgCss;
  ctx.font = 'bold 88px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 4);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

function makeSailTexture() {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 200, 256, 56);
  // Stylized Marine seagull emblem
  ctx.strokeStyle = '#1e3a8a';
  ctx.lineWidth = 14;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(48, 128);
  ctx.quadraticCurveTo(92, 74, 128, 118);
  ctx.quadraticCurveTo(164, 74, 208, 128);
  ctx.stroke();
  ctx.fillStyle = '#1e3a8a';
  ctx.font = 'bold 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('MARINE', 128, 178);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------------------
// 1. ALABASTA (Desert Kingdom & Sandora River)
// ---------------------------------------------------------------------------
export function createAlabasta(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~54
  const span = r * 3.0;
  const rand = seededRand(101);

  // Terrain: desert dunes + central Sandora River channel + rear Alubarna plateau
  const terrainGeo = new PlaneGeometry(span, span, 80, 80);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const cDuneLight = new Color(0xe6b86a);
  const cDuneDeep = new Color(0xc88a36);
  const cWetSand = new Color(0x9a7440);
  const cPlateau = new Color(0xd9a75a);
  const cOasis = new Color(0x659b47);
  const col = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const angle = Math.atan2(z, x);
    const coastNoise = fbm3(Math.cos(angle) * 1.4 + 2.1, 0.3, Math.sin(angle) * 1.4 + 2.1) * 0.16;
    const effR = r * (1.06 + coastNoise);
    const radial = Math.hypot(x, z) / effR;

    let y = -17;
    let isRiver = false;
    let isOasis = false;

    if (radial < 1.32) {
      const falloff = Math.max(0, 1 - radial / 1.32);
      const dunes =
        Math.sin(x * 0.11 + z * 0.06) * 1.4 +
        fbm3(x * 0.045 + 3.2, 0.7, z * 0.045 + 1.4) * 3.2;

      // Sandora River cuts down the center (x ~ 0) from z = -r*0.75 to z = +r*1.15
      const riverCenter = Math.sin(z * 0.05) * 3.5;
      const distToRiver = Math.abs(x - riverCenter);
      const riverHalfW = 7.5 + Math.max(0, z * 0.06);

      // Alubarna flat-topped desert mesa on the -X / rear-left side (x < -12, z < 16)
      const mesaDist = Math.hypot((x + 22) / 24, (z + 12) / 22);
      const mesa = mesaDist < 1.0 ? Math.min(1, (1.0 - mesaDist) * 3.2) * 12.5 : 0;

      y = -15 + 19.5 * Math.pow(falloff, 1.15) + dunes * Math.min(1, falloff * 1.4) + mesa;

      if (z > -r * 0.78 && distToRiver < riverHalfW && radial < 1.1) {
        const bankT = Math.max(0, 1 - distToRiver / riverHalfW);
        y -= bankT * 8.5;
        if (bankT > 0.45) isRiver = true;
        else if (bankT > 0.15) isOasis = true;
      }
    }

    pos.setY(i, y);

    if (isRiver || y < 0.2) {
      col.copy(cWetSand).lerp(cDuneLight, Math.max(0, (y + 3) / 4));
    } else if (isOasis && y < 5.5) {
      col.copy(cDuneLight).lerp(cOasis, 0.55);
    } else if (y > 12) {
      col.copy(cPlateau).lerp(cDuneDeep, Math.min(1, (y - 12) / 6));
    } else {
      const t = Math.min(1, Math.max(0, (y - 1.5) / 8));
      col.copy(cDuneLight).lerp(cDuneDeep, t);
    }

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  terrainGeo.setAttribute('color', new BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.02 })
  );
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  archRoot.add(terrainMesh);

  // Sandora River animated turquoise water + heat-haze shimmer
  const { mat: riverMat, uTime: riverTime } = makeScrollingWaterMaterial({
    baseHex: 0x0d9488,
    foamHex: 0x99f6e4,
    speedY: 0.45,
    speedX: 0.12,
    opacity: 0.82,
    streaks: 6.0,
  });
  const riverMesh = new Mesh(new PlaneGeometry(16, r * 1.85, 8, 24), riverMat);
  riverMesh.rotation.x = -Math.PI / 2;
  riverMesh.position.set(0, 0.65, r * 0.12);
  archRoot.add(riverMesh);
  animators.push((elapsed) => {
    riverTime.value = elapsed;
  });

  // --- Merged Static Architecture: Alubarna Mesa Cliffs, Terraced Stairs, Royal Palace, Clock Tower, Nanohana ---
  const stoneParts = [];
  const goldParts = [];
  const emissiveParts = [];

  const C_SANDSTONE = 0xf4dfb6;
  const C_DARK_SAND = 0xd6b072;
  const C_PALACE_WHITE = 0xfef9ec;
  const C_ROYAL_BLUE = 0x1d4ed8;
  const C_GOLD = 0xf5c451;

  // Alubarna Mesa plateau cap & terraced staircases leading up from the river
  const plateauY = 14.5;
  const mesaBase = new CylinderGeometry(21, 24, 11, 14);
  stoneParts.push(prepareGeo(mesaBase, C_DARK_SAND, -22, 9.0, -12));
  mesaBase.dispose();

  // Grand terraced staircases facing the river (+X)
  const stepGeo = new BoxGeometry(3.0, 1.4, 9.0);
  for (let s = 0; s < 6; s++) {
    stoneParts.push(prepareGeo(stepGeo, C_SANDSTONE, -3.5 - s * 2.1, 4.5 + s * 1.6, -4));
  }
  stepGeo.dispose();

  // Royal Palace at peak of Alubarna (-22, plateauY, -12)
  const palaceBody = new BoxGeometry(20, 7.5, 17);
  stoneParts.push(prepareGeo(palaceBody, C_PALACE_WHITE, -22, plateauY + 3.7, -12));
  palaceBody.dispose();

  const palaceUpper = new BoxGeometry(14, 4.2, 12);
  stoneParts.push(prepareGeo(palaceUpper, C_PALACE_WHITE, -22, plateauY + 9.2, -12));
  palaceUpper.dispose();

  const mainDome = new SphereGeometry(6.8, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.56);
  stoneParts.push(prepareGeo(mainDome, C_PALACE_WHITE, -22, plateauY + 11.0, -12));
  mainDome.dispose();

  const finialGeo = new ConeGeometry(0.85, 5.5, 8);
  goldParts.push(prepareGeo(finialGeo, C_GOLD, -22, plateauY + 20.2, -12));
  finialGeo.dispose();

  // Colonnades & 4 tall minarets
  const colGeo = new CylinderGeometry(0.45, 0.5, 6.8, 8);
  for (let c = -3; c <= 3; c++) {
    stoneParts.push(prepareGeo(colGeo, C_PALACE_WHITE, -22 + c * 2.5, plateauY + 3.4, -2.8));
  }
  colGeo.dispose();

  const minaretGeo = new CylinderGeometry(1.1, 1.45, 14.5, 10);
  const minaretCapGeo = new ConeGeometry(1.6, 3.8, 10);
  [[-31, -20], [-13, -20], [-31, -4], [-13, -4]].forEach(([mx, mz]) => {
    stoneParts.push(prepareGeo(minaretGeo, C_SANDSTONE, mx, plateauY + 7.2, mz));
    goldParts.push(prepareGeo(minaretCapGeo, C_GOLD, mx, plateauY + 16.3, mz));
  });
  minaretGeo.dispose();
  minaretCapGeo.dispose();

  // Alubarna Clock Tower in central plaza
  const clockX = -8;
  const clockZ = -18;
  const clockBaseGeo = new BoxGeometry(4.6, 20, 4.6);
  stoneParts.push(prepareGeo(clockBaseGeo, C_SANDSTONE, clockX, plateauY + 6.5, clockZ));
  clockBaseGeo.dispose();

  const clockRoofGeo = new ConeGeometry(3.6, 5.5, 4);
  goldParts.push(prepareGeo(clockRoofGeo, C_GOLD, clockX, plateauY + 19.2, clockZ, 0, Math.PI / 4, 0));
  clockRoofGeo.dispose();

  const clockFaceGeo = new CylinderGeometry(1.75, 1.75, 4.85, 16);
  emissiveParts.push(prepareGeo(clockFaceGeo, 0xfef08a, clockX, plateauY + 13.5, clockZ, Math.PI / 2, 0, 0));
  emissiveParts.push(prepareGeo(clockFaceGeo, 0xfef08a, clockX, plateauY + 13.5, clockZ, 0, 0, Math.PI / 2));
  clockFaceGeo.dispose();

  // Nanohana Port Town market stalls & moored river skiffs near river mouth (+Z)
  const canopyColors = [0xdc2626, 0x0ea5e9, 0xf59e0b, 0x10b981];
  const stallPostGeo = new BoxGeometry(3.4, 2.2, 2.8);
  const canopyGeo = new ConeGeometry(2.8, 1.4, 4);
  [
    [13, 4.2, 24], [18, 4.0, 29], [14, 3.8, 35], [-13, 4.0, 27], [-17, 3.8, 33],
  ].forEach(([sx, sy, sz], idx) => {
    stoneParts.push(prepareGeo(stallPostGeo, 0x8b5a2b, sx, sy, sz));
    stoneParts.push(prepareGeo(canopyGeo, canopyColors[idx % canopyColors.length], sx, sy + 1.8, sz, 0, Math.PI / 4, 0));
  });
  stallPostGeo.dispose();
  canopyGeo.dispose();

  // Moored skiffs along the river mouth
  const skiffGeo = new BoxGeometry(2.1, 0.8, 5.8);
  [
    [5.2, 0.9, 31, 0.12], [-5.4, 0.9, 28, -0.18], [4.8, 0.9, 39, -0.08],
  ].forEach(([bx, by, bz, rot]) => {
    stoneParts.push(prepareGeo(skiffGeo, 0x7c4d2b, bx, by, bz, 0, rot, 0));
  });
  skiffGeo.dispose();

  archRoot.add(buildMergedMesh(stoneParts, { roughness: 0.82 }));
  archRoot.add(buildMergedMesh(goldParts, { roughness: 0.25, metalness: 0.8 }));
  archRoot.add(
    new Mesh(
      mergeGeometries(emissiveParts, false),
      new MeshBasicNodeMaterial({ vertexColors: true })
    )
  );
  emissiveParts.forEach((g) => g.dispose());

  // --- InstancedMesh: Tiered Sandstone Houses in Alubarna ---
  const houseBodyGeo = new BoxGeometry(3.8, 3.2, 3.6);
  const houseDomeGeo = new SphereGeometry(1.75, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const houseTransforms = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const rad = 10 + (i % 3) * 5.2;
    houseTransforms.push({
      x: -22 + Math.cos(a) * rad,
      y: plateauY + 0.5,
      z: -12 + Math.sin(a) * rad,
      ry: a + rand() * 0.5,
      sx: 0.85 + rand() * 0.4,
      sy: 0.8 + rand() * 0.6,
      sz: 0.85 + rand() * 0.4,
    });
  }
  // Also add Nanohana hillside houses on +X bank
  for (let i = 0; i < 10; i++) {
    houseTransforms.push({
      x: 15 + rand() * 16,
      y: 4.5 + rand() * 2.5,
      z: 10 + rand() * 24,
      ry: rand() * Math.PI,
      sx: 0.9 + rand() * 0.35,
      sy: 0.85 + rand() * 0.4,
      sz: 0.9 + rand() * 0.35,
    });
  }
  const houseMat = new MeshStandardNodeMaterial({ color: C_SANDSTONE, roughness: 0.8 });
  archRoot.add(createInstanced(houseBodyGeo, houseMat, houseTransforms));
  const domeTransforms = houseTransforms.map((t) => ({ ...t, y: t.y + 1.6 * t.sy }));
  archRoot.add(createInstanced(houseDomeGeo, new MeshStandardNodeMaterial({ color: C_PALACE_WHITE, roughness: 0.65 }), domeTransforms));

  // --- InstancedMesh: Oasis Palm Trees ---
  const palmSpots = [
    [9, 3.2, 16], [11, 3.6, 2], [10, 3.8, -14], [-10, 3.2, 18], [-11, 3.4, 8],
    [16, 4.2, -6], [22, 4.8, 12], [-28, 4.5, 22], [14, 3.5, 22], [-9, 3.4, 28],
    [26, 4.8, -16], [-12, 3.6, -28], [18, 4.0, -25], [8, 3.2, 32],
  ];
  const palmTrunkGeo = new CylinderGeometry(0.28, 0.46, 6.2, 7);
  const palmFrondGeo = new ConeGeometry(2.2, 2.2, 5);
  const palmTrunks = palmSpots.map(([x, y, z], i) => ({
    x,
    y: y + 2.6,
    z,
    rz: 0.08 * Math.sin(i),
    ry: i * 1.1,
    sy: 0.85 + (i % 3) * 0.18,
  }));
  const palmCrowns = palmSpots.map(([x, y, z], i) => ({
    x,
    y: y + 5.6 + (i % 3) * 0.5,
    z,
    ry: i * 1.1,
    sx: 1.2,
    sy: 0.45,
    sz: 1.2,
  }));
  archRoot.add(createInstanced(palmTrunkGeo, new MeshStandardNodeMaterial({ color: 0x7a5638, roughness: 0.9 }), palmTrunks));
  archRoot.add(createInstanced(palmFrondGeo, new MeshStandardNodeMaterial({ color: 0x3b8c3e, roughness: 0.65 }), palmCrowns));

  // --- Fluttering Royal Blue-and-Gold Banners ---
  const banners = [];
  const bannerGeo = new PlaneGeometry(1.4, 4.2, 2, 6);
  const bannerMat = new MeshStandardNodeMaterial({ color: C_ROYAL_BLUE, side: DoubleSide, roughness: 0.6 });
  [[-29, plateauY + 11, -3.5], [-15, plateauY + 11, -3.5], [-22, plateauY + 13, -3.5]].forEach(([bx, by, bz], idx) => {
    const b = new Mesh(bannerGeo, bannerMat);
    b.position.set(bx, by, bz);
    archRoot.add(b);
    banners.push({ mesh: b, phase: idx * 1.3 });
  });
  animators.push((elapsed) => {
    for (const b of banners) {
      b.mesh.rotation.x = Math.sin(elapsed * 3.2 + b.phase) * 0.16;
    }
  });

  // --- Drifting Sand / Dust Particles ---
  const sandParticles = makeParticleSystem({
    count: 75,
    geo: new IcosahedronGeometry(0.28, 0),
    mat: new MeshBasicNodeMaterial({ color: 0xfde68a, transparent: true, opacity: 0.5 }),
    initFn: () => ({
      x: (rand() - 0.5) * r * 1.8,
      y: 3 + rand() * 14,
      z: (rand() - 0.5) * r * 1.8,
      vx: 2.5 + rand() * 3.0,
      phase: rand() * Math.PI * 2,
      sx: 0.7 + rand() * 0.8,
      sy: 0.4,
      sz: 0.7 + rand() * 0.8,
    }),
    updateFn: (s, elapsed, dt) => {
      s.x += s.vx * dt;
      s.y += Math.sin(elapsed * 1.8 + s.phase) * 0.02;
      if (s.x > r) s.x = -r;
    },
  });
  archRoot.add(sandParticles.mesh);
  animators.push(sandParticles.animator);

  // Harbor Pier at river mouth (+Z)
  const pierStart = r * 0.78;
  const pierLen = 26;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex));

  const dockDist = pierStart + pierLen + 15;
  const colliders = [
    {
      x: island.position.x,
      z: island.position.z,
      radius: r * 0.94,
    },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xf2d29b,
      fogDensity: 0.00024,
      sunColor: 0xffe4a8,
      sunIntensity: 2.95,
    },
  };
}

// ---------------------------------------------------------------------------
// 2. ENIES LOBBY (The Judicial Island of Eternal Day)
// ---------------------------------------------------------------------------
export function createEniesLobby(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~54
  const rand = seededRand(202);

  // Abyssal Void Core + Inward-Curving Circular Waterfall
  const abyssFloor = new Mesh(
    new CylinderGeometry(r * 1.02, r * 1.02, 2, 40),
    new MeshBasicNodeMaterial({ color: 0x041320 })
  );
  abyssFloor.position.y = -10;
  archRoot.add(abyssFloor);

  // Inward-curving circular waterfall rim (animated UV-scrolling water shader)
  const { mat: fallMat, uTime: fallTime } = makeScrollingWaterMaterial({
    baseHex: 0x38bdf8,
    foamHex: 0xf0fdff,
    speedY: -1.15,
    speedX: 0.15,
    opacity: 0.85,
    streaks: 18.0,
  });
  const outerRim = new Mesh(new CylinderGeometry(r * 1.12, r * 0.96, 12, 48, 1, true), fallMat);
  outerRim.position.y = -3.8;
  archRoot.add(outerRim);

  const foamTorus = new Mesh(
    new TorusGeometry(r * 1.04, 1.9, 10, 48),
    new MeshBasicNodeMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.65 })
  );
  foamTorus.rotation.x = Math.PI / 2;
  foamTorus.position.y = 0.7;
  archRoot.add(foamTorus);

  animators.push((elapsed) => {
    fallTime.value = elapsed;
    foamTorus.rotation.z = elapsed * 0.18;
  });

  // --- Merged Static Stone Architecture: Main Island Plateau, Bridges, Courthouse, Tower of Justice, Gates of Justice, Sea Train ---
  const marbleParts = [];
  const roofParts = [];
  const steelParts = [];
  const emissiveParts = [];

  const C_MARBLE = 0xf1f5f9;
  const C_STONE = 0xcbd5e1;
  const C_ROOF_BLUE = 0x1e3a5f;
  const C_CRIMSON = 0xdc2626;
  const C_STEEL = 0x475569;

  // Main Judicial Island (center-front)
  const mainBase = new CylinderGeometry(28, 25, 16, 24);
  marbleParts.push(prepareGeo(mainBase, C_STONE, 0, 1.5, 4));
  mainBase.dispose();

  const mainPlaza = new CylinderGeometry(27, 27.5, 1.4, 24);
  marbleParts.push(prepareGeo(mainPlaza, C_MARBLE, 0, 9.8, 4));
  mainPlaza.dispose();

  // Wide stone bridge connecting Front Gate (+Z) to Main Island
  const frontBridge = new BoxGeometry(12, 2.2, 24);
  marbleParts.push(prepareGeo(frontBridge, C_MARBLE, 0, 8.8, 36));
  frontBridge.dispose();

  // Front Gatehouse
  const gateTower = new BoxGeometry(16, 12, 6);
  marbleParts.push(prepareGeo(gateTower, C_MARBLE, 0, 14, 46));
  gateTower.dispose();

  // Central Courthouse with grand steps & triangular pediment
  const courtBody = new BoxGeometry(22, 12, 16);
  marbleParts.push(prepareGeo(courtBody, C_MARBLE, 0, 16.5, 2));
  courtBody.dispose();

  const courtRoof = new ConeGeometry(15.5, 5.5, 4);
  roofParts.push(prepareGeo(courtRoof, C_ROOF_BLUE, 0, 25.0, 2, 0, Math.PI / 4, 0));
  courtRoof.dispose();

  // Courthouse front steps
  const stepGeo = new BoxGeometry(14, 1.2, 2.2);
  for (let s = 0; s < 4; s++) {
    marbleParts.push(prepareGeo(stepGeo, C_MARBLE, 0, 10.6 + s * 0.9, 12.5 - s * 1.4));
  }
  stepGeo.dispose();

  // Drawbridge / Suspension Bridge spanning chasm to Tower of Justice
  const drawBridge = new BoxGeometry(8, 1.4, 16);
  marbleParts.push(prepareGeo(drawBridge, C_STONE, 0, 11.2, -13));
  drawBridge.dispose();

  // Tower of Justice (imposing rectangular fortress at rear)
  const tojBase = new CylinderGeometry(13, 12, 14, 8);
  marbleParts.push(prepareGeo(tojBase, C_STONE, 0, 3.5, -26));
  tojBase.dispose();

  const tojBody = new BoxGeometry(15, 26, 14);
  marbleParts.push(prepareGeo(tojBody, C_MARBLE, 0, 23.0, -26));
  tojBody.dispose();

  const tojCrown = new BoxGeometry(17.5, 3.2, 16.5);
  roofParts.push(prepareGeo(tojCrown, C_CRIMSON, 0, 37.2, -26));
  tojCrown.dispose();

  const tojSpire = new ConeGeometry(10.5, 9.5, 4);
  roofParts.push(prepareGeo(tojSpire, C_ROOF_BLUE, 0, 43.2, -26, 0, Math.PI / 4, 0));
  tojSpire.dispose();

  // Giant stone statues flanking Tower of Justice entrance
  const statueGeo = new BoxGeometry(2.6, 8.5, 2.6);
  marbleParts.push(prepareGeo(statueGeo, 0x94a3b8, -5.5, 14.5, -18.5));
  marbleParts.push(prepareGeo(statueGeo, 0x94a3b8, 5.5, 14.5, -18.5));
  statueGeo.dispose();

  // Arched glowing windows on Tower of Justice & Courthouse
  const winGeo = new BoxGeometry(1.8, 3.2, 0.5);
  [-4, 0, 4].forEach((wx) => {
    emissiveParts.push(prepareGeo(winGeo, 0xfef9c3, wx, 26, -18.9));
    emissiveParts.push(prepareGeo(winGeo, 0xfef9c3, wx, 19, -18.9));
    emissiveParts.push(prepareGeo(winGeo, 0xfef9c3, wx * 1.4, 17, 10.1));
  });
  winGeo.dispose();

  // Colossal Gates of Justice in misty background (-Z)
  const gatePillarGeo = new BoxGeometry(7.5, 58, 7.5);
  steelParts.push(prepareGeo(gatePillarGeo, C_STEEL, -18, 26, -54));
  steelParts.push(prepareGeo(gatePillarGeo, C_STEEL, 18, 26, -54));
  gatePillarGeo.dispose();

  const gateLintelGeo = new BoxGeometry(48, 7, 8.5);
  steelParts.push(prepareGeo(gateLintelGeo, C_STEEL, 0, 52, -54));
  gateLintelGeo.dispose();

  const gateLeafGeo = new BoxGeometry(14, 46, 2.5);
  steelParts.push(prepareGeo(gateLeafGeo, 0x64748b, -7.5, 23, -53));
  steelParts.push(prepareGeo(gateLeafGeo, 0x64748b, 7.5, 23, -53));
  gateLeafGeo.dispose();

  // Sea Train elevated railway tracks skimming above ocean on the +X side
  const railGeo = new BoxGeometry(0.45, 0.45, 76);
  steelParts.push(prepareGeo(railGeo, 0x334155, 21, 3.8, 42));
  steelParts.push(prepareGeo(railGeo, 0x334155, 24.5, 3.8, 42));
  railGeo.dispose();

  archRoot.add(buildMergedMesh(marbleParts, { roughness: 0.65 }));
  archRoot.add(buildMergedMesh(roofParts, { roughness: 0.55 }));
  archRoot.add(buildMergedMesh(steelParts, { roughness: 0.4, metalness: 0.65 }));
  archRoot.add(new Mesh(mergeGeometries(emissiveParts, false), new MeshBasicNodeMaterial({ vertexColors: true })));
  emissiveParts.forEach((g) => g.dispose());

  // --- InstancedMesh: Greco-Roman Columns & Sea Train Track Pillars ---
  const colGeo = new CylinderGeometry(0.55, 0.65, 9.0, 10);
  const colTransforms = [];
  for (let i = -3; i <= 3; i++) {
    colTransforms.push({ x: i * 3.1, y: 15.0, z: 10.6 });
  }
  // Flanking neoclassical buildings
  [-19, 19].forEach((bx) => {
    for (let j = -2; j <= 2; j++) {
      colTransforms.push({ x: bx, y: 14.2, z: 4 + j * 3.6, sx: 0.85, sy: 0.85, sz: 0.85 });
    }
  });
  archRoot.add(createInstanced(colGeo, new MeshStandardNodeMaterial({ color: C_MARBLE, roughness: 0.55 }), colTransforms));

  const railPillarGeo = new CylinderGeometry(0.9, 1.1, 8.0, 8);
  const railPillars = [];
  for (let z = 10; z <= 78; z += 11) {
    railPillars.push({ x: 22.75, y: 0.0, z });
  }
  archRoot.add(createInstanced(railPillarGeo, new MeshStandardNodeMaterial({ color: C_STONE, roughness: 0.7 }), railPillars));

  // --- Rising Sea-Spray Mist Particles around the Abyssal Waterfall ---
  const mistParticles = makeParticleSystem({
    count: 90,
    geo: new IcosahedronGeometry(1.1, 1),
    mat: new MeshBasicNodeMaterial({ color: 0xe0f7ff, transparent: true, opacity: 0.35, depthWrite: false }),
    initFn: (i) => {
      const a = (i / 90) * Math.PI * 2 + rand() * 0.2;
      const rad = r * (0.96 + rand() * 0.14);
      return {
        x: Math.cos(a) * rad,
        y: -2 + rand() * 7,
        z: Math.sin(a) * rad,
        vy: 1.8 + rand() * 2.2,
        sx: 1.0 + rand() * 1.4,
        sy: 0.7 + rand() * 0.8,
        sz: 1.0 + rand() * 1.4,
      };
    },
    updateFn: (s, _elapsed, dt) => {
      s.y += s.vy * dt;
      if (s.y > 9.5) s.y = -2.5;
    },
  });
  archRoot.add(mistParticles.mesh);
  animators.push(mistParticles.animator);

  // Harbor Pier extending from Front Gate (+Z)
  const pierStart = r * 0.86;
  const pierLen = 22;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex, 0x94a3b8));

  const dockDist = pierStart + pierLen + 15;
  const colliders = [
    { x: island.position.x, z: island.position.z, radius: r * 1.05 },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xd9f4ff,
      fogDensity: 0.00014,
      sunColor: 0xffffff,
      sunIntensity: 3.15,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. MARINEFORD (Marine Headquarters)
// ---------------------------------------------------------------------------
export function createMarineford(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~54
  const span = r * 2.9;
  const rand = seededRand(303);

  // Crescent-shaped (half-moon) fortified island enclosing Oris Plaza & Crescent Bay
  const terrainGeo = new PlaneGeometry(span, span, 76, 76);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const cBrick = new Color(0xc8bfb2);
  const cStone = new Color(0x9ca3af);
  const cPlaza = new Color(0xdcd6cb);
  const cWet = new Color(0x4b5563);
  const col = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const radial = Math.hypot(x, z) / (r * 1.05);

    let y = -16;
    if (radial < 1.25) {
      const falloff = Math.max(0, 1 - radial / 1.25);
      // Carve deep crescent harbor bay on the +Z side
      const bayDist = Math.hypot(x / 24, (z - 22) / 30);
      const bayCarve = bayDist < 1.0 ? Math.pow(1 - bayDist, 0.7) * 20 : 0;
      y = -14 + 21 * Math.pow(falloff, 0.9) - bayCarve;
      // Flatten Oris Plaza
      if (z > -20 && z < 8 && Math.abs(x) < 22 && y > 3.5) {
        y = 5.0;
      }
    }
    pos.setY(i, y);

    if (y < 0.2) col.copy(cWet);
    else if (y > 4.6 && y < 5.4) col.copy(cPlaza);
    else col.copy(cBrick).lerp(cStone, Math.min(1, Math.max(0, y / 12)));

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  terrainGeo.setAttribute('color', new BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 })
  );
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  archRoot.add(terrainMesh);

  // --- Merged Static Architecture: Marine HQ Fortress, Sea Walls, Execution Scaffold, Warships ---
  const wallParts = [];
  const roofParts = [];
  const woodParts = [];
  const goldParts = [];

  const C_PLASTER = 0xf8fafc;
  const C_KAWARA = 0x1e3a8a;
  const C_GOLD = 0xf5c451;
  const C_WOOD = 0x78350f;
  const C_WALL = 0xdbe2ea;

  const baseY = 5.5;
  // Multi-tiered Japanese Castle Keep at rear (-Z = -20)
  const tiers = [
    [28, 8.5, 20, 0],
    [21, 7.5, 16, 8.5],
    [14.5, 6.5, 12, 16.0],
    [9.5, 5.0, 8.5, 22.5],
  ];
  tiers.forEach(([w, h, d, oy]) => {
    const bGeo = new BoxGeometry(w, h, d);
    wallParts.push(prepareGeo(bGeo, C_PLASTER, 0, baseY + oy + h * 0.5, -20));
    bGeo.dispose();

    const rGeo = new ConeGeometry(Math.max(w, d) * 0.78, 3.2, 4);
    roofParts.push(prepareGeo(rGeo, C_KAWARA, 0, baseY + oy + h + 1.2, -20, 0, Math.PI / 4, 0));
    rGeo.dispose();
  });

  // Gold shachihoko roof ornaments
  const shachiGeo = new ConeGeometry(0.9, 3.2, 6);
  goldParts.push(prepareGeo(shachiGeo, C_GOLD, -3.5, baseY + 30.8, -20, 0, 0, 0.2));
  goldParts.push(prepareGeo(shachiGeo, C_GOLD, 3.5, baseY + 30.8, -20, 0, 0, -0.2));
  shachiGeo.dispose();

  // "MARINE" Signboard across upper facade
  const signTex = makeBannerTexture('MARINE', '#0f294a', '#ffffff', '#f5c451');
  if (signTex) {
    const signMesh = new Mesh(
      new PlaneGeometry(14, 4.2),
      new MeshBasicNodeMaterial({ map: signTex })
    );
    signMesh.position.set(0, baseY + 18.8, -12.8);
    archRoot.add(signMesh);
  }

  // Crescent Harbor Sea Walls
  const wallSegGeo = new BoxGeometry(9.5, 7.5, 4.5);
  for (let i = 0; i < 14; i++) {
    const a = -Math.PI * 0.78 + (i / 13) * Math.PI * 1.56;
    const wx = Math.sin(a) * (r * 0.88);
    const wz = Math.cos(a) * (r * 0.88);
    // Leave harbor mouth open around a ~ 0
    if (Math.abs(a) < 0.42) continue;
    wallParts.push(prepareGeo(wallSegGeo, C_WALL, wx, 4.0, wz, 0, a, 0));
  }
  wallSegGeo.dispose();

  // Execution Scaffold in Oris Plaza (0, baseY, 0)
  const scafPlat = new BoxGeometry(9, 6.2, 7);
  woodParts.push(prepareGeo(scafPlat, C_WOOD, 0, baseY + 3.1, -1));
  scafPlat.dispose();

  const scafStep = new BoxGeometry(4.5, 0.9, 1.8);
  for (let s = 0; s < 5; s++) {
    woodParts.push(prepareGeo(scafStep, C_WOOD, 0, baseY + 0.5 + s * 1.1, 5.8 - s * 1.1));
  }
  scafStep.dispose();

  // Crossed halberd guard posts
  const poleGeo = new CylinderGeometry(0.18, 0.22, 6.5, 6);
  goldParts.push(prepareGeo(poleGeo, 0x94a3b8, -3.5, baseY + 7.5, -1, 0, 0, 0.2));
  goldParts.push(prepareGeo(poleGeo, 0x94a3b8, 3.5, baseY + 7.5, -1, 0, 0, -0.2));
  poleGeo.dispose();

  // 2 Docked Marine Battleships inside Crescent Bay
  const hullGeo = new BoxGeometry(4.8, 3.2, 15.5);
  const mastGeo = new CylinderGeometry(0.22, 0.28, 12, 7);
  const sailTex = makeSailTexture();
  const sailMat = sailTex
    ? new MeshStandardNodeMaterial({ map: sailTex, side: DoubleSide, roughness: 0.7 })
    : new MeshStandardNodeMaterial({ color: 0xf8fafc, side: DoubleSide });

  [[-16, 1.2, 22, 0.35], [16, 1.2, 22, -0.35]].forEach(([bx, by, bz, rot]) => {
    wallParts.push(prepareGeo(hullGeo, 0xe2e8f0, bx, by, bz, 0, rot, 0));
    woodParts.push(prepareGeo(mastGeo, C_WOOD, bx, by + 6.5, bz, 0, rot, 0));
    const sail = new Mesh(new PlaneGeometry(6.2, 6.5), sailMat);
    sail.position.set(bx, by + 7.5, bz);
    sail.rotation.y = rot;
    archRoot.add(sail);
  });
  hullGeo.dispose();
  mastGeo.dispose();

  archRoot.add(buildMergedMesh(wallParts, { roughness: 0.65 }));
  archRoot.add(buildMergedMesh(roofParts, { roughness: 0.5 }));
  archRoot.add(buildMergedMesh(woodParts, { roughness: 0.85 }));
  archRoot.add(buildMergedMesh(goldParts, { roughness: 0.25, metalness: 0.8 }));

  // --- InstancedMesh: Mounted Naval Cannons along the Sea Walls ---
  const cannonGeo = new CylinderGeometry(0.45, 0.62, 3.6, 8);
  cannonGeo.rotateX(Math.PI / 2);
  const cannonTransforms = [];
  for (let i = 0; i < 16; i++) {
    const a = -Math.PI * 0.78 + (i / 15) * Math.PI * 1.56;
    if (Math.abs(a) < 0.44) continue;
    cannonTransforms.push({
      x: Math.sin(a) * (r * 0.9),
      y: 8.2,
      z: Math.cos(a) * (r * 0.9),
      ry: a,
    });
  }
  archRoot.add(createInstanced(cannonGeo, new MeshStandardNodeMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 }), cannonTransforms));

  // --- Fluttering Marine Flags ---
  const flags = [];
  const flagGeo = new PlaneGeometry(3.2, 1.8);
  const flagMat = new MeshStandardNodeMaterial({ color: 0x2563eb, side: DoubleSide, roughness: 0.6 });
  [[-12, baseY + 26, -20], [12, baseY + 26, -20], [-24, 11, 14], [24, 11, 14]].forEach(([fx, fy, fz], idx) => {
    const f = new Mesh(flagGeo, flagMat);
    f.position.set(fx, fy, fz);
    archRoot.add(f);
    flags.push({ mesh: f, phase: idx * 1.7 });
  });
  animators.push((elapsed) => {
    for (const f of flags) {
      f.mesh.rotation.y = Math.sin(elapsed * 4.0 + f.phase) * 0.28;
    }
  });

  // --- Billowing Cannon Smoke Plumes ---
  const smokeParticles = makeParticleSystem({
    count: 45,
    geo: new IcosahedronGeometry(1.1, 1),
    mat: new MeshBasicNodeMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.32, depthWrite: false }),
    initFn: () => {
      const a = (rand() > 0.5 ? 1 : -1) * (0.65 + rand() * 0.9);
      return {
        x: Math.sin(a) * r * 0.92,
        y: 8.5 + rand() * 14,
        z: Math.cos(a) * r * 0.92,
        vy: 1.5 + rand() * 1.4,
        sx: 1.2,
        sy: 1.2,
        sz: 1.2,
      };
    },
    updateFn: (s, _elapsed, dt) => {
      s.y += s.vy * dt;
      s.sx += dt * 0.35;
      s.sy += dt * 0.35;
      s.sz += dt * 0.35;
      if (s.y > 26) {
        s.y = 8.5;
        s.sx = s.sy = s.sz = 1.1;
      }
    },
  });
  archRoot.add(smokeParticles.mesh);
  animators.push(smokeParticles.animator);

  // Harbor Pier extending from Oris Plaza (+Z)
  const pierStart = r * 0.68;
  const pierLen = 28;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex, 0x64748b));

  const dockDist = pierStart + pierLen + 15;
  const colliders = [
    { x: island.position.x, z: island.position.z, radius: r * 0.92 },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xc5d5e4,
      fogDensity: 0.00022,
      sunColor: 0xe6eff7,
      sunIntensity: 2.55,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. DRESSROSA (The Country of Love, Passion, and Toys)
// ---------------------------------------------------------------------------
export function createDressrosa(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~54
  const span = r * 2.9;
  const rand = seededRand(404);

  // Vibrant circular Mediterranean island with sheer limestone cliffs & flower hills
  const terrainGeo = new PlaneGeometry(span, span, 76, 76);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const cSand = new Color(0xebd09e);
  const cGrass = new Color(0x5c9c49);
  const cFlowerHill = new Color(0xe11d48);
  const cLimestone = new Color(0xe7dec8);
  const col = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const angle = Math.atan2(z, x);
    const coastNoise = fbm3(Math.cos(angle) * 1.6 + 4.1, 0.4, Math.sin(angle) * 1.6 + 4.1) * 0.14;
    const effR = r * (1.02 + coastNoise);
    const radial = Math.hypot(x, z) / effR;

    let y = -16;
    if (radial < 1.22) {
      const cliff = radial < 0.84 ? 1.0 : Math.max(0, 1 - (radial - 0.84) / 0.38);
      const hills = fbm3(x * 0.05 + 7.1, 0.5, z * 0.05 + 2.3) * 2.6;
      y = -15 + 22 * Math.pow(cliff, 0.65) + hills * cliff;
    }
    pos.setY(i, y);

    if (y < 0.5) col.copy(cSand);
    else if (y < 6.2) col.copy(cLimestone);
    else {
      const flowerBlend = Math.max(0, Math.sin(x * 0.14 + z * 0.11)) * 0.45;
      col.copy(cGrass).lerp(cFlowerHill, flowerBlend);
    }

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  terrainGeo.setAttribute('color', new BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.86 })
  );
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  archRoot.add(terrainMesh);

  // --- Merged Static Architecture: Royal Plateau & Palace, Corrida Colosseum, Green Bit Bridge ---
  const stoneParts = [];
  const terraParts = [];
  const pastelParts = [];
  const goldParts = [];

  const C_PLATEAU = 0xb8b2a6;
  const C_MARBLE = 0xf5ebd6;
  const C_TERRA = 0xc2593f;
  const C_PASTEL_PINK = 0xf9a8d4;
  const C_GOLD = 0xf5c451;

  // Central Royal Plateau (sheer-walled cylinder) & King's Palace
  const plateauH = 22;
  const plateauGeo = new CylinderGeometry(11.5, 13.0, plateauH, 16);
  stoneParts.push(prepareGeo(plateauGeo, C_PLATEAU, 2, plateauH * 0.5 + 4, -6));
  plateauGeo.dispose();

  const palaceBase = new CylinderGeometry(8.5, 9.2, 8.5, 12);
  pastelParts.push(prepareGeo(palaceBase, 0xfdf2f8, 2, plateauH + 8.0, -6));
  palaceBase.dispose();

  const palaceDome = new SphereGeometry(6.8, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55);
  pastelParts.push(prepareGeo(palaceDome, C_PASTEL_PINK, 2, plateauH + 12.2, -6));
  palaceDome.dispose();

  const spireGeo = new ConeGeometry(2.2, 7.5, 8);
  goldParts.push(prepareGeo(spireGeo, C_GOLD, 2, plateauH + 20.2, -6));
  spireGeo.dispose();

  // Corrida Colosseum near the coast (-X, +Z quadrant)
  const colX = -24;
  const colZ = 10;
  const colY = 8.5;
  const colFloor = new CylinderGeometry(14.5, 14.5, 1.2, 24);
  stoneParts.push(prepareGeo(colFloor, 0xe6c78e, colX, colY, colZ));
  colFloor.dispose();

  const colRim = new TorusGeometry(14.5, 1.4, 8, 28);
  terraParts.push(prepareGeo(colRim, C_TERRA, colX, colY + 9.2, colZ, Math.PI / 2, 0, 0));
  colRim.dispose();

  const colWall = new CylinderGeometry(15.2, 15.8, 9.0, 28, 1, true);
  const colWallMesh = new Mesh(
    colWall,
    new MeshStandardNodeMaterial({ color: C_MARBLE, roughness: 0.7, side: DoubleSide })
  );
  colWallMesh.position.set(colX, colY + 4.5, colZ);
  colWallMesh.castShadow = true;
  archRoot.add(colWallMesh);

  // Green Bit Iron-Truss Bridge stretching toward northern coast (-Z)
  const bridgeSpan = new BoxGeometry(3.8, 1.4, 34);
  stoneParts.push(prepareGeo(bridgeSpan, 0x475569, 0, 5.8, -r * 1.15));
  bridgeSpan.dispose();

  // Green Bit Jungle Islet at end of bridge
  const gbIslet = new CylinderGeometry(11, 13, 8, 14);
  stoneParts.push(prepareGeo(gbIslet, 0x3f6212, 0, 1.5, -r * 1.55));
  gbIslet.dispose();

  archRoot.add(buildMergedMesh(stoneParts, { roughness: 0.8 }));
  archRoot.add(buildMergedMesh(terraParts, { roughness: 0.72 }));
  archRoot.add(buildMergedMesh(pastelParts, { roughness: 0.6 }));
  archRoot.add(buildMergedMesh(goldParts, { roughness: 0.25, metalness: 0.8 }));

  // --- InstancedMesh: Acacia Tiered Houses (Stucco + Terracotta Roofs) ---
  const houseGeo = new BoxGeometry(3.6, 3.2, 3.4);
  const roofGeo = new ConeGeometry(2.9, 1.8, 4);
  const acaciaTransforms = [];
  for (let i = 0; i < 28; i++) {
    const a = -0.7 + rand() * 2.4;
    const rad = 22 + rand() * 19;
    acaciaTransforms.push({
      x: Math.sin(a) * rad,
      y: 7.8 + (1 - (rad - 22) / 22) * 3.5,
      z: Math.cos(a) * rad,
      ry: a + rand() * 0.4,
      sx: 0.85 + rand() * 0.35,
      sy: 0.8 + rand() * 0.5,
      sz: 0.85 + rand() * 0.35,
    });
  }
  archRoot.add(createInstanced(houseGeo, new MeshStandardNodeMaterial({ color: 0xfef3c7, roughness: 0.75 }), acaciaTransforms));
  const roofTransforms = acaciaTransforms.map((t) => ({
    ...t,
    y: t.y + 2.4 * t.sy,
    ry: t.ry + Math.PI / 4,
  }));
  archRoot.add(createInstanced(roofGeo, new MeshStandardNodeMaterial({ color: C_TERRA, roughness: 0.7 }), roofTransforms));

  // --- InstancedMesh: Sunflowers & Rose Patches + Green Bit Jungle Trees ---
  const flowerGeo = new SphereGeometry(1.15, 7, 6);
  const flowerTransforms = [];
  const flowerColors = [];
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2;
    const rad = 16 + rand() * 24;
    flowerTransforms.push({
      x: Math.sin(a) * rad,
      y: 8.0,
      z: Math.cos(a) * rad,
      sx: 0.9 + rand() * 0.6,
      sy: 0.45,
      sz: 0.9 + rand() * 0.6,
    });
    flowerColors.push(i % 2 === 0 ? 0xfacc15 : 0xf43f5e);
  }
  archRoot.add(createInstanced(flowerGeo, new MeshStandardNodeMaterial({ roughness: 0.65 }), flowerTransforms, flowerColors));

  // Giant Green Bit Jungle Trees
  const jungleCanopyGeo = new SphereGeometry(3.8, 9, 7);
  const jungleTransforms = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    jungleTransforms.push({
      x: Math.cos(a) * 5.5,
      y: 9.0 + rand() * 3.5,
      z: -r * 1.55 + Math.sin(a) * 5.5,
      sx: 1.0 + rand() * 0.4,
      sy: 0.85,
      sz: 1.0 + rand() * 0.4,
    });
  }
  archRoot.add(createInstanced(jungleCanopyGeo, new MeshStandardNodeMaterial({ color: 0x15803d, roughness: 0.75 }), jungleTransforms));

  // --- Floating Flower Petals ---
  const petalParticles = makeParticleSystem({
    count: 80,
    geo: new PlaneGeometry(0.45, 0.3),
    mat: new MeshBasicNodeMaterial({ color: 0xfb7185, side: DoubleSide, transparent: true, opacity: 0.85 }),
    initFn: () => ({
      x: (rand() - 0.5) * r * 1.6,
      y: 6 + rand() * 18,
      z: (rand() - 0.5) * r * 1.6,
      vx: 1.4 + rand() * 1.5,
      phase: rand() * Math.PI * 2,
      rx: rand() * 3,
      ry: rand() * 3,
    }),
    updateFn: (s, elapsed, dt) => {
      s.x += s.vx * dt;
      s.y += Math.sin(elapsed * 2 + s.phase) * 0.03;
      s.rx += dt * 1.8;
      s.ry += dt * 1.4;
      if (s.x > r) s.x = -r;
    },
  });
  archRoot.add(petalParticles.mesh);
  animators.push(petalParticles.animator);

  // Harbor Pier (+Z)
  const pierStart = r * 0.8;
  const pierLen = 24;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex));

  const dockDist = pierStart + pierLen + 15;
  const sinD = Math.sin(dockAngle);
  const cosD = Math.cos(dockAngle);
  const gbOffset = -r * 1.55;
  const colliders = [
    { x: island.position.x, z: island.position.z, radius: r * 0.94 },
    { x: island.position.x + sinD * gbOffset, z: island.position.z + cosD * gbOffset, radius: 15 },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xffd6b0,
      fogDensity: 0.00018,
      sunColor: 0xffcfa0,
      sunIntensity: 2.85,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. WANO COUNTRY (The Land of Wano / Flower Capital + Onigashima)
// ---------------------------------------------------------------------------
export function createWano(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~56
  const span = r * 2.9;
  const rand = seededRand(505);

  // Multi-tiered Wano Terrain with steep sea cliffs + Mt. Fuji peak
  const terrainGeo = new PlaneGeometry(span, span, 80, 80);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const cCliff = new Color(0x3f4347);
  const cGrass = new Color(0x2d543c);
  const cSakuraHill = new Color(0x9d4edd);
  const cVolcanic = new Color(0x1f2937);
  const cSnow = new Color(0xf8fafc);
  const col = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const angle = Math.atan2(z, x);
    const coastNoise = fbm3(Math.cos(angle) * 1.5 + 6.2, 0.5, Math.sin(angle) * 1.5 + 6.2) * 0.15;
    const effR = r * (1.0 + coastNoise);
    const radial = Math.hypot(x, z) / effR;

    let y = -16.5;
    if (radial < 1.18) {
      const cliff = radial < 0.82 ? 1.0 : Math.max(0, 1 - (radial - 0.82) / 0.36);
      const fujiR = Math.hypot(x, z + 18) / (r * 0.52);
      const fuji = fujiR < 1.0 ? Math.pow(1 - fujiR, 1.15) * 32 : 0;
      const hill = fbm3(x * 0.05 + 1.5, 0.8, z * 0.05 + 4.2) * 2.2;
      y = -15 + 21 * Math.pow(cliff, 0.55) + fuji + hill * cliff;
    }
    pos.setY(i, y);

    if (y < 4.5) col.copy(cCliff);
    else if (y > 24) col.copy(cVolcanic).lerp(cSnow, Math.min(1, (y - 24) / 7));
    else if (y > 16) col.copy(cGrass).lerp(cVolcanic, (y - 16) / 8);
    else {
      const sBlend = Math.max(0, Math.sin(x * 0.1 + z * 0.1)) * 0.25;
      col.copy(cGrass).lerp(cSakuraHill, sBlend);
    }

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  terrainGeo.setAttribute('color', new BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88 })
  );
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  archRoot.add(terrainMesh);

  // Stylized Clouds circling Mt. Fuji peak
  const cloudGeo = new TorusGeometry(11, 1.6, 8, 24);
  const cloudRing = new Mesh(
    cloudGeo,
    new MeshBasicNodeMaterial({ color: 0xf1f5f9, transparent: true, opacity: 0.55 })
  );
  cloudRing.rotation.x = Math.PI / 2;
  cloudRing.position.set(0, 30, -18);
  archRoot.add(cloudRing);
  animators.push((elapsed) => {
    cloudRing.rotation.z = elapsed * 0.08;
  });

  // Animated Waterfall Cliff Strips & Koi-Fish Waterfall Entrance Ramp
  const { mat: wanoFallMat, uTime: wanoFallTime } = makeScrollingWaterMaterial({
    baseHex: 0x38bdf8,
    foamHex: 0xe0f2fe,
    speedY: -0.95,
    opacity: 0.8,
    streaks: 8.0,
  });
  [
    [16, 4.5, r * 0.84, 0.25],
    [-22, 4.5, r * 0.78, -0.4],
    [r * 0.85, 4.5, 4, 1.3],
  ].forEach(([fx, fy, fz, rot]) => {
    const f = new Mesh(new PlaneGeometry(7.5, 11), wanoFallMat);
    f.position.set(fx, fy, fz);
    f.rotation.y = rot;
    archRoot.add(f);
  });
  animators.push((elapsed) => {
    wanoFallTime.value = elapsed;
  });

  // --- Merged Static Architecture: Shogun's Castle + Colossal Sakura, Torii Gates, Onigashima Skull Rock ---
  const darkRoofParts = [];
  const creamParts = [];
  const crimsonParts = [];
  const skullParts = [];

  const C_BLACK_ROOF = 0x18181b;
  const C_CREAM = 0xfaf5eb;
  const C_CRIMSON = 0xdc2626;
  const C_SKULL = 0x4b5563;

  // Flower Capital Shogun's Castle on front-right ridge (16, 7.5, 10)
  const cx = 16, cy = 7.5, cz = 10;
  [
    [14, 5.5, 14, 0],
    [10.5, 4.5, 10.5, 5.8],
    [7.5, 4.0, 7.5, 10.5],
  ].forEach(([w, h, d, oy]) => {
    const bGeo = new BoxGeometry(w, h, d);
    creamParts.push(prepareGeo(bGeo, C_CREAM, cx, cy + oy + h * 0.5, cz));
    bGeo.dispose();

    const rGeo = new ConeGeometry(w * 0.88, 2.6, 4);
    darkRoofParts.push(prepareGeo(rGeo, C_BLACK_ROOF, cx, cy + oy + h + 1.1, cz, 0, Math.PI / 4, 0));
    rGeo.dispose();
  });

  // Colossal Sakura Trunk & Canopy cradling the Shogun's Castle
  const giantTrunk = new CylinderGeometry(2.2, 3.6, 20, 10);
  skullParts.push(prepareGeo(giantTrunk, 0x3e2723, cx - 2, cy + 9, cz - 2));
  giantTrunk.dispose();

  const giantBlossom = new SphereGeometry(9.5, 12, 10);
  const giantBlossomMesh = new Mesh(
    giantBlossom,
    new MeshStandardNodeMaterial({ color: 0xff8fab, emissive: 0x4d1024, emissiveIntensity: 0.35, roughness: 0.7 })
  );
  giantBlossomMesh.position.set(cx - 2, cy + 19, cz - 2);
  giantBlossomMesh.scale.y = 0.6;
  archRoot.add(giantBlossomMesh);

  // Iconic Vermilion Torii Gate at Harbor Entrance (+Z)
  const toriiZ = r * 0.72;
  const toriiPillar = new CylinderGeometry(0.65, 0.8, 13, 10);
  crimsonParts.push(prepareGeo(toriiPillar, C_CRIMSON, -4.8, 7.5, toriiZ));
  crimsonParts.push(prepareGeo(toriiPillar, C_CRIMSON, 4.8, 7.5, toriiZ));
  toriiPillar.dispose();

  const kasagi = new BoxGeometry(14.5, 1.3, 1.6);
  crimsonParts.push(prepareGeo(kasagi, C_CRIMSON, 0, 14.2, toriiZ));
  kasagi.dispose();

  const nuki = new BoxGeometry(11.8, 0.85, 1.0);
  crimsonParts.push(prepareGeo(nuki, C_CRIMSON, 0, 11.6, toriiZ));
  nuki.dispose();

  // --- Onigashima (Offshore Skull Rock across a misty sea strait on -X/+Z flank) ---
  const oniX = -r * 1.48;
  const oniZ = 18;
  const cranium = new SphereGeometry(18, 14, 12);
  skullParts.push(prepareGeo(cranium, C_SKULL, oniX, 8, oniZ));
  cranium.dispose();

  // Giant Curved Horns
  const hornGeo = new ConeGeometry(3.2, 22, 8);
  skullParts.push(prepareGeo(hornGeo, 0xe2e8f0, oniX - 15, 22, oniZ, 0, 0, 0.55));
  skullParts.push(prepareGeo(hornGeo, 0xe2e8f0, oniX + 15, 22, oniZ, 0, 0, -0.55));
  hornGeo.dispose();

  // Onigashima Red Torii Gate at its harbor
  const oniPillar = new CylinderGeometry(0.55, 0.7, 10, 8);
  crimsonParts.push(prepareGeo(oniPillar, C_CRIMSON, oniX - 3.8, 5, oniZ + 17));
  crimsonParts.push(prepareGeo(oniPillar, C_CRIMSON, oniX + 3.8, 5, oniZ + 17));
  oniPillar.dispose();

  const oniKasagi = new BoxGeometry(11.5, 1.1, 1.4);
  crimsonParts.push(prepareGeo(oniKasagi, C_CRIMSON, oniX, 10.2, oniZ + 17));
  oniKasagi.dispose();

  // Japanese Fortress inside Onigashima's cranium
  const oniFort = new BoxGeometry(11, 7, 10);
  creamParts.push(prepareGeo(oniFort, 0x334155, oniX, 24, oniZ));
  oniFort.dispose();
  const oniRoof = new ConeGeometry(9.5, 4, 4);
  darkRoofParts.push(prepareGeo(oniRoof, C_BLACK_ROOF, oniX, 29.5, oniZ, 0, Math.PI / 4, 0));
  oniRoof.dispose();

  archRoot.add(buildMergedMesh(darkRoofParts, { roughness: 0.55 }));
  archRoot.add(buildMergedMesh(creamParts, { roughness: 0.7 }));
  archRoot.add(buildMergedMesh(crimsonParts, { roughness: 0.5 }));
  archRoot.add(buildMergedMesh(skullParts, { roughness: 0.88 }));

  // --- InstancedMesh: Sakura Trees, Bamboo Forest, Glowing Paper Lanterns ---
  const sakuraTrunkGeo = new CylinderGeometry(0.38, 0.65, 5.5, 7);
  const sakuraCrownGeo = new SphereGeometry(3.1, 9, 7);
  const sakuraSpots = [
    [-18, 6.5, 12], [-22, 7.0, -4], [4, 7.0, 20], [26, 7.0, -4], [-10, 6.5, 22],
    [24, 7.5, 20], [-28, 7.0, -18], [6, 7.5, -2], [-14, 7.5, -14],
  ];
  const sTrunks = sakuraSpots.map(([x, y, z], i) => ({ x, y: y + 2.5, z, ry: i * 1.1 }));
  const sCrowns = sakuraSpots.map(([x, y, z]) => ({ x, y: y + 5.8, z, sx: 1.15, sy: 0.68, sz: 1.15 }));
  archRoot.add(createInstanced(sakuraTrunkGeo, new MeshStandardNodeMaterial({ color: 0x3e2723, roughness: 0.9 }), sTrunks));
  archRoot.add(
    createInstanced(
      sakuraCrownGeo,
      new MeshStandardNodeMaterial({ color: 0xff8fab, emissive: 0x4d1024, emissiveIntensity: 0.35, roughness: 0.7 }),
      sCrowns
    )
  );

  // Bamboo forest stalks on -X ridge
  const bambooGeo = new CylinderGeometry(0.2, 0.25, 9.5, 6);
  const bambooTransforms = [];
  for (let i = 0; i < 24; i++) {
    bambooTransforms.push({
      x: -26 + (rand() - 0.5) * 14,
      y: 10.5,
      z: -16 + (rand() - 0.5) * 14,
      rx: (rand() - 0.5) * 0.12,
      rz: (rand() - 0.5) * 0.12,
    });
  }
  archRoot.add(createInstanced(bambooGeo, new MeshStandardNodeMaterial({ color: 0x4d7c0f, roughness: 0.6 }), bambooTransforms));

  // Glowing Paper Lanterns along Flower Capital streets
  const lanternGeo = new SphereGeometry(0.55, 8, 6);
  const lanternTransforms = [];
  for (let i = 0; i < 16; i++) {
    lanternTransforms.push({
      x: -10 + (i % 4) * 7,
      y: 8.5 + (i % 2) * 1.5,
      z: 18 + Math.floor(i / 4) * 5.5,
    });
  }
  archRoot.add(createInstanced(lanternGeo, new MeshBasicNodeMaterial({ color: 0xfde047 }), lanternTransforms));

  // --- Falling Cherry Blossom Petals ---
  const sakuraPetals = makeParticleSystem({
    count: 110,
    geo: new PlaneGeometry(0.42, 0.28),
    mat: new MeshBasicNodeMaterial({ color: 0xffb3c6, side: DoubleSide, transparent: true, opacity: 0.9 }),
    initFn: () => ({
      x: (rand() - 0.5) * r * 1.7,
      y: 5 + rand() * 24,
      z: (rand() - 0.5) * r * 1.7,
      vy: -(1.4 + rand() * 1.6),
      vx: 0.8 + rand() * 1.0,
      rx: rand() * 3,
      ry: rand() * 3,
    }),
    updateFn: (s, _elapsed, dt) => {
      s.y += s.vy * dt;
      s.x += s.vx * dt;
      s.rx += dt * 1.6;
      s.ry += dt * 1.2;
      if (s.y < 1.5) {
        s.y = 26;
        s.x = (rand() - 0.5) * r * 1.6;
      }
    },
  });
  archRoot.add(sakuraPetals.mesh);
  animators.push(sakuraPetals.animator);

  // Harbor Pier (+Z)
  const pierStart = r * 0.72;
  const pierLen = 28;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex));

  const dockDist = pierStart + pierLen + 15;
  const sinD = Math.sin(dockAngle);
  const cosD = Math.cos(dockAngle);
  // Transform Onigashima local (-r*1.48, 18) into world space for accurate collider
  const oniWorldX = island.position.x + oniX * cosD + oniZ * sinD;
  const oniWorldZ = island.position.z - oniX * sinD + oniZ * cosD;

  const colliders = [
    { x: island.position.x, z: island.position.z, radius: r * 0.92 },
    { x: oniWorldX, z: oniWorldZ, radius: 22 },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xc495b5,
      fogDensity: 0.00024,
      sunColor: 0xffb8d1,
      sunIntensity: 2.35,
    },
  };
}

// ---------------------------------------------------------------------------
// 6. ARLONG PARK (Conomi Islands · Sawfish Pagoda & Shark-Tooth Courtyard)
// ---------------------------------------------------------------------------
export function createArlongPark(island, dockAngle) {
  const root = new Group();
  const archRoot = new Group();
  archRoot.rotation.y = dockAngle;
  root.add(archRoot);

  const animators = [];
  const r = island.radius; // ~62
  const span = r * 2.9;
  const rand = seededRand(606);

  // Tropical Conomi Island terrain with turquoise pool basin and rear cliffs
  const terrainGeo = new PlaneGeometry(span, span, 72, 72);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const cSand = new Color(0xf3d999);
  const cGrass = new Color(0x4d9e45);
  const cCliff = new Color(0x6b7280);
  const cCourtyard = new Color(0xe5dfd0);
  const col = new Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const angle = Math.atan2(z, x);
    const coastNoise = fbm3(Math.cos(angle) * 1.5 + 1.9, 0.3, Math.sin(angle) * 1.5 + 1.9) * 0.14;
    const effR = r * (1.02 + coastNoise);
    const radial = Math.hypot(x, z) / effR;

    let y = -16;
    let isPlaza = false;
    if (radial < 1.24) {
      const falloff = Math.max(0, 1 - radial / 1.24);
      const ridge = z < -10 ? Math.max(0, (-z - 10) / r) * 12.0 : 0;
      const hill = fbm3(x * 0.05 + 2.4, 0.6, z * 0.05 + 5.1) * 2.4;
      y = -14 + 19.5 * Math.pow(falloff, 0.8) + hill * falloff + ridge * falloff;

      // Flatten main Arlong Park plaza & carve central swimming pool
      if (Math.abs(x) < 24 && z > -24 && z < 28 && y > 3.0) {
        y = 4.6;
        isPlaza = true;
      }
      if (Math.abs(x) < 13 && z > 2 && z < 22) {
        y = 1.1;
      }
    }
    pos.setY(i, y);

    if (y < 0.8) col.copy(cSand);
    else if (isPlaza) col.copy(cCourtyard);
    else if (y > 9.5) col.copy(cCliff).lerp(cGrass, 0.35);
    else col.copy(cSand).lerp(cGrass, Math.min(1, Math.max(0, (y - 0.8) / 3.5)));

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;
  }

  terrainGeo.setAttribute('color', new BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  const terrainMesh = new Mesh(
    terrainGeo,
    new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.02 })
  );
  archRoot.add(terrainMesh);

  // Shimmering Turquoise Arlong Pool
  const { mat: poolMat, uTime: poolTime } = makeScrollingWaterMaterial({
    baseHex: 0x06b6d4,
    foamHex: 0xcffafe,
    speedY: 0.25,
    speedX: 0.18,
    opacity: 0.86,
    streaks: 7.0,
  });
  const poolMesh = new Mesh(new PlaneGeometry(25, 19, 4, 4), poolMat);
  poolMesh.rotation.x = -Math.PI / 2;
  poolMesh.position.set(0, 2.35, 12);
  archRoot.add(poolMesh);
  animators.push((elapsed) => {
    poolTime.value = elapsed;
  });

  // --- Merged Static Architecture: Sawfish Pagoda, Shark-Tooth Walls & Gate, Pool Deck ---
  const stoneParts = [];
  const roofParts = [];
  const crimsonParts = [];
  const toothParts = [];

  const C_PLASTER = 0xfef3c7;
  const C_ROOF_SLATE = 0x1e3a5f;
  const C_CRIMSON = 0xdc2626;
  const C_STONE = 0xd6d3d1;
  const C_TOOTH = 0xf8fafc;

  // Multi-tiered Arlong Park Pagoda Tower at rear of pool (z = -12)
  const baseY = 4.6;
  const tiers = [
    [22, 7.5, 16, 0],
    [16.5, 6.5, 12.5, 7.5],
    [11.5, 5.5, 9.5, 14.0],
    [7.2, 4.8, 6.8, 19.5],
  ];
  tiers.forEach(([w, h, d, oy]) => {
    const bodyGeo = new BoxGeometry(w, h, d);
    stoneParts.push(prepareGeo(bodyGeo, C_PLASTER, 0, baseY + oy + h * 0.5, -12));
    bodyGeo.dispose();

    const roofGeo = new ConeGeometry(Math.max(w, d) * 0.78, 3.0, 4);
    roofParts.push(prepareGeo(roofGeo, C_ROOF_SLATE, 0, baseY + oy + h + 1.2, -12, 0, Math.PI / 4, 0));
    roofGeo.dispose();
  });

  // Iconic Jagged Sawfish Fin Spire atop the Pagoda
  const finGeo = new BoxGeometry(1.4, 8.5, 3.2);
  crimsonParts.push(prepareGeo(finGeo, C_CRIMSON, 0, baseY + 30.2, -12));
  finGeo.dispose();

  const finNotchGeo = new ConeGeometry(1.4, 2.8, 4);
  for (let i = 0; i < 4; i++) {
    crimsonParts.push(prepareGeo(finNotchGeo, C_CRIMSON, 0, baseY + 27.5 + i * 1.9, -14.2, -Math.PI / 2, 0, 0));
    crimsonParts.push(prepareGeo(finNotchGeo, C_CRIMSON, 0, baseY + 27.5 + i * 1.9, -9.8, Math.PI / 2, 0, 0));
  }
  finNotchGeo.dispose();

  // "ARLONG" Signboard on Pagoda Facade
  const signTex = makeBannerTexture('ARLONG', '#7f1d1d', '#fef3c7', '#38bdf8');
  if (signTex) {
    const signMesh = new Mesh(new PlaneGeometry(12, 3.6), new MeshBasicNodeMaterial({ map: signTex }));
    signMesh.position.set(0, baseY + 15.8, -5.6);
    archRoot.add(signMesh);
  }

  // Courtyard Perimeter Walls & Shark-Tooth Arch Gate (+Z)
  const wallGeo = new BoxGeometry(12, 5.2, 2.2);
  stoneParts.push(prepareGeo(wallGeo, C_STONE, -14, baseY + 2.4, 30));
  stoneParts.push(prepareGeo(wallGeo, C_STONE, 14, baseY + 2.4, 30));
  wallGeo.dispose();

  const pillarGeo = new BoxGeometry(3.2, 11.5, 3.4);
  stoneParts.push(prepareGeo(pillarGeo, C_STONE, -7.2, baseY + 5.5, 30));
  stoneParts.push(prepareGeo(pillarGeo, C_STONE, 7.2, baseY + 5.5, 30));
  pillarGeo.dispose();

  const gateTopGeo = new BoxGeometry(18.5, 2.6, 3.6);
  crimsonParts.push(prepareGeo(gateTopGeo, C_CRIMSON, 0, baseY + 12.2, 30));
  gateTopGeo.dispose();

  // Jagged Shark Teeth lining the gate lintel & wall crest
  const toothGeo = new ConeGeometry(0.95, 2.6, 4);
  for (let i = -4; i <= 4; i++) {
    toothParts.push(prepareGeo(toothGeo, C_TOOTH, i * 1.85, baseY + 14.5, 30));
  }
  for (let i = -1; i <= 1; i++) {
    toothParts.push(prepareGeo(toothGeo, C_TOOTH, -14 + i * 2.6, baseY + 6.0, 30));
    toothParts.push(prepareGeo(toothGeo, C_TOOTH, 14 + i * 2.6, baseY + 6.0, 30));
  }
  toothGeo.dispose();

  // Poolside Diving Platform & Stone Walkways
  const deckGeo = new BoxGeometry(28, 1.4, 2.8);
  stoneParts.push(prepareGeo(deckGeo, C_STONE, 0, baseY - 0.5, 1.5));
  stoneParts.push(prepareGeo(deckGeo, C_STONE, 0, baseY - 0.5, 22.5));
  deckGeo.dispose();

  archRoot.add(buildMergedMesh(stoneParts, { roughness: 0.78 }));
  archRoot.add(buildMergedMesh(roofParts, { roughness: 0.55 }));
  archRoot.add(buildMergedMesh(crimsonParts, { roughness: 0.48 }));
  archRoot.add(buildMergedMesh(toothParts, { roughness: 0.4 }));

  // --- InstancedMesh: Tropical Conomi Palm Trees ---
  const palmSpots = [
    [-26, 4.2, 22], [26, 4.2, 22], [-30, 4.4, 4], [30, 4.4, 4],
    [-24, 5.2, -16], [24, 5.2, -16], [-18, 3.8, 34], [18, 3.8, 34],
    [-34, 4.6, -6], [34, 4.6, -6], [0, 7.5, -34], [-14, 7.2, -32], [14, 7.2, -32],
  ];
  const palmTrunkGeo = new CylinderGeometry(0.28, 0.48, 6.6, 7);
  const palmCrownGeo = new ConeGeometry(2.4, 2.2, 5);
  const pTrunks = palmSpots.map(([x, y, z], i) => ({
    x,
    y: y + 2.8,
    z,
    rz: 0.09 * Math.sin(i * 1.4),
    ry: i * 1.2,
    sy: 0.9 + (i % 3) * 0.15,
  }));
  const pCrowns = palmSpots.map(([x, y, z], i) => ({
    x,
    y: y + 6.0 + (i % 3) * 0.45,
    z,
    ry: i * 1.2,
    sx: 1.25,
    sy: 0.45,
    sz: 1.25,
  }));
  archRoot.add(createInstanced(palmTrunkGeo, new MeshStandardNodeMaterial({ color: 0x785032, roughness: 0.9 }), pTrunks));
  archRoot.add(createInstanced(palmCrownGeo, new MeshStandardNodeMaterial({ color: 0x22c55e, roughness: 0.65 }), pCrowns));

  // --- Drifting Sea-Spray & Sunlit Mist Particles ---
  const sprayParticles = makeParticleSystem({
    count: 60,
    geo: new IcosahedronGeometry(0.35, 0),
    mat: new MeshBasicNodeMaterial({ color: 0xe0f7ff, transparent: true, opacity: 0.55, depthWrite: false }),
    initFn: () => ({
      x: (rand() - 0.5) * r * 1.6,
      y: 2 + rand() * 14,
      z: (rand() - 0.5) * r * 1.6,
      vx: 1.5 + rand() * 1.8,
      phase: rand() * Math.PI * 2,
      sx: 0.8 + rand() * 0.7,
      sy: 0.6,
      sz: 0.8 + rand() * 0.7,
    }),
    updateFn: (s, elapsed, dt) => {
      s.x += s.vx * dt;
      s.y += Math.sin(elapsed * 2.0 + s.phase) * 0.025;
      if (s.x > r) s.x = -r;
    },
  });
  archRoot.add(sprayParticles.mesh);
  animators.push(sprayParticles.animator);

  // Harbor Pier extending along +Z
  const pierStart = r * 0.78;
  const pierLen = 22;
  archRoot.add(buildHarborPier(pierStart, pierLen, island.accentHex));

  const dockDist = pierStart + pierLen + 14;
  const colliders = [
    { x: island.position.x, z: island.position.z, radius: r * 0.92 },
  ];

  return {
    group: root,
    animators,
    dockDist,
    colliders,
    atmosphere: {
      fogColor: 0xbfe9f9,
      fogDensity: 0.00018,
      sunColor: 0xfff5db,
      sunIntensity: 2.85,
    },
  };
}

export const PROCEDURAL_ISLAND_BUILDERS = {
  arlong_park: createArlongPark,
  alabasta: createAlabasta,
  enies_lobby: createEniesLobby,
  marineford: createMarineford,
  dressrosa: createDressrosa,
  wano: createWano,
};
