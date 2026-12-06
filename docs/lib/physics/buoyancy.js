/**
 * Buoyancy — make objects float on the simulated ocean.
 *
 * Each registered body samples the water surface at one or more hull points
 * (taken from the object's bounding box by default, or supplied explicitly),
 * then is positioned at the averaged water height and tilted to match the
 * average surface normal. Because sampling reads the same CPU wave field the
 * GPU renders, objects bob on exactly the water you see — no separate physics
 * approximation of the waves.
 *
 * This is a lightweight kinematic floater (great for boats, buoys, debris). For
 * full rigid-body dynamics, feed `ocean.getWaterInfo()` into your physics
 * engine instead.
 */
import { Vector3, Quaternion, Box3 } from 'three/webgpu';

const _up = new Vector3(0, 1, 0);
const _p = new Vector3();
const _n = new Vector3();
const _q = new Quaternion();
const _sampleOut = { height: 0, normal: new Vector3() };

export class Buoyancy {
  constructor(ocean) {
    this.ocean = ocean;
    this.bodies = [];
    this._frame = 0;
  }

  /**
   * Register an object to float.
   * @param {import('three').Object3D} object
   * @param {object} [opts]
   * @param {Vector3[]} [opts.points]      hull sample points in object-local space
   * @param {boolean}   [opts.singlePoint] sample only object origin (uses analytic surface normal)
   * @param {number}    [opts.maxDistance] skip/throttle beyond distance from referencePos
   * @param {number}    [opts.offset=0]    vertical offset from the water line
   * @param {number}    [opts.damping=6]   position/orientation responsiveness
   * @param {number}    [opts.alignment=1] 0 = stay upright, 1 = fully follow waves
   */
  add(object, opts = {}) {
    let points = opts.points;
    if (!points) {
      if (opts.singlePoint) {
        points = [new Vector3(0, 0, 0)];
      } else {
        const box = new Box3().setFromObject(object);
        const min = box.min;
        const max = box.max;
        const cy = (min.y + max.y) / 2;
        // Four corners of the footprint, in local space.
        points = [
          new Vector3(min.x, cy, min.z),
          new Vector3(max.x, cy, min.z),
          new Vector3(min.x, cy, max.z),
          new Vector3(max.x, cy, max.z),
        ].map((pt) => object.worldToLocal(pt.clone()));
      }
    }
    const body = {
      object,
      points,
      offset: opts.offset ?? 0,
      damping: opts.damping ?? 6,
      alignment: opts.alignment ?? 1,
      maxDistanceSq: opts.maxDistance ? opts.maxDistance * opts.maxDistance : Infinity,
    };
    this.bodies.push(body);
    return body;
  }

  remove(object) {
    this.bodies = this.bodies.filter((b) => b.object !== object);
  }

  /** Advance all floating bodies by `dt` seconds. */
  update(dt, referencePos = null) {
    this._frame++;
    const bodies = this.bodies;
    for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
      const body = bodies[bIdx];
      const obj = body.object;
      if (!obj.visible) continue;

      let stepDt = dt;
      if (referencePos && body.maxDistanceSq < Infinity) {
        const dx = obj.position.x - referencePos.x;
        const dz = obj.position.z - referencePos.z;
        const distSq = dx * dx + dz * dz;
        if (distSq > body.maxDistanceSq) continue;
        // Mid-distance bodies update at half rate to cut ocean sampling cost.
        if (distSq > body.maxDistanceSq * 0.35) {
          if ((this._frame + bIdx) & 1) continue;
          stepDt = dt * 2;
        }
      }

      const points = body.points;
      const count = points.length;
      let sumH = 0;
      _n.set(0, 0, 0);

      for (let i = 0; i < count; i++) {
        const local = points[i];
        _p.set(local.x + obj.position.x, 0, local.z + obj.position.z);
        this.ocean.getWaterInfo(_p.x, _p.z, _sampleOut);
        sumH += _sampleOut.height;
        _n.add(_sampleOut.normal);
      }
      const targetY = sumH / count + body.offset;
      if (count > 1) _n.divideScalar(count);
      _n.normalize();

      const t = Math.min(1, stepDt * body.damping);
      obj.position.y += (targetY - obj.position.y) * t;

      // Align the up axis to the averaged surface normal.
      const desiredUp = _n.lerp(_up, 1 - body.alignment).normalize();
      _q.setFromUnitVectors(_up, desiredUp);
      obj.quaternion.slerp(_q, t);
    }
  }
}
