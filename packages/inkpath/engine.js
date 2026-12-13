const PROFILE = '0.4A';

function encode(polygons) {
  if (!Array.isArray(polygons) || !polygons.length || polygons.length > 4096) {
    throw new RangeError('Expected 1 to 4096 polygons');
  }
  const data = [];
  let regions = 0;
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || !polygon.length || polygon.length > 4096) {
      throw new RangeError('Expected a shell and up to 4095 holes per polygon');
    }
    data.push(polygon.length);
    regions += polygon.length;
    for (const ring of polygon) {
      if (!Array.isArray(ring) || ring.length < 3 || ring.length > 100000) {
        throw new RangeError('Expected 3 to 100000 points per ring');
      }
      if (data.length + 1 + 2 * ring.length > 250000) {
        throw new RangeError('Artwork exceeds the input budget');
      }
      data.push(ring.length);
      let area = 0;
      for (let i = 0; i < ring.length; i++) {
        const point = ring[i];
        if (!Array.isArray(point) || point.length !== 2 ||
            !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
          throw new TypeError('Expected a finite [x, y] pair in millimetres');
        }
        const [x, y] = point;
        if (Math.abs(x) >= 100000 || Math.abs(y) >= 100000) {
          throw new RangeError('Coordinates must have magnitude below 100000 mm');
        }
        data.push(x, y);
        if (i >= 2) {
          const [x0, y0] = ring[0];
          const [u, v] = ring[i - 1];
          area += (u - x0) * (y - y0) - (v - y0) * (x - x0);
        }
      }
      if (!area) throw new RangeError('Ring must have nonzero area');
    }
  }
  return { data, regions };
}

function fraction(value) {
  return value >= 0 && value <= 1;
}

/** Open trusted Inkpath WASM bytes once. Each instance owns its working memory. */
export async function createInkpath(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes);
  const { memory, alloc, assess } = instance.exports;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== 'function' || typeof assess !== 'function') {
    throw new TypeError('Incompatible Inkpath module');
  }

  return {
    assess(polygons, profile = PROFILE) {
      if (profile !== PROFILE) throw new RangeError('Inkpath only supports 0.4A');
      const { data, regions } = encode(polygons);
      const input = alloc(data.length);
      if (!input) throw new RangeError('Inkpath could not allocate the input');
      new Float64Array(memory.buffer, input, data.length).set(data);
      const output = assess(data.length);
      if (!output) throw new RangeError('Invalid polygons or engine work budget exceeded');

      // The call can grow memory. Copy the result before a later call reuses it.
      const [size, coverage, missing, blocked, review, ...fractions] =
        new Float64Array(memory.buffer, output, 5 + regions);
      if (size !== 5 + regions || !fraction(coverage) || !fractions.every(fraction) ||
          !Number.isInteger(missing) || missing < 0 || missing > polygons.length ||
          !Number.isInteger(blocked) || blocked < 0 || blocked > regions - polygons.length ||
          (review !== 0 && review !== 1)) {
        throw new Error('Invalid Inkpath result');
      }
      return { profile, advisory: true, coverage, missing, blocked, review: Boolean(review), fractions };
    },
  };
}
