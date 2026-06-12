// World: chunk storage + generation pipeline + block updates + scheduled/random ticks
// + furnace block entities + save data.
'use strict';

// chunk.state values
const ST_EMPTY = 0, ST_TERRAIN = 1, ST_DECORATED = 2, ST_LIT = 3;

class Chunk {
  constructor(cx, cz) {
    this.cx = cx; this.cz = cz;
    this.blocks = new Uint8Array(CHUNK * CHUNK * WORLD_H);
    this.meta = new Uint8Array(CHUNK * CHUNK * WORLD_H);
    this.sky = new Uint8Array(CHUNK * CHUNK * WORLD_H);
    this.light = new Uint8Array(CHUNK * CHUNK * WORLD_H);
    this.heightMap = new Uint8Array(CHUNK * CHUNK);   // first y above top light-blocker
    this.heights = new Uint8Array(CHUNK * CHUNK);     // raw terrain heights (pre-cave)
    this.biomes = new Array(CHUNK * CHUNK);
    this.state = ST_EMPTY;
    this.dirty = false;        // needs remesh
    this.meshes = null;        // set by renderer
  }
}

const WATER_RATE = 5, LAVA_RATE = 30;

class World {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.gen = new WorldGen(this.seed);
    this.chunks = new Map();
    this.editsByChunk = new Map();      // chunkKey -> Map(idx -> [id, meta])
    this.blockEntities = new Map();     // "x,y,z" -> furnace state
    this.liquidTicks = new Map();       // "x,y,z" -> due gameTick
    this.gameTick = 0;
    this.time = 1000;                   // time of day in ticks (0-23999), 1000 = morning
    this.day = 0;
    // hooks installed by Game
    this.onBlockDrops = null;           // (drops[], x, y, z)
    this.onFallingBlock = null;         // (x, y, z, id)
    this.onChunkDispose = null;         // (chunk)
    this.dirtyLight = new Set();        // chunk keys needing remesh from light changes
  }

  static key(cx, cz) { return (cx + 32768) * 65536 + (cz + 32768); }
  getChunk(cx, cz) { return this.chunks.get(World.key(cx, cz)); }
  getChunkAt(x, z) { return this.chunks.get(World.key(Math.floor(x / 16), Math.floor(z / 16))); }
  hasChunkAt(x, z) {
    const c = this.getChunkAt(x, z);
    return !!c && c.state >= ST_TERRAIN;
  }

  getBlock(x, y, z) {
    if (y < 0) return B.BEDROCK;
    if (y >= WORLD_H) return B.AIR;
    const c = this.getChunkAt(x, z);
    if (!c || c.state < ST_TERRAIN) return B.AIR;
    return c.blocks[(y << 8) | ((z & 15) << 4) | (x & 15)];
  }
  getMeta(x, y, z) {
    if (y < 0 || y >= WORLD_H) return 0;
    const c = this.getChunkAt(x, z);
    return c ? c.meta[(y << 8) | ((z & 15) << 4) | (x & 15)] : 0;
  }
  getSky(x, y, z) {
    if (y >= WORLD_H) return 15;
    if (y < 0) return 0;
    const c = this.getChunkAt(x, z);
    if (!c) return 15;
    return c.sky[(y << 8) | ((z & 15) << 4) | (x & 15)];
  }
  getBlockLight(x, y, z) {
    if (y < 0 || y >= WORLD_H) return 0;
    const c = this.getChunkAt(x, z);
    if (!c) return 0;
    return c.light[(y << 8) | ((z & 15) << 4) | (x & 15)];
  }
  setSky(x, y, z, v) {
    const c = this.getChunkAt(x, z);
    if (!c || y < 0 || y >= WORLD_H) return;
    c.sky[(y << 8) | ((z & 15) << 4) | (x & 15)] = v;
    this.markLightDirty(x, z);
  }
  setBlockLight(x, y, z, v) {
    const c = this.getChunkAt(x, z);
    if (!c || y < 0 || y >= WORLD_H) return;
    c.light[(y << 8) | ((z & 15) << 4) | (x & 15)] = v;
    this.markLightDirty(x, z);
  }
  markLightDirty(x, z) {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    this.dirtyLight.add(World.key(cx, cz));
    // border cells affect neighbor chunk meshes (smooth lighting samples across borders)
    const lx = x & 15, lz = z & 15;
    if (lx === 0) this.dirtyLight.add(World.key(cx - 1, cz));
    if (lx === 15) this.dirtyLight.add(World.key(cx + 1, cz));
    if (lz === 0) this.dirtyLight.add(World.key(cx, cz - 1));
    if (lz === 15) this.dirtyLight.add(World.key(cx, cz + 1));
  }
  heightAtCol(x, z) {
    const c = this.getChunkAt(x, z);
    if (!c || c.state < ST_LIT) return 0;
    return c.heightMap[((z & 15) << 4) | (x & 15)];
  }

  markMeshDirty(x, z) {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const lx = x & 15, lz = z & 15;
      if ((dx === -1 && lx > 0) || (dx === 1 && lx < 15)) continue;
      if ((dz === -1 && lz > 0) || (dz === 1 && lz < 15)) continue;
      const c = this.getChunk(cx + dx, cz + dz);
      if (c) c.dirty = true;
    }
  }

  recordEdit(x, y, z, id, meta) {
    const ck = World.key(Math.floor(x / 16), Math.floor(z / 16));
    let m = this.editsByChunk.get(ck);
    if (!m) { m = new Map(); this.editsByChunk.set(ck, m); }
    m.set((y << 8) | ((z & 15) << 4) | (x & 15), [id, meta]);
  }

  // The main mutator. opts: {record=true, update=true}
  setBlock(x, y, z, id, meta = 0, opts = {}) {
    if (y < 0 || y >= WORLD_H) return B.AIR;
    const c = this.getChunkAt(x, z);
    if (!c || c.state < ST_TERRAIN) return B.AIR;
    const idx = (y << 8) | ((z & 15) << 4) | (x & 15);
    const old = c.blocks[idx];
    const oldMeta = c.meta[idx];
    if (old === id && oldMeta === meta) return old;
    c.blocks[idx] = id;
    c.meta[idx] = meta;
    if (opts.record !== false) this.recordEdit(x, y, z, id, meta);
    // furnace family keeps its block entity through lit/unlit swaps
    const wasFurnace = old === B.FURNACE || old === B.FURNACE_LIT;
    const isFurnace = id === B.FURNACE || id === B.FURNACE_LIT;
    if (wasFurnace && !isFurnace) this.blockEntities.delete(`${x},${y},${z}`);
    if (c.state >= ST_LIT) Lighting.onBlockChange(this, x, y, z, old, id);
    this.markMeshDirty(x, z);
    if (opts.update !== false) this.updateNeighbors(x, y, z);
    return old;
  }

  setMetaAndDirty(x, y, z, meta, record = true) {
    const c = this.getChunkAt(x, z);
    if (!c || y < 0 || y >= WORLD_H) return;
    const idx = (y << 8) | ((z & 15) << 4) | (x & 15);
    if (c.meta[idx] === meta) return;
    c.meta[idx] = meta;
    if (record) this.recordEdit(x, y, z, c.blocks[idx], meta);
    this.markMeshDirty(x, z);
  }

  // ---- block updates / support checks ----
  updateNeighbors(x, y, z) {
    const positions = [[x, y, z], [x + 1, y, z], [x - 1, y, z], [x, y + 1, z], [x, y - 1, z], [x, y, z + 1], [x, y, z - 1]];
    for (const [px, py, pz] of positions) this.updateBlock(px, py, pz);
  }

  updateBlock(x, y, z) {
    const id = this.getBlock(x, y, z);
    if (id === B.AIR) return;
    const blk = Blocks[id];
    if (id === B.WATER) this.scheduleLiquid(x, y, z, WATER_RATE);
    else if (id === B.LAVA) this.scheduleLiquid(x, y, z, LAVA_RATE);
    else if (id === B.SAND || id === B.GRAVEL) {
      const below = this.getBlock(x, y - 1, z);
      if (!Blocks[below].solid) {
        this.setBlock(x, y, z, B.AIR, 0, { update: true });
        if (this.onFallingBlock) this.onFallingBlock(x, y, z, id);
      }
    } else if (blk.isPlant) {
      const below = this.getBlock(x, y - 1, z);
      const okGround = id === B.DEAD_BUSH
        ? (below === B.SAND)
        : (below === B.GRASS || below === B.DIRT || below === B.SNOWY_GRASS);
      if (!okGround) this.popBlock(x, y, z);
    } else if (id === B.TORCH) {
      if (!Blocks[this.getBlock(x, y - 1, z)].solid) this.popBlock(x, y, z);
    } else if (id === B.CACTUS) {
      const below = this.getBlock(x, y - 1, z);
      let bad = !(below === B.SAND || below === B.CACTUS);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (Blocks[this.getBlock(x + dx, y, z + dz)].solid) bad = true;
      }
      if (bad) this.popBlock(x, y, z);
    }
  }

  // break a block "naturally": drops items, sets air, cascades updates
  popBlock(x, y, z) {
    const id = this.getBlock(x, y, z);
    if (id === B.AIR) return;
    const drops = blockDrops(id, Math.random);
    this.setBlock(x, y, z, B.AIR, 0);
    if (this.onBlockDrops && drops.length) this.onBlockDrops(drops, x, y, z);
  }

  // ---- scheduled liquid ticks ----
  scheduleLiquid(x, y, z, delay) {
    const k = `${x},${y},${z}`;
    const due = this.gameTick + delay;
    const cur = this.liquidTicks.get(k);
    if (cur === undefined || due < cur) this.liquidTicks.set(k, due);
  }

  canFlowInto(id) {
    return id === B.AIR || Blocks[id].isPlant || id === B.TORCH;
  }

  updateLiquid(x, y, z) {
    const id = this.getBlock(x, y, z);
    if (id !== B.WATER && id !== B.LAVA) return;
    const isWater = id === B.WATER;
    const other = isWater ? B.LAVA : B.WATER;
    const step = isWater ? 1 : 2, maxL = isWater ? 7 : 6, rate = isWater ? WATER_RATE : LAVA_RATE;
    let meta = this.getMeta(x, y, z);

    // water touching lava: transform the lava (source->obsidian, flowing->cobblestone)
    if (isWater) {
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
        if (this.getBlock(x + dx, y + dy, z + dz) === B.LAVA) {
          const lm = this.getMeta(x + dx, y + dy, z + dz);
          this.setBlock(x + dx, y + dy, z + dz, lm === 0 ? B.OBSIDIAN : B.COBBLESTONE, 0);
        }
      }
    }

    if (meta !== 0) {
      // pull-based recompute: this cell's level derives from current neighbors only.
      // (Pushing levels into existing liquid cells causes oscillation; never do it.)
      const above = this.getBlock(x, y + 1, z);
      let want;
      if (above === id) want = 8; // only a real column above may set the falling flag
      else {
        let m = Infinity;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (this.getBlock(x + dx, y, z + dz) === id) {
            const nm = this.getMeta(x + dx, y, z + dz);
            if (nm & 8) {
              // a falling column only feeds neighbors once it has landed on something solid
              if (!Blocks[this.getBlock(x + dx, y - 1, z + dz)].solid) continue;
              m = Math.min(m, step);
            } else {
              m = Math.min(m, nm + step);
            }
          }
        }
        want = m; // may exceed maxL -> starved (this must NOT alias the falling flag 8)
      }
      // infinite water source: >=2 adjacent sources, on solid or source below
      if (isWater) {
        let sources = 0;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (this.getBlock(x + dx, y, z + dz) === B.WATER && this.getMeta(x + dx, y, z + dz) === 0) sources++;
        }
        const below = this.getBlock(x, y - 1, z);
        const belowOk = Blocks[below].solid || (below === B.WATER && this.getMeta(x, y - 1, z) === 0);
        if (sources >= 2 && belowOk) want = 0;
      }
      if (want !== 8 && want > maxL) {
        this.setBlock(x, y, z, B.AIR, 0);
        return;
      }
      if (above !== id && want === 8) { // horizontal starvation that aliased the flag
        this.setBlock(x, y, z, B.AIR, 0);
        return;
      }
      if (want !== meta) {
        meta = want;
        this.setMetaAndDirty(x, y, z, meta);
        this.scheduleLiquid(x, y, z, rate);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) this.scheduleLiquid(x + dx, y, z + dz, rate);
        this.scheduleLiquid(x, y - 1, z, rate);
      }
    }

    const eff = (meta & 8) ? 0 : meta;
    // flow down
    const belowId = this.getBlock(x, y - 1, z);
    if (y > 0 && this.canFlowInto(belowId)) {
      if (Blocks[belowId].isPlant || belowId === B.TORCH) this.popBlock(x, y - 1, z);
      this.setBlock(x, y - 1, z, id, 8);
      this.scheduleLiquid(x, y - 1, z, rate);
      return;
    }
    if (belowId === other) {
      // lava onto water -> stone; water onto lava -> obsidian/cobble (handled above for water)
      if (!isWater) this.setBlock(x, y - 1, z, B.STONE, 0);
      return;
    }
    if (belowId === id) {
      this.scheduleLiquid(x, y - 1, z, rate);
      return; // feeding the column below; no horizontal spread from falling
    }
    // spread horizontally into empty/washable cells only (existing liquid pulls on its own update)
    if (eff + step <= maxL) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, nz = z + dz;
        const nb = this.getBlock(nx, y, nz);
        if (this.canFlowInto(nb)) {
          if (Blocks[nb].isPlant || nb === B.TORCH) this.popBlock(nx, y, nz);
          this.setBlock(nx, y, nz, id, eff + step);
          this.scheduleLiquid(nx, y, nz, rate);
        } else if (nb === other && !isWater) {
          // lava spreading into water sideways -> cobblestone
          this.setBlock(nx, y, nz, B.COBBLESTONE, 0);
        }
      }
    }
  }

  // ---- ticking ----
  tick(playerX, playerZ) {
    this.gameTick++;
    this.time = (this.time + 1) % 24000;
    if (this.time === 0) this.day++;

    // liquids
    if (this.liquidTicks.size) {
      const due = [];
      for (const [k, t] of this.liquidTicks) {
        if (t <= this.gameTick) due.push(k);
      }
      let budget = 400; // cap liquid updates per tick
      for (const k of due) {
        this.liquidTicks.delete(k);
        if (budget-- <= 0) { // reschedule remainder
          const [px, py, pz] = k.split(',').map(Number);
          this.scheduleLiquid(px, py, pz, 2);
          continue;
        }
        const [px, py, pz] = k.split(',').map(Number);
        if (this.hasChunkAt(px, pz)) this.updateLiquid(px, py, pz);
      }
    }

    // random ticks: 20 per chunk-column within 3 chunks of player
    const pcx = Math.floor(playerX / 16), pcz = Math.floor(playerZ / 16);
    for (let dcx = -3; dcx <= 3; dcx++) for (let dcz = -3; dcz <= 3; dcz++) {
      const c = this.getChunk(pcx + dcx, pcz + dcz);
      if (!c || c.state < ST_LIT) continue;
      for (let i = 0; i < 20; i++) {
        const idx = Math.floor(Math.random() * c.blocks.length);
        this.randomTick(c, idx);
      }
    }

    this.tickFurnaces();
  }

  randomTick(c, idx) {
    const id = c.blocks[idx];
    if (id === B.AIR) return;
    const x = c.cx * 16 + (idx & 15), y = idx >> 8, z = c.cz * 16 + ((idx >> 4) & 15);
    if (id === B.GRASS || id === B.SNOWY_GRASS) {
      const lightAbove = Math.max(this.getSky(x, y + 1, z), this.getBlockLight(x, y + 1, z));
      const aboveId = this.getBlock(x, y + 1, z);
      if (lightAbove < 4 && Lighting.opacityOf(aboveId) > 1) {
        this.setBlock(x, y, z, B.DIRT, 0, { record: false });
        return;
      }
      if (id === B.GRASS && lightAbove >= 9) {
        const tx = x + Math.floor(Math.random() * 3) - 1;
        const ty = y + Math.floor(Math.random() * 5) - 3;
        const tz = z + Math.floor(Math.random() * 3) - 1;
        if (this.getBlock(tx, ty, tz) === B.DIRT) {
          const tAboveLight = Math.max(this.getSky(tx, ty + 1, tz), this.getBlockLight(tx, ty + 1, tz));
          if (tAboveLight >= 4 && Lighting.opacityOf(this.getBlock(tx, ty + 1, tz)) === 0) {
            this.setBlock(tx, ty, tz, B.GRASS, 0, { record: false });
          }
        }
      }
    } else if (id === B.SAPLING) {
      const lightAbove = Math.max(this.getSky(x, y + 1, z), this.getBlockLight(x, y + 1, z));
      if (lightAbove >= 9 && Math.random() < 1 / 14) {
        this.setBlock(x, y, z, B.AIR, 0, { record: false, update: false });
        const setter = (bx, by, bz, bid) => this.setBlock(bx, by, bz, bid, 0, { record: true, update: false });
        const getter = (bx, by, bz) => this.getBlock(bx, by, bz);
        this.gen.placeOak(x, y, z, Math.random, getter, setter);
        if (this.getBlock(x, y, z) === B.AIR) this.setBlock(x, y, z, B.SAPLING, 0, { record: false, update: false }); // didn't fit
      }
    } else if (id === B.LEAVES_OAK || id === B.LEAVES_BIRCH || id === B.LEAVES_SPRUCE) {
      // distance 6 like modern Java (spruce edge leaves sit at taxicab 5 from the trunk)
      if (!this.logNearby(x, y, z, 6)) this.popBlock(x, y, z);
    } else if (id === B.CACTUS) {
      // only the top block of a column grows, up to height 3
      if (this.getBlock(x, y + 1, z) === B.AIR) {
        let h = 1, yy = y - 1;
        while (this.getBlock(x, yy, z) === B.CACTUS) { h++; yy--; }
        if (h < 3 && Math.random() < 1 / 30) {
          this.setBlock(x, y + 1, z, B.CACTUS, 0, { record: false });
        }
      }
    }
  }

  // BFS through leaves looking for a log within taxicab distance `max`
  logNearby(x, y, z, max) {
    const seen = new Set();
    const q = [[x, y, z, 0]];
    seen.add(`${x},${y},${z}`);
    while (q.length) {
      const [qx, qy, qz, d] = q.shift();
      if (d >= max) continue;
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = qx + dx, ny = qy + dy, nz = qz + dz;
        const k = `${nx},${ny},${nz}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const nid = this.getBlock(nx, ny, nz);
        if (nid === B.LOG_OAK || nid === B.LOG_BIRCH || nid === B.LOG_SPRUCE) return true;
        if (nid === B.LEAVES_OAK || nid === B.LEAVES_BIRCH || nid === B.LEAVES_SPRUCE) q.push([nx, ny, nz, d + 1]);
      }
    }
    return false;
  }

  // ---- furnaces ----
  getBlockEntity(x, y, z) {
    const k = `${x},${y},${z}`;
    let be = this.blockEntities.get(k);
    if (!be) {
      be = { input: null, fuel: null, output: null, burn: 0, burnMax: 0, cook: 0 };
      this.blockEntities.set(k, be);
    }
    return be;
  }

  tickFurnaces() {
    for (const [k, be] of this.blockEntities) {
      const [x, y, z] = k.split(',').map(Number);
      if (!this.hasChunkAt(x, z)) continue;
      const blockId = this.getBlock(x, y, z);
      if (blockId !== B.FURNACE && blockId !== B.FURNACE_LIT) continue;
      const recipe = be.input ? Smelting[be.input.id] : null;
      const canSmelt = !!recipe && (!be.output || (be.output.id === recipe.id && be.output.count + recipe.count <= 64));
      if (be.burn > 0) be.burn--;
      if (be.burn <= 0) {
        if (canSmelt && be.fuel && FuelTicks[be.fuel.id]) {
          be.burnMax = be.burn = FuelTicks[be.fuel.id];
          be.fuel.count--;
          if (be.fuel.count <= 0) be.fuel = null;
        } else {
          be.cook = 0;
        }
      }
      if (be.burn > 0 && canSmelt) {
        be.cook++;
        if (be.cook >= SMELT_TICKS) {
          be.cook = 0;
          if (be.output) be.output.count += recipe.count;
          else be.output = { id: recipe.id, count: recipe.count };
          be.input.count--;
          if (be.input.count <= 0) be.input = null;
        }
      } else if (!canSmelt) {
        be.cook = 0;
      }
      const wantId = be.burn > 0 ? B.FURNACE_LIT : B.FURNACE;
      if (blockId !== wantId) {
        this.setBlock(x, y, z, wantId, this.getMeta(x, y, z), { update: false });
      }
    }
  }

  // ---- chunk pipeline ----
  ensureChunk(cx, cz) {
    const k = World.key(cx, cz);
    let c = this.chunks.get(k);
    if (!c) { c = new Chunk(cx, cz); this.chunks.set(k, c); }
    return c;
  }

  neighborsAtLeast(cx, cz, state) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dz === 0) continue;
      const c = this.getChunk(cx + dx, cz + dz);
      if (!c || c.state < state) return false;
    }
    return true;
  }

  // advance pipeline around (pcx, pcz); returns true if any work was done
  ensureArea(pcx, pcz, renderDist, budgetMs) {
    const t0 = performance.now();
    const spiral = World.spiralOffsets(renderDist + 3);
    let worked = false;
    for (const [dx, dz, dist] of spiral) {
      if (performance.now() - t0 > budgetMs) return true;
      const cx = pcx + dx, cz = pcz + dz;
      const c = this.ensureChunk(cx, cz);
      if (c.state === ST_EMPTY && dist <= renderDist + 3) {
        this.gen.generateTerrain(c, cx, cz);
        c.state = ST_TERRAIN;
        worked = true;
      }
    }
    for (const [dx, dz, dist] of spiral) {
      if (performance.now() - t0 > budgetMs) return true;
      if (dist > renderDist + 2) continue;
      const cx = pcx + dx, cz = pcz + dz;
      const c = this.getChunk(cx, cz);
      if (c && c.state === ST_TERRAIN && this.neighborsAtLeast(cx, cz, ST_TERRAIN)) {
        const getter = (x, y, z) => this.getBlock(x, y, z);
        const setter = (x, y, z, id) => {
          const tc = this.getChunkAt(x, z);
          if (!tc || tc.state < ST_TERRAIN || y < 0 || y >= WORLD_H) return;
          if (tc.state >= ST_LIT) { this.setBlock(x, y, z, id, 0, { record: false, update: false }); return; }
          tc.blocks[(y << 8) | ((z & 15) << 4) | (x & 15)] = id;
        };
        this.gen.decorate(c, cx, cz, getter, setter);
        // apply saved player edits for this chunk
        const edits = this.editsByChunk.get(World.key(cx, cz));
        if (edits) {
          for (const [idx, [id, meta]] of edits) {
            c.blocks[idx] = id; c.meta[idx] = meta;
            if (id === B.WATER || id === B.LAVA) this.scheduleLiquid(cx * 16 + (idx & 15), idx >> 8, cz * 16 + ((idx >> 4) & 15), 10);
          }
        }
        c.state = ST_DECORATED;
        worked = true;
      }
    }
    for (const [dx, dz, dist] of spiral) {
      if (performance.now() - t0 > budgetMs) return true;
      if (dist > renderDist + 1) continue;
      const cx = pcx + dx, cz = pcz + dz;
      const c = this.getChunk(cx, cz);
      if (c && c.state === ST_DECORATED && this.neighborsAtLeast(cx, cz, ST_DECORATED)) {
        Lighting.lightChunk(this, c);
        c.state = ST_LIT;
        c.dirty = true;
        worked = true;
      }
    }
    return worked;
  }

  unloadFar(pcx, pcz, renderDist) {
    const limit = renderDist + 5;
    for (const [k, c] of this.chunks) {
      if (Math.max(Math.abs(c.cx - pcx), Math.abs(c.cz - pcz)) > limit) {
        if (this.onChunkDispose) this.onChunkDispose(c);
        this.chunks.delete(k);
      }
    }
  }

  static spiralOffsets(r) {
    if (!World._spiralCache) World._spiralCache = {};
    if (World._spiralCache[r]) return World._spiralCache[r];
    const out = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      out.push([dx, dz, Math.max(Math.abs(dx), Math.abs(dz))]);
    }
    out.sort((a, b) => (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]));
    World._spiralCache[r] = out;
    return out;
  }

  // ---- persistence ----
  serialize() {
    const edits = {};
    for (const [ck, m] of this.editsByChunk) {
      const o = {};
      for (const [idx, v] of m) o[idx] = v;
      edits[ck] = o;
    }
    const bes = {};
    for (const [k, be] of this.blockEntities) bes[k] = be;
    return { seed: this.seed, time: this.time, day: this.day, gameTick: this.gameTick, edits, blockEntities: bes };
  }

  static deserialize(data) {
    const w = new World(data.seed);
    w.time = data.time || 1000;
    w.day = data.day || 0;
    w.gameTick = data.gameTick || 0;
    if (data.edits) {
      for (const ck of Object.keys(data.edits)) {
        const m = new Map();
        for (const idx of Object.keys(data.edits[ck])) m.set(Number(idx), data.edits[ck][idx]);
        w.editsByChunk.set(Number(ck), m);
      }
    }
    if (data.blockEntities) {
      for (const k of Object.keys(data.blockEntities)) w.blockEntities.set(k, data.blockEntities[k]);
    }
    return w;
  }
}
