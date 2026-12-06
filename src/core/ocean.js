/**
 * Ocean — orchestrates the FFT cascades and the analytical Gerstner swell,
 * owns the GPU data textures the water material samples, and exposes CPU-side
 * water sampling for buoyancy and gameplay queries.
 *
 * The simulation runs on the CPU (a fully verifiable, deterministic FFT) and
 * uploads displacement/slope textures to the GPU each frame. This keeps the
 * exact same wave field available to both the renderer and physics — buoyant
 * objects float on precisely the water you see.
 */
import {
  DataTexture,
  RGBAFormat,
  FloatType,
  LinearFilter,
  RepeatWrapping,
  Vector2,
  Vector3,
} from 'three/webgpu';
import { OceanCascade } from './cascade.js';
import { GRAVITY } from './spectrum.js';

function makeFieldTexture(data, size) {
  const tex = new DataTexture(data, size, size, RGBAFormat, FloatType);
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// Bilinear lookup of height (channel 1) from displacement field with power-of-2 bitmask wrap.
function sampleHeightField(field, size, mask, u, v) {
  const fx = u * size - 0.5;
  const fy = v * size - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  let ix0, iy0, ix1, iy1;
  if (mask > 0) {
    ix0 = x0 & mask;
    iy0 = y0 & mask;
    ix1 = (ix0 + 1) & mask;
    iy1 = (iy0 + 1) & mask;
  } else {
    ix0 = ((x0 % size) + size) % size;
    iy0 = ((y0 % size) + size) % size;
    ix1 = (ix0 + 1) % size;
    iy1 = (iy0 + 1) % size;
  }
  const r0 = iy0 * size;
  const r1 = iy1 * size;
  const a = field[(r0 + ix0) * 4 + 1];
  const b = field[(r0 + ix1) * 4 + 1];
  const d = field[(r1 + ix0) * 4 + 1];
  const e = field[(r1 + ix1) * 4 + 1];
  const top = a + (b - a) * tx;
  const bot = d + (e - d) * tx;
  return top + (bot - top) * ty;
}

export class Ocean {
  /**
   * @param {object} config
   * @param {Array<object>} config.cascades  cascade parameter objects
   * @param {Array<object>} [config.gerstner] analytical swell waves
   */
  constructor(config) {
    this.cascades = config.cascades.map((c) => {
      const cascade = new OceanCascade(c);
      cascade.invPatch = 1 / cascade.patchSize;
      cascade.sizeMask = (cascade.size & (cascade.size - 1)) === 0 ? cascade.size - 1 : 0;
      return cascade;
    });

    this.displacementTextures = this.cascades.map((c) =>
      makeFieldTexture(c.displacement, c.size)
    );
    this.slopeTextures = this.cascades.map((c) =>
      makeFieldTexture(c.slope, c.size)
    );

    // Analytical Gerstner swell — large-scale, long-period motion that an FFT
    // tile cannot represent without an impractically large patch.
    this.gerstner = (config.gerstner ?? []).map((g) => {
      const dir = new Vector2(g.direction[0], g.direction[1]).normalize();
      const k = (2 * Math.PI) / g.wavelength;
      return {
        dirX: dir.x,
        dirY: dir.y,
        k,
        amplitude: g.amplitude,
        omega: Math.sqrt(GRAVITY * k) * (g.speed ?? 1),
        steepness: g.steepness ?? 0.5,
      };
    });

    this.time = 0;
    this._n = new Vector3();
  }

  /** Advance and resynthesise the ocean to absolute time `t` (seconds). */
  update(t) {
    this.time = t;
    for (let i = 0; i < this.cascades.length; i++) {
      this.cascades[i].update(t);
      this.displacementTextures[i].needsUpdate = true;
      this.slopeTextures[i].needsUpdate = true;
    }
  }

  /**
   * Water surface height (world Y) at world (x, z). Sums the FFT cascades and
   * the Gerstner swell. Horizontal choppy displacement is intentionally ignored
   * for the lookup, which is the standard, stable approximation for buoyancy.
   */
  getHeight(x, z) {
    let h = 0;
    for (let i = 0; i < this.cascades.length; i++) {
      const c = this.cascades[i];
      h += sampleHeightField(c.displacement, c.size, c.sizeMask, x * c.invPatch, z * c.invPatch);
    }
    for (let i = 0; i < this.gerstner.length; i++) {
      const g = this.gerstner[i];
      const phase = g.k * (g.dirX * x + g.dirY * z) - g.omega * this.time;
      h += g.amplitude * Math.sin(phase);
    }
    return h;
  }

  /**
   * Full surface sample at world (x, z): height plus an analytic normal built
   * from the FFT slope fields and the Gerstner derivatives.
   * Pass an optional `out` object `{ height: 0, normal: Vector3 }` to avoid allocation.
   * @returns {{height:number, normal:Vector3}}
   */
  getWaterInfo(x, z, out = null) {
    let h = 0;
    let sx = 0;
    let sz = 0;
    for (let i = 0; i < this.cascades.length; i++) {
      const c = this.cascades[i];
      const size = c.size;
      const mask = c.sizeMask;
      const fx = x * c.invPatch * size - 0.5;
      const fy = z * c.invPatch * size - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      let ix0, iy0, ix1, iy1;
      if (mask > 0) {
        ix0 = x0 & mask;
        iy0 = y0 & mask;
        ix1 = (ix0 + 1) & mask;
        iy1 = (iy0 + 1) & mask;
      } else {
        ix0 = ((x0 % size) + size) % size;
        iy0 = ((y0 % size) + size) % size;
        ix1 = (ix0 + 1) % size;
        iy1 = (iy0 + 1) % size;
      }
      const i00 = (iy0 * size + ix0) * 4;
      const i10 = (iy0 * size + ix1) * 4;
      const i01 = (iy1 * size + ix0) * 4;
      const i11 = (iy1 * size + ix1) * 4;
      const omt = 1 - tx;
      const omy = 1 - ty;
      const w00 = omt * omy;
      const w10 = tx * omy;
      const w01 = omt * ty;
      const w11 = tx * ty;

      const disp = c.displacement;
      const slope = c.slope;
      h += disp[i00 + 1] * w00 + disp[i10 + 1] * w10 + disp[i01 + 1] * w01 + disp[i11 + 1] * w11;
      sx += slope[i00] * w00 + slope[i10] * w10 + slope[i01] * w01 + slope[i11] * w11;
      sz += slope[i00 + 1] * w00 + slope[i10 + 1] * w10 + slope[i01 + 1] * w01 + slope[i11 + 1] * w11;
    }
    for (let i = 0; i < this.gerstner.length; i++) {
      const g = this.gerstner[i];
      const phase = g.k * (g.dirX * x + g.dirY * z) - g.omega * this.time;
      h += g.amplitude * Math.sin(phase);
      const dcos = g.amplitude * g.k * Math.cos(phase);
      sx += g.dirX * dcos;
      sz += g.dirY * dcos;
    }
    if (out) {
      out.height = h;
      out.normal.set(-sx, 1, -sz).normalize();
      return out;
    }
    this._n.set(-sx, 1, -sz).normalize();
    return { height: h, normal: this._n.clone() };
  }

  dispose() {
    for (const t of this.displacementTextures) t.dispose();
    for (const t of this.slopeTextures) t.dispose();
  }
}
