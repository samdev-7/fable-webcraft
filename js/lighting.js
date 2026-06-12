// Flood-fill lighting engine: sky light + block light, 0-15 levels (Minecraft model).
// Sunlight propagates straight down without loss; everything else attenuates by
// max(1, opacity) per block. Legacy opacities: water/ice 3, leaves 2 (1+1).
'use strict';

const Lighting = (() => {
  // extra attenuation on top of the implicit 1/block
  function opacityOf(id) {
    const blk = Blocks[id];
    if (!blk) return 15;
    if (blk.opaque) return 15;
    if (id === B.WATER || id === B.ICE) return 2;
    if (blk.renderType === 'leaves') return 1;
    return 0;
  }
  function emissionOf(id) { return Blocks[id] ? Blocks[id].lightEmission : 0; }

  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

  // BFS propagation. channel: 'sky' | 'block'. queue: flat array [x,y,z,...]
  function propagate(world, queue, channel) {
    const isSky = channel === 'sky';
    const get = isSky ? world.getSky.bind(world) : world.getBlockLight.bind(world);
    const set = isSky ? world.setSky.bind(world) : world.setBlockLight.bind(world);
    let head = 0;
    while (head < queue.length) {
      const x = queue[head], y = queue[head + 1], z = queue[head + 2];
      head += 3;
      const level = get(x, y, z);
      if (level <= 1) continue;
      for (let d = 0; d < 6; d++) {
        const nx = x + DIRS[d][0], ny = y + DIRS[d][1], nz = z + DIRS[d][2];
        if (ny < 0 || ny >= WORLD_H) continue;
        if (!world.hasChunkAt(nx, nz)) continue;
        const nid = world.getBlock(nx, ny, nz);
        const op = opacityOf(nid);
        if (op >= 15) continue;
        // sunlight travels straight down with no loss; otherwise attenuate 1 + opacity
        const newLevel = (isSky && level === 15 && d === 3 && op === 0) ? 15 : level - 1 - op;
        if (newLevel > get(nx, ny, nz)) {
          set(nx, ny, nz, newLevel);
          queue.push(nx, ny, nz);
        }
      }
    }
  }

  // Removal BFS: queue entries [x,y,z,oldLevel,...]. Cells already set to 0 by caller.
  // Fills repropQueue with border cells that should re-propagate.
  function unpropagate(world, queue, channel, repropQueue) {
    const isSky = channel === 'sky';
    const get = isSky ? world.getSky.bind(world) : world.getBlockLight.bind(world);
    const set = isSky ? world.setSky.bind(world) : world.setBlockLight.bind(world);
    let head = 0;
    while (head < queue.length) {
      const x = queue[head], y = queue[head + 1], z = queue[head + 2], level = queue[head + 3];
      head += 4;
      for (let d = 0; d < 6; d++) {
        const nx = x + DIRS[d][0], ny = y + DIRS[d][1], nz = z + DIRS[d][2];
        if (ny < 0 || ny >= WORLD_H) continue;
        if (!world.hasChunkAt(nx, nz)) continue;
        const nl = get(nx, ny, nz);
        if (nl === 0) continue;
        // downward sunlight: removing a 15 removes the whole column below
        if (nl < level || (isSky && d === 3 && level === 15 && nl === 15)) {
          set(nx, ny, nz, 0);
          queue.push(nx, ny, nz, nl);
        } else {
          repropQueue.push(nx, ny, nz);
        }
      }
    }
  }

  // Initial lighting for a freshly decorated chunk. Assumes neighbors have terrain
  // (lit or not). Pulls light in from lit neighbors, pushes into them as well.
  function lightChunk(world, chunk) {
    const { cx, cz } = chunk;
    const baseX = cx * CHUNK, baseZ = cz * CHUNK;
    // 1. height map + direct sunlight columns
    for (let lz = 0; lz < CHUNK; lz++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        let y = WORLD_H - 1;
        for (; y >= 0; y--) {
          if (opacityOf(chunk.blocks[(y << 8) | (lz << 4) | lx]) > 0) break;
        }
        const hm = y + 1;
        chunk.heightMap[lz * CHUNK + lx] = hm;
        for (let yy = hm; yy < WORLD_H; yy++) chunk.sky[(yy << 8) | (lz << 4) | lx] = 15;
      }
    }
    // 2. seed sky BFS: sunlit cells bordering shadow, within this chunk
    const skyQ = [], blockQ = [];
    for (let lz = 0; lz < CHUNK; lz++) {
      for (let lx = 0; lx < CHUNK; lx++) {
        const hm = chunk.heightMap[lz * CHUNK + lx];
        let maxN = hm;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = lx + dx, nz = lz + dz;
          let nhm;
          if (nx >= 0 && nx < CHUNK && nz >= 0 && nz < CHUNK) nhm = chunk.heightMap[nz * CHUNK + nx];
          else nhm = world.heightAtCol(baseX + nx, baseZ + nz); // neighbor chunk (may be 0 if unlit)
          maxN = Math.max(maxN, nhm);
        }
        for (let y = hm; y < Math.min(maxN + 1, WORLD_H); y++) skyQ.push(baseX + lx, y, baseZ + lz);
        if (hm > 0) skyQ.push(baseX + lx, hm, baseZ + lz); // bottom sunlit cell (spreads into water/caves below)
      }
    }
    // 3. block light: emissive blocks inside chunk (lava, torches from edits)
    for (let i = 0; i < chunk.blocks.length; i++) {
      const em = emissionOf(chunk.blocks[i]);
      if (em > 0) {
        chunk.light[i] = em;
        blockQ.push(baseX + (i & 15), i >> 8, baseZ + ((i >> 4) & 15));
      }
    }
    // 4. pull border light from already-lit neighbor chunks
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nc = world.getChunk(cx + dx, cz + dz);
      if (!nc || nc.state < 3) continue; // 3 = LIT
      // the column of neighbor cells adjacent to our border
      for (let i = 0; i < CHUNK; i++) {
        const wx = dx === 1 ? baseX + CHUNK : dx === -1 ? baseX - 1 : baseX + i;
        const wz = dz === 1 ? baseZ + CHUNK : dz === -1 ? baseZ - 1 : baseZ + i;
        for (let y = 0; y < WORLD_H; y++) {
          if (world.getSky(wx, y, wz) > 1) skyQ.push(wx, y, wz);
          if (world.getBlockLight(wx, y, wz) > 1) blockQ.push(wx, y, wz);
        }
      }
    }
    propagate(world, skyQ, 'sky');
    propagate(world, blockQ, 'block');
  }

  // Full relight after a single block change. Returns nothing; world collects dirty chunks.
  function onBlockChange(world, x, y, z, oldId, newId) {
    const chunk = world.getChunkAt(x, z);
    if (!chunk) return;
    const lx = x & 15, lz = z & 15;
    const ci = lz * CHUNK + lx;

    // --- sky light ---
    const oldHm = chunk.heightMap[ci];
    let newHm = oldHm;
    const newOp = opacityOf(newId);
    if (newOp > 0 && y >= oldHm) newHm = y + 1;            // block placed above old top
    else if (y === oldHm - 1 && newOp === 0) {             // top blocker removed: scan down
      let yy = y;
      while (yy >= 0 && opacityOf(world.getBlock(x, yy, z)) === 0) yy--;
      newHm = yy + 1;
    }
    chunk.heightMap[ci] = newHm;

    const skyRemove = [], skyProp = [];
    const oldSky = world.getSky(x, y, z);
    if (newHm > oldHm) {
      // column [oldHm, newHm) lost direct sunlight
      for (let yy = oldHm; yy < newHm; yy++) {
        const l = world.getSky(x, yy, z);
        if (l > 0) { world.setSky(x, yy, z, 0); skyRemove.push(x, yy, z, l); }
      }
    } else if (newHm < oldHm) {
      // column [newHm, oldHm) gained direct sunlight
      for (let yy = newHm; yy < oldHm; yy++) {
        world.setSky(x, yy, z, 15);
        skyProp.push(x, yy, z);
      }
    }
    // the changed cell itself
    if (oldSky > 0 && (newHm <= y || newOp > 0)) {
      if (world.getSky(x, y, z) !== 0) {
        world.setSky(x, y, z, 0);
        skyRemove.push(x, y, z, oldSky);
      }
    }
    if (skyRemove.length) unpropagate(world, skyRemove, 'sky', skyProp);
    // neighbors can relight the cell
    for (const [dx, dy, dz] of DIRS) {
      const ny = y + dy;
      if (ny >= 0 && ny < WORLD_H && world.getSky(x + dx, ny, z + dz) > 1) skyProp.push(x + dx, ny, z + dz);
    }
    if (newHm <= y && y < WORLD_H - 1) skyProp.push(x, y + 1, z);
    propagate(world, skyProp, 'sky');

    // --- block light ---
    const blockRemove = [], blockProp = [];
    const oldBl = world.getBlockLight(x, y, z);
    if (oldBl > 0) {
      world.setBlockLight(x, y, z, 0);
      blockRemove.push(x, y, z, oldBl);
      unpropagate(world, blockRemove, 'block', blockProp);
    }
    const em = emissionOf(newId);
    if (em > 0) {
      world.setBlockLight(x, y, z, em);
      blockProp.push(x, y, z);
    }
    for (const [dx, dy, dz] of DIRS) {
      const ny = y + dy;
      if (ny >= 0 && ny < WORLD_H && world.getBlockLight(x + dx, ny, z + dz) > 1) blockProp.push(x + dx, ny, z + dz);
    }
    propagate(world, blockProp, 'block');
  }

  return { lightChunk, onBlockChange, opacityOf, emissionOf };
})();
