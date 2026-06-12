// Terrain generation: biomes, heightmap, caves, ores, trees, decorations.
// Classic (Beta-era) style: world height 128, sea level 62, ore tables from minecraft.wiki.
'use strict';

const CHUNK = 16, WORLD_H = 128, SEA = 62;

const Biome = {
  OCEAN: 'Ocean', BEACH: 'Beach', PLAINS: 'Plains', FOREST: 'Forest',
  DESERT: 'Desert', MOUNTAINS: 'Mountains', SNOWY: 'Snowy Tundra',
};

function smoothstep(a, b, x) {
  const t = MCUtil.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

class WorldGen {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.continental = new PerlinNoise(seed + 1);
    this.detail = new PerlinNoise(seed + 2);
    this.mountainN = new PerlinNoise(seed + 3);
    this.ridgeN = new PerlinNoise(seed + 4);
    this.tempN = new PerlinNoise(seed + 5);
    this.humidN = new PerlinNoise(seed + 6);
    this.caveA = new PerlinNoise(seed + 7);
    this.caveB = new PerlinNoise(seed + 8);
    this.caveC = new PerlinNoise(seed + 9);
  }

  heightAt(x, z) {
    const c = this.continental.fbm2(x * 0.0022, z * 0.0022, 4, 2, 0.5);
    const d = this.detail.fbm2(x * 0.014, z * 0.014, 3, 2, 0.5);
    const mShape = this.mountainN.fbm2(x * 0.0034, z * 0.0034, 3, 2, 0.5);
    const mMask = smoothstep(0.12, 0.5, mShape);
    const ridge = Math.pow(1 - Math.abs(this.ridgeN.noise2(x * 0.009, z * 0.009)), 3);
    let h = 63 + c * 18 + (c < 0 ? c * 16 : 0) + d * 6 + mMask * (8 + ridge * 44);
    return MCUtil.clamp(Math.round(h), 8, 124);
  }

  climateAt(x, z, h) {
    let tp = 0.5 + 0.5 * this.tempN.fbm2(x * 0.0014 + 31.7, z * 0.0014, 3, 2, 0.5) * 1.6;
    let hm = 0.5 + 0.5 * this.humidN.fbm2(x * 0.0017 - 17.3, z * 0.0017, 3, 2, 0.5) * 1.6;
    tp -= Math.max(0, (h || 63) - 72) * 0.006; // colder at altitude
    return [MCUtil.clamp(tp, 0, 1), MCUtil.clamp(hm, 0, 1)];
  }

  biomeAt(x, z, hIn) {
    const h = hIn !== undefined ? hIn : this.heightAt(x, z);
    const [tp, hm] = this.climateAt(x, z, h);
    const mShape = this.mountainN.fbm2(x * 0.0034, z * 0.0034, 3, 2, 0.5);
    if (h <= 59) return Biome.OCEAN;
    if (h <= 63) return Biome.BEACH;
    if (smoothstep(0.12, 0.5, mShape) > 0.55 && h > 82) return Biome.MOUNTAINS;
    if (tp < 0.24) return Biome.SNOWY;
    if (tp > 0.62 && hm < 0.42) return Biome.DESERT;
    if (hm > 0.52) return Biome.FOREST;
    return Biome.PLAINS;
  }

  carveAt(x, y, z, h) {
    // spaghetti caves: two 3D noises both near zero
    const a = this.caveA.noise3(x * 0.018, y * 0.030, z * 0.018);
    const b = this.caveB.noise3(x * 0.018 + 53.1, y * 0.030, z * 0.018 - 27.6);
    if (a * a + b * b < 0.0105) return true;
    // cheese caverns, more common deep down
    if (y < 48) {
      const c = this.caveC.noise3(x * 0.013, y * 0.024, z * 0.013);
      if (c > 0.66 - (48 - y) * 0.002) return true;
    }
    return false;
  }

  // chunk: {blocks: Uint8Array, meta: Uint8Array, heights: Uint8Array(256), biomes: Array(256)}
  generateTerrain(chunk, cx, cz) {
    const blocks = chunk.blocks, heights = chunk.heights, biomes = chunk.biomes;
    const seed = this.seed;
    for (let lz = 0; lz < CHUNK; lz++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const wx = cx * CHUNK + lx, wz = cz * CHUNK + lz;
        const h = this.heightAt(wx, wz);
        const biome = this.biomeAt(wx, wz, h);
        const ci = lz * CHUNK + lx;
        heights[ci] = h;
        biomes[ci] = biome;

        let top = B.GRASS, filler = B.DIRT, fillerDepth = 3;
        if (biome === Biome.DESERT || biome === Biome.BEACH) { top = B.SAND; filler = B.SAND; }
        else if (biome === Biome.SNOWY) { top = B.SNOWY_GRASS; }
        else if (biome === Biome.OCEAN) { top = h >= 55 ? B.SAND : B.GRAVEL; filler = B.DIRT; }
        else if (biome === Biome.MOUNTAINS) {
          if (h > 96) { top = B.SNOW_BLOCK; filler = B.STONE; }
          else if (h > 84) { top = B.STONE; filler = B.STONE; }
        }

        for (let y = 0; y < WORLD_H; y++) {
          const idx = (y << 8) | ci;
          let id = B.AIR;
          if (y === 0) id = B.BEDROCK;
          else if (y < 5 && MCUtil.hash3(seed ^ 0xB3D, wx, y, wz) < (5 - y) / 5) id = B.BEDROCK;
          else if (y < h - fillerDepth) id = B.STONE;
          else if (y < h) id = filler;
          else if (y === h) id = top;
          else if (y <= SEA) {
            id = B.WATER;
            if (y === SEA && biome === Biome.SNOWY) id = B.ICE;
          }
          // desert: sandstone under the sand so it doesn't all collapse
          if (id === B.STONE && (biome === Biome.DESERT) && y >= h - 7) id = B.SANDSTONE;

          // caves
          if (id !== B.AIR && id !== B.BEDROCK && id !== B.WATER && id !== B.ICE && y > 4) {
            const nearSeaSurface = h <= SEA + 1;
            const carveCeiling = nearSeaSurface ? h - 8 : h + 1;
            if (y <= carveCeiling && this.carveAt(wx, y, wz, h)) {
              id = (y <= 9) ? B.LAVA : B.AIR; // lava fills caves at layer 9 and below
            }
          }
          blocks[idx] = id;
        }
      }
    }
    this.generateOres(chunk, cx, cz);
  }

  generateOres(chunk, cx, cz) {
    const rng = MCUtil.mulberry32(MCUtil.hash2(this.seed ^ 0x0DE5, cx, cz) * 4294967296);
    const blocks = chunk.blocks;
    // [block, veinsPerChunk, veinSize, minY, maxY] — beta-era tables (minecraft.wiki/w/Ore)
    const tables = [
      [B.DIRT, 20, 24, 1, 127],
      [B.GRAVEL, 10, 24, 1, 127],
      [B.COAL_ORE, 20, 16, 1, 127],
      [B.IRON_ORE, 20, 8, 1, 63],
      [B.GOLD_ORE, 2, 8, 1, 31],
      [B.REDSTONE_ORE, 8, 7, 1, 15],
      [B.DIAMOND_ORE, 1, 7, 1, 15],
    ];
    for (const [ore, veins, size, minY, maxY] of tables) {
      for (let v = 0; v < veins; v++) {
        let x = Math.floor(rng() * CHUNK), z = Math.floor(rng() * CHUNK);
        let y = minY + Math.floor(rng() * (maxY - minY + 1));
        for (let k = 0; k < size; k++) {
          if (x >= 0 && x < CHUNK && z >= 0 && z < CHUNK && y > 0 && y < WORLD_H) {
            const idx = (y << 8) | (z << 4) | x;
            if (blocks[idx] === B.STONE) blocks[idx] = ore;
          }
          const dir = Math.floor(rng() * 6);
          if (dir === 0) x++; else if (dir === 1) x--;
          else if (dir === 2) z++; else if (dir === 3) z--;
          else if (dir === 4) y++; else y--;
        }
      }
    }
  }

  // Decoration: trees/plants. Writes through `setBlock(x,y,z,id)` which may cross chunk borders.
  decorate(chunk, cx, cz, getBlock, setBlock) {
    const rng = MCUtil.mulberry32(MCUtil.hash2(this.seed ^ 0xDEC0, cx, cz) * 4294967296);
    const baseX = cx * CHUNK, baseZ = cz * CHUNK;
    const surfaceAt = (lx, lz) => {
      // walk down from top to find ground (handles cave entrances)
      const wx = baseX + lx, wz = baseZ + lz;
      for (let y = Math.min(WORLD_H - 2, chunk.heights[lz * CHUNK + lx] + 2); y > 0; y--) {
        const id = getBlock(wx, y, wz);
        if (id !== B.AIR) return [y, id];
      }
      return [0, B.BEDROCK];
    };

    const biome = chunk.biomes[8 * CHUNK + 8] || Biome.PLAINS;

    let trees = 0, spruceOnly = false;
    if (biome === Biome.FOREST) trees = 6;
    else if (biome === Biome.PLAINS) trees = rng() < 0.25 ? 1 : 0;
    else if (biome === Biome.SNOWY) { trees = 3; spruceOnly = true; }
    else if (biome === Biome.MOUNTAINS) { trees = rng() < 0.5 ? 1 : 0; spruceOnly = true; }

    for (let i = 0; i < trees; i++) {
      const lx = 2 + Math.floor(rng() * 12), lz = 2 + Math.floor(rng() * 12);
      const [y, ground] = surfaceAt(lx, lz);
      if (ground !== B.GRASS && ground !== B.DIRT && ground !== B.SNOWY_GRASS) continue;
      const wx = baseX + lx, wz = baseZ + lz;
      if (spruceOnly) this.placeSpruce(wx, y + 1, wz, rng, getBlock, setBlock);
      else if (biome === Biome.FOREST && rng() < 0.2) this.placeBirch(wx, y + 1, wz, rng, getBlock, setBlock);
      else this.placeOak(wx, y + 1, wz, rng, getBlock, setBlock);
    }

    if (biome === Biome.DESERT) {
      for (let i = 0; i < 4; i++) {
        const lx = 1 + Math.floor(rng() * 14), lz = 1 + Math.floor(rng() * 14);
        const [y, ground] = surfaceAt(lx, lz);
        if (ground !== B.SAND || y >= WORLD_H - 4) continue;
        const wx = baseX + lx, wz = baseZ + lz;
        // 1 + nextInt(nextInt(3)+1): heights 1/2/3 at 11/18, 5/18, 2/18
        const h = 1 + Math.floor(rng() * (Math.floor(rng() * 3) + 1));
        let ok = true;
        for (let k = 1; k <= h && ok; k++) {
          if (getBlock(wx, y + k, wz) !== B.AIR) ok = false;
          if (getBlock(wx + 1, y + k, wz) !== B.AIR || getBlock(wx - 1, y + k, wz) !== B.AIR ||
              getBlock(wx, y + k, wz + 1) !== B.AIR || getBlock(wx, y + k, wz - 1) !== B.AIR) ok = false;
        }
        if (!ok) continue;
        for (let k = 1; k <= h; k++) setBlock(wx, y + k, wz, B.CACTUS);
      }
      for (let i = 0; i < 3; i++) {
        const lx = Math.floor(rng() * 16), lz = Math.floor(rng() * 16);
        const [y, ground] = surfaceAt(lx, lz);
        if (ground === B.SAND && y < WORLD_H - 2) setBlock(baseX + lx, y + 1, baseZ + lz, B.DEAD_BUSH);
      }
    }

    const grassCount = biome === Biome.PLAINS ? 18 : biome === Biome.FOREST ? 8 : 0;
    for (let i = 0; i < grassCount; i++) {
      const lx = Math.floor(rng() * 16), lz = Math.floor(rng() * 16);
      const [y, ground] = surfaceAt(lx, lz);
      if (ground === B.GRASS && y < WORLD_H - 2 && getBlock(baseX + lx, y + 1, baseZ + lz) === B.AIR) {
        setBlock(baseX + lx, y + 1, baseZ + lz, B.TALL_GRASS);
      }
    }
    const flowerCount = biome === Biome.PLAINS ? 4 : biome === Biome.FOREST ? 2 : 0;
    for (let i = 0; i < flowerCount; i++) {
      const lx = Math.floor(rng() * 16), lz = Math.floor(rng() * 16);
      const [y, ground] = surfaceAt(lx, lz);
      if (ground === B.GRASS && y < WORLD_H - 2 && getBlock(baseX + lx, y + 1, baseZ + lz) === B.AIR) {
        setBlock(baseX + lx, y + 1, baseZ + lz, rng() < 0.5 ? B.DANDELION : B.POPPY);
      }
    }
  }

  // Classic oak: trunk 4-6, two radius-2 leaf layers, one radius-1, plus-shaped cap.
  placeOak(x, y, z, rng, getBlock, setBlock, logId = B.LOG_OAK, leafId = B.LEAVES_OAK, hMin = 4, hRange = 3) {
    const h = hMin + Math.floor(rng() * hRange);
    if (y + h + 2 >= WORLD_H) return;
    // require air for trunk
    for (let k = 0; k < h; k++) {
      const b = getBlock(x, y + k, z);
      if (b !== B.AIR && !Blocks[b].isPlant && b !== leafId) return;
    }
    const topY = y + h - 1; // top log
    const leaf = (lx, ly, lz) => {
      const b = getBlock(lx, ly, lz);
      if (b === B.AIR || Blocks[b].isPlant) setBlock(lx, ly, lz, leafId);
    };
    for (let ly = topY - 2; ly <= topY - 1; ly++) {
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dz === 0) continue;
        const corner = Math.abs(dx) === 2 && Math.abs(dz) === 2;
        if (corner && MCUtil.hash3(this.seed, x + dx, ly, z + dz) < 0.5) continue;
        leaf(x + dx, ly, z + dz);
      }
    }
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dz === 0) continue;
      const corner = Math.abs(dx) === 1 && Math.abs(dz) === 1;
      if (corner && MCUtil.hash3(this.seed, x + dx, topY, z + dz) < 0.5) continue;
      leaf(x + dx, topY, z + dz);
    }
    leaf(x + 1, topY + 1, z); leaf(x - 1, topY + 1, z);
    leaf(x, topY + 1, z + 1); leaf(x, topY + 1, z - 1);
    leaf(x, topY + 1, z);
    for (let k = 0; k < h; k++) setBlock(x, y + k, z, logId);
    setBlock(x, y - 1, z, B.DIRT); // grass under trunk becomes dirt
  }

  placeBirch(x, y, z, rng, getBlock, setBlock) {
    this.placeOak(x, y, z, rng, getBlock, setBlock, B.LOG_BIRCH, B.LEAVES_BIRCH, 5, 3);
  }

  placeSpruce(x, y, z, rng, getBlock, setBlock) {
    const h = 6 + Math.floor(rng() * 4);
    if (y + h + 2 >= WORLD_H) return;
    for (let k = 0; k < h; k++) {
      const b = getBlock(x, y + k, z);
      if (b !== B.AIR && !Blocks[b].isPlant && b !== B.LEAVES_SPRUCE) return;
    }
    const topY = y + h - 1;
    const leaf = (lx, ly, lz) => {
      const b = getBlock(lx, ly, lz);
      if (b === B.AIR || Blocks[b].isPlant) setBlock(lx, ly, lz, B.LEAVES_SPRUCE);
    };
    // conical rings: [dyFromTop, radius]
    const rings = [[1, 0], [0, 1], [-1, 1], [-2, 2], [-3, 1], [-4, 2], [-5, 3]];
    for (const [dy, r] of rings) {
      const ly = topY + dy;
      if (ly <= y) continue;
      if (r === 0) { leaf(x, ly, z); continue; }
      for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
        if (dx === 0 && dz === 0) continue;
        if (Math.abs(dx) === r && Math.abs(dz) === r && r > 1) continue; // prune corners
        leaf(x + dx, ly, z + dz);
      }
    }
    for (let k = 0; k < h; k++) setBlock(x, y + k, z, B.LOG_SPRUCE);
    setBlock(x, y - 1, z, B.DIRT);
  }
}
