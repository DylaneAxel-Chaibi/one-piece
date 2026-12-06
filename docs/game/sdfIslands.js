import {
  BufferGeometry,
  BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  BackSide,
  Vector3,
} from 'three/webgpu';
import {
  Fn,
  Loop,
  If,
  Break,
  Discard,
  vec2,
  vec3,
  vec4,
  float,
  uniform,
  positionWorld,
  cameraPosition,
  cameraViewMatrix,
  cameraNear,
  cameraFar,
  viewZToPerspectiveDepth,
  depth,
  dot,
  length,
  normalize,
  max,
  min,
  abs,
  sin,
  cos,
  atan,
  fract,
  floor,
  mod,
  smoothstep,
  mix,
  pow,
  exp,
  clamp,
  sqrt,
} from 'three/tsl';

// ---------------------------------------------------------------------------
// Custom Bounding Proxy Geometry (Zero Polygon Primitives)
// ---------------------------------------------------------------------------
export function createProxyVolumeGeometry(halfX, maxY, minY, halfZ) {
  const vertices = new Float32Array([
    -halfX, minY, -halfZ,
     halfX, minY, -halfZ,
     halfX, maxY, -halfZ,
    -halfX, maxY, -halfZ,
    -halfX, minY,  halfZ,
     halfX, minY,  halfZ,
     halfX, maxY,  halfZ,
    -halfX, maxY,  halfZ,
  ]);
  const indices = new Uint16Array([
    0, 1, 2, 0, 2, 3,
    4, 6, 5, 4, 7, 6,
    0, 3, 7, 0, 7, 4,
    1, 5, 6, 1, 6, 2,
    3, 2, 6, 3, 6, 7,
    0, 4, 5, 0, 5, 1,
  ]);
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(vertices, 3));
  geo.setIndex(new BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

// ---------------------------------------------------------------------------
// TSL Mathematical SDF Primitives & Operators
// ---------------------------------------------------------------------------
const smin = /*#__PURE__*/ Fn(([a, b, k]) => {
  const h = clamp(float(0.5).add(float(0.5).mul(b.sub(a)).div(k)), 0.0, 1.0);
  return mix(b, a, h).sub(k.mul(h).mul(float(1.0).sub(h)));
});

const smax = /*#__PURE__*/ Fn(([a, b, k]) => {
  return smin(a.negate(), b.negate(), k).negate();
});

const sdSphere = /*#__PURE__*/ Fn(([p, r]) => length(p).sub(r));

const sdBox = /*#__PURE__*/ Fn(([p, b]) => {
  const q = abs(p).sub(b);
  return length(max(q, 0.0)).add(min(max(q.x, max(q.y, q.z)), 0.0));
});

const sdRoundBox = /*#__PURE__*/ Fn(([p, b, r]) => {
  const q = abs(p).sub(b).add(r);
  return length(max(q, 0.0)).add(min(max(q.x, max(q.y, q.z)), 0.0)).sub(r);
});

const sdCappedCylinder = /*#__PURE__*/ Fn(([p, h, r]) => {
  const d = abs(vec2(length(p.xz), p.y)).sub(vec2(r, h));
  return min(max(d.x, d.y), 0.0).add(length(max(d, 0.0)));
});

const sdCappedCone = /*#__PURE__*/ Fn(([p, h, r1, r2]) => {
  const q = vec2(length(p.xz), p.y);
  const k1 = vec2(r2, h);
  const k2 = vec2(r2.sub(r1), float(2.0).mul(h));
  const ca = vec2(q.x.sub(min(q.x, q.y.lessThan(0.0).select(r1, r2))), abs(q.y).sub(h));
  const cb = q.sub(k1).add(k2.mul(clamp(dot(k1.sub(q), k2).div(dot(k2, k2)), 0.0, 1.0)));
  const s = cb.x.lessThan(0.0).and(ca.y.lessThan(0.0)).select(float(-1.0), float(1.0));
  return s.mul(sqrt(min(dot(ca, ca), dot(cb, cb))));
});

const sdTorus = /*#__PURE__*/ Fn(([p, t]) => {
  const q = vec2(length(p.xz).sub(t.x), p.y);
  return length(q).sub(t.y);
});

const hash21 = /*#__PURE__*/ Fn(([p]) => {
  const q = fract(p.mul(vec2(123.34, 456.21)));
  const r = q.add(dot(q, q.add(45.32)));
  return fract(r.x.mul(r.y));
});

const noise2 = /*#__PURE__*/ Fn(([p]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = hash21(i);
  const b = hash21(i.add(vec2(1.0, 0.0)));
  const c = hash21(i.add(vec2(0.0, 1.0)));
  const d = hash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

// Lightweight 2-octave FBM for fast 60 FPS raymarching
const fbm2 = /*#__PURE__*/ Fn(([p]) => {
  return noise2(p).mul(0.65).add(noise2(p.mul(2.07).add(vec2(13.1, 7.7))).mul(0.35));
});

const opUnion = /*#__PURE__*/ Fn(([a, b]) => {
  return a.x.lessThan(b.x).select(a, b);
});

// ---------------------------------------------------------------------------
// 1. ALABASTA SDF (1:1 World-Space Pure Vectors, Radius ~70, Height ~40)
// ---------------------------------------------------------------------------
const mapAlabastaTSL = /*#__PURE__*/ Fn(([p]) => {
  const r = length(p.xz);

  // Full circular desert continent with wind-rippled golden dunes on BOTH sides
  const coastNoise = fbm2(p.xz.mul(0.025)).mul(7.5).sub(3.5);
  const islandMask = smoothstep(70.0, 52.0, r.add(coastNoise));
  const duneWave = sin(p.x.mul(0.16).add(p.z.mul(0.11))).mul(1.1)
    .add(cos(p.z.mul(0.21).sub(p.x.mul(0.09))).mul(0.7));

  // Solid base height (+7m to +11m inside island) so water never pokes through left side
  const desertH = float(-6.5).add(islandMask.mul(14.5)).add(duneWave.mul(islandMask));

  // Distant jagged terracotta mountain ridges at rear (-Z)
  const ridgeMask = smoothstep(32.0, 56.0, r).mul(smoothstep(-4.0, -34.0, p.z)).mul(islandMask);
  const ridgeH = abs(noise2(p.xz.mul(0.075)).sub(0.5)).mul(2.0).oneMinus().mul(16.0).mul(ridgeMask);

  // Winding Sandora River carved cleanly down the center
  const riverX = sin(p.z.mul(0.055)).mul(5.5);
  const riverDist = abs(p.x.sub(riverX));
  const riverCarve = smoothstep(5.5, 2.2, riverDist).mul(smoothstep(-42.0, -18.0, p.z)).mul(islandMask).mul(7.4);

  const terrainH = desertH.add(ridgeH).sub(riverCarve);
  const dTerrain = p.y.sub(terrainH).mul(0.72);

  const matTerrain = riverCarve.greaterThan(4.2).and(p.y.lessThan(2.5)).select(
    float(2.0), // turquoise Sandora River
    ridgeH.greaterThan(4.0).select(float(3.0), float(1.0))
  );
  let res = vec2(dTerrain, matTerrain);

  // Alubarna Towering Flat-Topped Sandstone Plateau (center-rear: z = -14, top y = 18)
  const pPlat = p.sub(vec3(0.0, 9.0, -14.0));
  let dPlateau = sdCappedCylinder(pPlat, 9.0, 22.0);
  // Carve grand central staircase up front cliff face (+Z)
  const pStairBox = p.sub(vec3(0.0, 9.5, 7.5));
  const stairTrench = sdBox(pStairBox, vec3(3.2, 10.0, 5.5));
  dPlateau = smax(dPlateau, stairTrench.negate(), 0.5);
  const slopeY = p.y.sub(float(1.45).mul(float(13.0).sub(p.z)));
  const dStairs = max(sdBox(pStairBox, vec3(3.0, 9.5, 5.2)), slopeY);
  const dBalL = sdBox(p.sub(vec3(-3.3, 9.5, 7.5)), vec3(0.45, 9.8, 5.4));
  const dBalR = sdBox(p.sub(vec3(3.3, 9.5, 7.5)), vec3(0.45, 9.8, 5.4));
  dPlateau = min(dPlateau, min(dStairs, min(dBalL, dBalR)));
  res = opUnion(res, vec2(dPlateau, float(4.0)));

  // Domain-repeated Alubarna sandstone houses & onion domes on plateau (y = 18)
  const inCity = sdCappedCylinder(p.sub(vec3(0.0, 19.5, -13.0)), 3.2, 19.5);
  If(inCity.lessThan(5.0), () => {
    const q = p.sub(vec3(0.0, 18.0, -13.0));
    const cell = float(3.8);
    const id = floor(q.xz.div(cell).add(0.5));
    const repXZ = mod(q.xz.add(cell.mul(0.5)), cell).sub(cell.mul(0.5));
    const qRep = vec3(repXZ.x, q.y, repXZ.y);
    const aveClear = smoothstep(3.0, 4.8, abs(p.x)).mul(smoothstep(8.5, 11.5, length(p.sub(vec3(0.0, 18.0, -25.0)).xz)));
    const hVar = hash21(id).mul(1.2).add(1.1);
    const dHouse = sdBox(qRep.sub(vec3(0.0, hVar.mul(0.5), 0.0)), vec3(1.05, hVar.mul(0.5), 1.05));
    const pDome = qRep.sub(vec3(0.0, hVar.add(0.45), 0.0));
    const dDome = sdSphere(vec3(pDome.x, pDome.y.mul(0.78), pDome.z), 0.68);
    const dCityBlock = max(min(dHouse, dDome), inCity);
    const maskedCity = mix(float(25.0), dCityBlock, smoothstep(0.49, 0.51, aveClear));
    const matHouse = dDome.lessThan(dHouse).select(float(6.0), float(5.0));
    res = opUnion(res, vec2(maskedCity, matHouse));
  });

  // Royal Palace at rear center of Alubarna (0, 18, -25)
  const pPal = p.sub(vec3(0.0, 18.0, -25.0));
  const dPalWall = sdRoundBox(pPal.sub(vec3(0.0, 3.8, 0.0)), vec3(6.8, 3.8, 5.2), 0.4);
  const dArchCut = sdCappedCylinder(pPal.sub(vec3(0.0, 2.6, 5.0)).xzy, 1.5, 2.1);
  const dPalBody = smax(dPalWall, dArchCut.negate(), 0.25);
  res = opUnion(res, vec2(dPalBody, float(7.0)));

  // Three gleaming golden onion domes + central spire + minarets
  const dMainDome = sdSphere(vec3(pPal.x, pPal.y.sub(9.6).mul(0.72), pPal.z), 3.1);
  const dSideL = sdSphere(vec3(pPal.x.add(4.6), pPal.y.sub(8.4).mul(0.75), pPal.z), 1.9);
  const dSideR = sdSphere(vec3(pPal.x.sub(4.6), pPal.y.sub(8.4).mul(0.75), pPal.z), 1.9);
  const dSpire = sdCappedCone(pPal.sub(vec3(0.0, 15.2, 0.0)), 2.8, 0.55, 0.08);
  const dGold = min(min(dMainDome, min(dSideL, dSideR)), dSpire);
  res = opUnion(res, vec2(dGold, float(8.0)));

  return res;
});

// ---------------------------------------------------------------------------
// 2. EGG HEAD SDF (1:1 World-Space Pure Vectors, Radius ~54, Height ~92)
// ---------------------------------------------------------------------------
const mapEggheadTSL = /*#__PURE__*/ Fn(([p]) => {
  const r = length(p.xz);
  const ang = atan(p.z, p.x);

  // Fluted tropical sea cliffs (radius ~52, height 14m)
  const fluted = sin(ang.mul(22.0)).mul(1.6);
  const cliffMask = smoothstep(54.0, 44.0, r.add(fluted));
  const baseH = cliffMask.mul(20.0).sub(6.0);
  let res = vec2(p.y.sub(baseH).mul(0.72), float(15.0));

  // Giant Lower Broken Eggshell Cup (center y = 24, radius 21, zigzag rim)
  const zigzag = abs(fract(ang.mul(2.5)).sub(0.5)).mul(7.5);
  const pCup = p.sub(vec3(0.0, 24.0, 0.0));
  const dEggSphere = abs(sdSphere(vec3(pCup.x, pCup.y.mul(0.85), pCup.z), 21.0)).sub(1.8);
  const dCup = max(dEggSphere, pCup.y.sub(float(3.5).add(zigzag)));
  res = opUnion(res, vec2(dCup, float(7.0)));

  // Central Vapor / Cloud Column rising to Labophase
  const dCol = sdCappedCylinder(p.sub(vec3(0.0, 38.0, 0.0)), 20.0, 8.0)
    .add(sin(p.y.mul(0.45)).mul(1.1));
  res = opUnion(res, vec2(dCol, float(7.0)));

  // Floating Island Cloud Platform (y = 54) encircled by glowing cyan holographic torus
  const pCloud = p.sub(vec3(0.0, 54.0, 0.0));
  const dCloud = sdCappedCylinder(pCloud, 4.2, 31.0)
    .add(sin(ang.mul(10.0)).mul(2.2));
  const dHoloRing = sdTorus(pCloud.sub(vec3(0.0, 2.0, 0.0)), vec2(34.5, 1.35));
  res = opUnion(res, vec2(dCloud, float(7.0)));
  res = opUnion(res, vec2(dHoloRing, float(18.0)));

  // Upper Punk Records Purple-and-White Dome (y = 72)
  const pDome = p.sub(vec3(0.0, 72.0, 0.0));
  const dPunkDome = sdSphere(vec3(pDome.x, pDome.y.mul(0.78), pDome.z), 17.5);
  const matDome = pDome.y.greaterThan(3.0).select(float(14.0), float(7.0));
  res = opUnion(res, vec2(dPunkDome, matDome));

  // Tilted orbiting futuristic laboratory ring
  const pRing = vec3(pDome.x, pDome.y.mul(0.92).add(pDome.z.mul(0.38)), pDome.z.mul(0.92).sub(pDome.y.mul(0.38)));
  const dLabRing = sdTorus(pRing, vec2(26.5, 2.2));
  res = opUnion(res, vec2(dLabRing, float(18.0)));

  return res;
});

// ---------------------------------------------------------------------------
// Pirate-Adventure Cel Shading & Material Palette
// ---------------------------------------------------------------------------
const getMaterialColor = /*#__PURE__*/ Fn(([matId]) => {
  const c = vec3(0.9, 0.85, 0.75).toVar();

  If(matId.lessThan(1.5), () => { c.assign(vec3(0.92, 0.74, 0.43)); }) // 1: Alabasta golden sand
  .ElseIf(matId.lessThan(2.5), () => { c.assign(vec3(0.08, 0.74, 0.68)); }) // 2: Sandora turquoise river
  .ElseIf(matId.lessThan(3.5), () => { c.assign(vec3(0.64, 0.35, 0.24)); }) // 3: Terracotta mountain ridge
  .ElseIf(matId.lessThan(4.5), () => { c.assign(vec3(0.86, 0.69, 0.45)); }) // 4: Sandstone plateau & stairs
  .ElseIf(matId.lessThan(5.5), () => { c.assign(vec3(0.68, 0.72, 0.48)); }) // 5: Muted olive-green houses
  .ElseIf(matId.lessThan(6.5), () => { c.assign(vec3(0.76, 0.68, 0.84)); }) // 6: Lavender domes
  .ElseIf(matId.lessThan(7.5), () => { c.assign(vec3(0.97, 0.97, 0.99)); }) // 7: White marble / shell / cloud
  .ElseIf(matId.lessThan(8.5), () => { c.assign(vec3(0.98, 0.78, 0.22)); }) // 8: Gleaming gold
  .ElseIf(matId.lessThan(14.5), () => { c.assign(vec3(0.66, 0.22, 0.74)); }) // 14: Punk Records purple
  .ElseIf(matId.lessThan(15.5), () => { c.assign(vec3(0.24, 0.62, 0.32)); }) // 15: Tropical cliff foliage
  .Else(() => { c.assign(vec3(0.14, 0.88, 0.96)); }); // 18: Glowing cyan hologram

  return c;
});

const SDF_MAP_BY_THEME = {
  alabasta: mapAlabastaTSL,
  egghead: mapEggheadTSL,
};

export function createSDFIslandMesh(island, dockAngle, sharedUniforms) {
  const mapFn = SDF_MAP_BY_THEME[island.theme];
  if (!mapFn) return null;

  const r = island.radius;
  const boundR = r * 1.45;
  const maxH = island.maxHeight || 98;
  const minH = -10;

  const proxyGeo = createProxyVolumeGeometry(boundR, maxH, minH, boundR);
  const uCenter = uniform(new Vector3(island.position.x, 0, island.position.z));
  const uCos = uniform(Math.cos(-dockAngle));
  const uSin = uniform(Math.sin(-dockAngle));
  const uBoxMin = uniform(new Vector3(-boundR, minH, -boundR));
  const uBoxMax = uniform(new Vector3(boundR, maxH, boundR));

  const toLocal = /*#__PURE__*/ Fn(([pw]) => {
    const d = pw.sub(uCenter);
    return vec3(
      d.x.mul(uCos).add(d.z.mul(uSin)),
      d.y,
      d.z.mul(uCos).sub(d.x.mul(uSin))
    );
  });

  const calcNormal = /*#__PURE__*/ Fn(([p, eps]) => {
    const e1 = vec3(1.0, -1.0, -1.0);
    const e2 = vec3(-1.0, -1.0, 1.0);
    const e3 = vec3(-1.0, 1.0, -1.0);
    const e4 = vec3(1.0, 1.0, 1.0);
    return normalize(
      e1.mul(mapFn(p.add(e1.mul(eps))).x)
        .add(e2.mul(mapFn(p.add(e2.mul(eps))).x))
        .add(e3.mul(mapFn(p.add(e3.mul(eps))).x))
        .add(e4.mul(mapFn(p.add(e4.mul(eps))).x))
    );
  });

  const calcSoftShadow = /*#__PURE__*/ Fn(([ro, rd]) => {
    const res = float(1.0).toVar();
    const t = float(1.2).toVar();
    Loop(5, () => {
      const h = mapFn(ro.add(rd.mul(t))).x;
      res.assign(min(res, float(5.5).mul(h).div(t)));
      t.addAssign(clamp(h, 1.8, 16.0));
      If(res.lessThan(0.28).or(t.greaterThan(85.0)), () => {
        Break();
      });
    });
    return clamp(res, 0.28, 1.0);
  });

  const colorNode = /*#__PURE__*/ Fn(() => {
    const roWorld = cameraPosition;
    const rdWorld = normalize(positionWorld.sub(cameraPosition));

    const ro = toLocal(roWorld);
    const rd = vec3(
      rdWorld.x.mul(uCos).add(rdWorld.z.mul(uSin)),
      rdWorld.y,
      rdWorld.z.mul(uCos).sub(rdWorld.x.mul(uSin))
    );

    const invRd = float(1.0).div(rd);
    const t0 = uBoxMin.sub(ro).mul(invRd);
    const t1 = uBoxMax.sub(ro).mul(invRd);
    const tSmaller = min(t0, t1);
    const tLarger = max(t0, t1);
    const tNear = max(max(tSmaller.x, tSmaller.y), tSmaller.z);
    const tFar = min(min(tLarger.x, tLarger.y), tLarger.z);

    const t = max(tNear, 0.0).toVar();
    const hit = float(0.0).toVar();
    const matId = float(1.0).toVar();

    If(tFar.greaterThan(t), () => {
      Loop(56, () => {
        const p = ro.add(rd.mul(t));
        const d = mapFn(p);
        const eps = max(float(0.08), t.mul(0.0018));
        If(d.x.lessThan(eps), () => {
          hit.assign(1.0);
          matId.assign(d.y);
          Break();
        });
        t.addAssign(d.x.mul(0.92));
        If(t.greaterThan(tFar), () => {
          Break();
        });
      });
    });

    If(hit.lessThan(0.5), () => {
      Discard();
    });

    const pHit = ro.add(rd.mul(t));
    const pHitWorld = roWorld.add(rdWorld.mul(t));

    const viewPos = cameraViewMatrix.mul(vec4(pHitWorld, 1.0));
    depth.assign(viewZToPerspectiveDepth(viewPos.z, cameraNear, cameraFar));

    const n = calcNormal(pHit, max(float(0.08), t.mul(0.002)));
    const sunDirLocal = normalize(vec3(
      sharedUniforms.sunDir.x.mul(uCos).add(sharedUniforms.sunDir.z.mul(uSin)),
      sharedUniforms.sunDir.y,
      sharedUniforms.sunDir.z.mul(uCos).sub(sharedUniforms.sunDir.x.mul(uSin))
    ));

    // 3-band One Piece anime cel-shading + realistic grain & wet shoreline
    const ndotl = dot(n, sunDirLocal);
    const shadow = calcSoftShadow(pHit.add(n.mul(0.35)), sunDirLocal);
    const lit = ndotl.mul(shadow);
    const band1 = smoothstep(-0.08, 0.06, lit);
    const band2 = smoothstep(0.44, 0.58, lit);
    const cel = mix(float(0.42), float(0.76), band1).add(band2.mul(0.26));

    const baseCol = getMaterialColor(matId);
    const grain = noise2(pHit.xz.mul(0.28)).mul(0.14).add(0.93);
    const wetShore = smoothstep(2.4, 0.0, pHit.y).mul(0.28);
    const texturedCol = baseCol.mul(grain).mul(float(1.0).sub(wetShore));
    let finalCol = texturedCol.mul(cel).mul(sharedUniforms.sunColor);

    const isShiny = matId.equal(2.0).or(matId.equal(8.0)).or(matId.equal(18.0));
    const halfVec = normalize(sunDirLocal.sub(rd));
    const spec = pow(max(dot(n, halfVec), 0.0), 28.0).mul(isShiny.select(float(0.65), float(0.12)));
    finalCol = finalCol.add(vec3(spec));

    const rim = smoothstep(0.18, 0.0, abs(dot(n, rd)));
    finalCol = mix(finalCol, finalCol.mul(0.35), rim.mul(0.5));

    If(matId.greaterThan(17.5), () => {
      finalCol = mix(finalCol, vec3(0.22, 0.95, 1.0), 0.55);
    });

    const fogFactor = float(1.0).sub(exp(sharedUniforms.fogDensity.mul(sharedUniforms.fogDensity).mul(t).mul(t).negate()));
    finalCol = mix(finalCol, sharedUniforms.fogColor, clamp(fogFactor, 0.0, 0.92));

    return vec4(finalCol, 1.0);
  })();

  const mat = new MeshBasicNodeMaterial({ side: BackSide });
  mat.colorNode = colorNode;

  const mesh = new Mesh(proxyGeo, mat);
  mesh.position.set(island.position.x, 0, island.position.z);
  mesh.rotation.y = dockAngle;
  mesh.frustumCulled = false;
  return mesh;
}

// ---------------------------------------------------------------------------
// JavaScript Analytical SDFs (1:1 World-Space Mirror for Ship Collision)
// ---------------------------------------------------------------------------
function jsClamp(x, a, b) {
  return Math.max(a, Math.min(b, x));
}
function jsSmoothstep(e0, e1, x) {
  const t = jsClamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
function jsCappedCylinder(px, py, pz, h, r) {
  const dx = Math.hypot(px, pz) - r;
  const dy = Math.abs(py) - h;
  return Math.min(Math.max(dx, dy), 0) + Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
}

function mapAlabastaJS(x, y, z) {
  const r = Math.hypot(x, z);
  const islandMask = jsSmoothstep(70, 52, r);
  const riverX = Math.sin(z * 0.055) * 5.5;
  const riverDist = Math.abs(x - riverX);
  const riverCarve = jsSmoothstep(5.5, 2.2, riverDist) * jsSmoothstep(-42, -18, z) * islandMask * 7.4;
  const terrainH = -6.5 + islandMask * 14.5 - riverCarve;
  const dTerrain = (y - terrainH) * 0.72;
  const dPlateau = jsCappedCylinder(x, y - 9, z + 14, 9, 22);
  return Math.min(dTerrain, dPlateau);
}

function mapEggheadJS(x, y, z) {
  const r = Math.hypot(x, z);
  const fluted = Math.sin(Math.atan2(z, x) * 22) * 1.6;
  const cliffMask = jsSmoothstep(54, 44, r + fluted);
  const baseH = cliffMask * 20 - 6;
  return (y - baseH) * 0.72;
}

const JS_SDF_BY_THEME = {
  alabasta: mapAlabastaJS,
  egghead: mapEggheadJS,
};

export function mapIsland(island, wx, wy, wz) {
  const fn = JS_SDF_BY_THEME[island.theme];
  const dx = wx - island.position.x;
  const dz = wz - island.position.z;
  if (!fn) {
    return Math.hypot(dx, dz) - island.radius * 0.92;
  }
  const cosA = island._cosNegDock ?? Math.cos(-island.dockAngle);
  const sinA = island._sinNegDock ?? Math.sin(-island.dockAngle);
  const lx = dx * cosA + dz * sinA;
  const lz = dz * cosA - dx * sinA;
  return fn(lx, wy, lz);
}

const _sdfOut = { dist: 99999, nx: 0, nz: 1, island: null };

export function getSceneSDF(islands, wx, wy, wz, collisionThreshold = 4.0) {
  let minD = 99999;
  let hitIsland = null;
  for (let i = 0; i < islands.length; i++) {
    const isl = islands[i];
    const dx = wx - isl.position.x;
    const dz = wz - isl.position.z;
    const rough = Math.hypot(dx, dz) - isl.radius * 1.35;
    if (rough > collisionThreshold || rough > minD) continue;
    const d = mapIsland(isl, wx, wy, wz);
    if (d < minD) {
      minD = d;
      hitIsland = isl;
    }
  }
  if (!hitIsland || minD >= collisionThreshold) {
    _sdfOut.dist = minD;
    _sdfOut.nx = 0;
    _sdfOut.nz = 1;
    _sdfOut.island = hitIsland;
    return _sdfOut;
  }

  const eps = 1.0;
  const nx = mapIsland(hitIsland, wx + eps, wy, wz) - mapIsland(hitIsland, wx - eps, wy, wz);
  const nz = mapIsland(hitIsland, wx, wy, wz + eps) - mapIsland(hitIsland, wx, wy, wz - eps);
  const len = Math.hypot(nx, nz) || 1;
  _sdfOut.dist = minD;
  _sdfOut.nx = nx / len;
  _sdfOut.nz = nz / len;
  _sdfOut.island = hitIsland;
  return _sdfOut;
}
