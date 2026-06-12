// Improved Perlin noise (2D/3D) with seeded permutation + fBm helpers
'use strict';

class PerlinNoise {
  constructor(seed) {
    const rand = MCUtil.mulberry32(seed >>> 0);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    this.perm = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  static fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

  static grad3(hash, x, y, z) {
    const h = hash & 15;
    const u = h < 8 ? x : y;
    const v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
    return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
  }

  static grad2(hash, x, y) {
    const h = hash & 7;
    const u = h < 4 ? x : y;
    const v = h < 4 ? y : x;
    return ((h & 1) ? -u : u) + ((h & 2) ? -2 * v : 2 * v);
  }

  noise3(x, y, z) {
    const perm = this.perm;
    let X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z;
    X &= 255; Y &= 255; Z &= 255;
    const u = PerlinNoise.fade(x), v = PerlinNoise.fade(y), w = PerlinNoise.fade(z);
    const A = perm[X] + Y, AA = perm[A] + Z, AB = perm[A + 1] + Z;
    const B = perm[X + 1] + Y, BA = perm[B] + Z, BB = perm[B + 1] + Z;
    const g = PerlinNoise.grad3;
    return MCUtil.lerp(
      MCUtil.lerp(
        MCUtil.lerp(g(perm[AA], x, y, z), g(perm[BA], x - 1, y, z), u),
        MCUtil.lerp(g(perm[AB], x, y - 1, z), g(perm[BB], x - 1, y - 1, z), u), v),
      MCUtil.lerp(
        MCUtil.lerp(g(perm[AA + 1], x, y, z - 1), g(perm[BA + 1], x - 1, y, z - 1), u),
        MCUtil.lerp(g(perm[AB + 1], x, y - 1, z - 1), g(perm[BB + 1], x - 1, y - 1, z - 1), u), v), w);
  }

  noise2(x, y) {
    const perm = this.perm;
    let X = Math.floor(x), Y = Math.floor(y);
    x -= X; y -= Y;
    X &= 255; Y &= 255;
    const u = PerlinNoise.fade(x), v = PerlinNoise.fade(y);
    const A = perm[X] + Y, B = perm[X + 1] + Y;
    const g = PerlinNoise.grad2;
    // normalize approx to [-1,1]
    return MCUtil.lerp(
      MCUtil.lerp(g(perm[A], x, y), g(perm[B], x - 1, y), u),
      MCUtil.lerp(g(perm[A + 1], x, y - 1), g(perm[B + 1], x - 1, y - 1), u), v) * 0.44;
  }

  // fractal Brownian motion, 2D. Returns roughly [-1, 1].
  fbm2(x, y, octaves, lacunarity, persistence) {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise2(x * freq, y * freq) * amp;
      norm += amp;
      amp *= persistence; freq *= lacunarity;
    }
    return sum / norm;
  }

  fbm3(x, y, z, octaves, lacunarity, persistence) {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += this.noise3(x * freq, y * freq, z * freq) * amp;
      norm += amp;
      amp *= persistence; freq *= lacunarity;
    }
    return sum / norm;
  }
}
