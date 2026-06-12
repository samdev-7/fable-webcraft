// Chunk meshing: face culling, smooth lighting (4-sample average), ambient occlusion,
// MC directional face shading (top 1.0, ±z 0.8, ±x 0.6, bottom 0.5).
'use strict';

const Mesher = (() => {
  const AO_CURVE = [0.45, 0.65, 0.85, 1.0];
  const INSET = 1 / 512; // half-texel inset against atlas bleed

  // face: dir, 4 corner positions (unit cube), tangent axes for AO, shade
  const FACES = [
    { dir: [1, 0, 0], c: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], shade: 0.6 },
    { dir: [-1, 0, 0], c: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], shade: 0.6 },
    { dir: [0, 1, 0], c: [[0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0]], shade: 1.0 },
    { dir: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], shade: 0.5 },
    { dir: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], shade: 0.8 },
    { dir: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], shade: 0.8 },
  ];
  // texture u runs along this axis per face, v along that axis (for side faces v = y)
  const FACE_UAXIS = [2, 2, 0, 0, 0, 0];
  const FACE_VAXIS = [1, 1, 2, 2, 1, 1];
  // furnace facing meta (0:-z 1:+x 2:+z 3:-x) -> face index showing the front
  const FACING_TO_FACE = [5, 0, 4, 1];

  function tileFor(id, blk, faceIdx, meta) {
    const tex = blk.tex;
    if (faceIdx === 2) return tex.top;
    if (faceIdx === 3) return tex.bottom;
    if ((id === B.FURNACE || id === B.FURNACE_LIT) && tex.front) {
      return faceIdx === FACING_TO_FACE[meta & 3] ? tex.front : tex.side;
    }
    if (id === B.CRAFTING_TABLE && tex.front) {
      return faceIdx >= 4 ? tex.front : tex.side;
    }
    return tex.side;
  }

  function liquidHeight(id, meta, above) {
    if (above === id) return 1.0;
    if (meta === 0) return 8 / 9;          // source
    if (meta & 8) return 8 / 9;            // falling (treated as full strength)
    return (8 - (meta & 7)) / 9;
  }

  // Build meshes for one chunk. Returns {solid, liquid} raw buffer objects (or null).
  function meshChunk(world, chunk) {
    const cx = chunk.cx, cz = chunk.cz;
    const baseX = cx * 16, baseZ = cz * 16;
    // 3x3 neighborhood cache
    const nbr = new Array(9);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      nbr[(dx + 1) * 3 + (dz + 1)] = world.getChunk(cx + dx, cz + dz) || null;
    }
    const gb = (x, y, z) => { // local coords, range [-16, 31]
      if (y < 0) return B.BEDROCK;
      if (y >= WORLD_H) return B.AIR;
      const c = nbr[((x >> 4) + 1) * 3 + ((z >> 4) + 1)];
      return c ? c.blocks[(y << 8) | ((z & 15) << 4) | (x & 15)] : B.AIR;
    };
    const gm = (x, y, z) => {
      if (y < 0 || y >= WORLD_H) return 0;
      const c = nbr[((x >> 4) + 1) * 3 + ((z >> 4) + 1)];
      return c ? c.meta[(y << 8) | ((z & 15) << 4) | (x & 15)] : 0;
    };
    const gs = (x, y, z) => {
      if (y >= WORLD_H) return 15;
      if (y < 0) return 0;
      const c = nbr[((x >> 4) + 1) * 3 + ((z >> 4) + 1)];
      return c ? c.sky[(y << 8) | ((z & 15) << 4) | (x & 15)] : 15;
    };
    const gl = (x, y, z) => {
      if (y < 0 || y >= WORLD_H) return 0;
      const c = nbr[((x >> 4) + 1) * 3 + ((z >> 4) + 1)];
      return c ? c.light[(y << 8) | ((z & 15) << 4) | (x & 15)] : 0;
    };
    const opaqueAt = (x, y, z) => {
      const b = Blocks[gb(x, y, z)];
      return b ? b.opaque : false;
    };

    const solid = { pos: [], uv: [], light: [], index: [] };
    const liquid = { pos: [], uv: [], light: [], anim: [], index: [] };

    // corner smooth light + AO. npos = cell the face looks into; s1/s2 = tangent dirs
    function cornerLight(nx, ny, nz, a1x, a1y, a1z, a2x, a2y, a2z) {
      const s1Op = opaqueAt(nx + a1x, ny + a1y, nz + a1z);
      const s2Op = opaqueAt(nx + a2x, ny + a2y, nz + a2z);
      const cOp = opaqueAt(nx + a1x + a2x, ny + a1y + a2y, nz + a1z + a2z);
      let ao;
      if (s1Op && s2Op) ao = 0;
      else ao = 3 - ((s1Op ? 1 : 0) + (s2Op ? 1 : 0) + (cOp ? 1 : 0));
      // average light over transparent cells of the 2x2 sample
      let sSum = 0, bSum = 0, cnt = 0;
      const cells = [[nx, ny, nz], [nx + a1x, ny + a1y, nz + a1z], [nx + a2x, ny + a2y, nz + a2z]];
      if (!(s1Op && s2Op)) cells.push([nx + a1x + a2x, ny + a1y + a2y, nz + a1z + a2z]);
      for (const [px, py, pz] of cells) {
        if (!opaqueAt(px, py, pz)) { sSum += gs(px, py, pz); bSum += gl(px, py, pz); cnt++; }
      }
      if (cnt === 0) { sSum = gs(nx, ny, nz); bSum = gl(nx, ny, nz); cnt = 1; }
      return [sSum / cnt / 15, bSum / cnt / 15, AO_CURVE[ao]];
    }

    function pushQuad(buf, verts, uvs, lights, anim) {
      const vi = buf.pos.length / 3;
      for (let i = 0; i < 4; i++) {
        buf.pos.push(verts[i][0], verts[i][1], verts[i][2]);
        buf.uv.push(uvs[i][0], uvs[i][1]);
        buf.light.push(lights[i][0], lights[i][1], lights[i][2]);
        if (anim) buf.anim.push(anim[0], anim[1]);
      }
      // anisotropy flip
      if (lights[0][2] + lights[2][2] >= lights[1][2] + lights[3][2]) {
        buf.index.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
      } else {
        buf.index.push(vi + 1, vi + 2, vi + 3, vi + 1, vi + 3, vi);
      }
    }

    function tileUV(tile, uu, vv) {
      // tile = [tx, ty]; uu/vv in [0,1] within tile; atlas v is flipped (ty 0 = top row)
      const u = (tile[0] + MCUtil.clamp(uu, 0, 1)) / 16;
      const v = 1 - (tile[1] + 1 - MCUtil.clamp(vv, 0, 1)) / 16;
      return [
        MCUtil.clamp(u, tile[0] / 16 + INSET, (tile[0] + 1) / 16 - INSET),
        MCUtil.clamp(v, 1 - (tile[1] + 1) / 16 + INSET, 1 - tile[1] / 16 - INSET),
      ];
    }

    function emitCubeFace(buf, x, y, z, faceIdx, tile, inset, hTop, anim) {
      const f = FACES[faceIdx];
      const nx = x + f.dir[0], ny = y + f.dir[1], nz = z + f.dir[2];
      // tangent axes for AO from face definition
      const uA = FACE_UAXIS[faceIdx], vA = FACE_VAXIS[faceIdx];
      const verts = [], uvs = [], lights = [];
      for (let i = 0; i < 4; i++) {
        const c = f.c[i];
        let px = c[0], py = c[1], pz = c[2];
        if (inset) { // cactus: pull side faces in by 1/16
          if (faceIdx < 2) px = px === 1 ? 1 - 1 / 16 : 1 / 16;
          if (faceIdx >= 4) pz = pz === 1 ? 1 - 1 / 16 : 1 / 16;
        }
        if (hTop !== undefined && py === 1) py = hTop; // liquid surface height
        verts.push([x - baseX + px, y + py, z - baseZ + pz]);
        const uu = [px, py, pz][uA], vv = [px, py, pz][vA];
        uvs.push(tileUV(tile, uu, faceIdx === 2 || faceIdx === 3 ? vv : vv));
        // AO tangent signs from corner coords
        const s1 = c[uA] === 1 ? 1 : -1, s2 = c[vA] === 1 ? 1 : -1;
        const a1 = [0, 0, 0], a2 = [0, 0, 0];
        a1[uA] = s1; a2[vA] = s2;
        const L = cornerLight(nx, ny, nz, a1[0], a1[1], a1[2], a2[0], a2[1], a2[2]);
        lights.push([L[0], L[1], L[2] * f.shade]);
      }
      pushQuad(buf, verts, uvs, lights, anim);
    }

    function emitCross(buf, x, y, z, tile) {
      const ox = (MCUtil.hash3(1234, x, 0, z) - 0.5) * 0.4;
      const oz = (MCUtil.hash3(4321, x, 0, z) - 0.5) * 0.4;
      const sky = gs(x, y, z) / 15, bl = gl(x, y, z) / 15;
      const L = [sky, bl, 1.0];
      const lo = 0.146, hi = 0.854;
      const quads = [
        [[lo, 0, lo], [hi, 0, hi], [hi, 1, hi], [lo, 1, lo]],
        [[hi, 0, lo], [lo, 0, hi], [lo, 1, hi], [hi, 1, lo]],
      ];
      for (const q of quads) {
        for (const rev of [false, true]) {
          const verts = [], uvs = [], lights = [];
          const order = rev ? [3, 2, 1, 0] : [0, 1, 2, 3];
          for (const i of order) {
            const p = q[i];
            verts.push([x - baseX + p[0] + ox, y + p[1], z - baseZ + p[2] + oz]);
            uvs.push(tileUV(tile, (i === 0 || i === 3) ? 0 : 1, p[1]));
            lights.push(L);
          }
          pushQuad(buf, verts, uvs, lights, null);
        }
      }
    }

    function emitTorch(buf, x, y, z, tile) {
      const sky = gs(x, y, z) / 15, bl = gl(x, y, z) / 15;
      const L = [sky, Math.max(bl, 14 / 15), 1.0];
      const x0 = 7 / 16, x1 = 9 / 16, h = 10 / 16;
      const lx = x - baseX, lz = z - baseZ;
      // 4 sides
      const sides = [
        [[lx + x0, y, lz + x0], [lx + x1, y, lz + x0], [lx + x1, y + h, lz + x0], [lx + x0, y + h, lz + x0]],
        [[lx + x1, y, lz + x1], [lx + x0, y, lz + x1], [lx + x0, y + h, lz + x1], [lx + x1, y + h, lz + x1]],
        [[lx + x0, y, lz + x1], [lx + x0, y, lz + x0], [lx + x0, y + h, lz + x0], [lx + x0, y + h, lz + x1]],
        [[lx + x1, y, lz + x0], [lx + x1, y, lz + x1], [lx + x1, y + h, lz + x1], [lx + x1, y + h, lz + x0]],
      ];
      for (const s of sides) {
        const verts = [], uvs = [], lights = [];
        for (let i = 0; i < 4; i++) {
          verts.push(s[i]);
          uvs.push(tileUV(tile, (i === 0 || i === 3) ? 6 / 16 : 10 / 16, i < 2 ? 0 : 10 / 16));
          lights.push(L);
        }
        pushQuad(buf, verts, uvs, lights, null);
        // double-sided
        pushQuad(buf, [verts[3], verts[2], verts[1], verts[0]], [uvs[3], uvs[2], uvs[1], uvs[0]], lights, null);
      }
      // top
      const verts = [
        [lx + x0, y + h, lz + x1], [lx + x1, y + h, lz + x1], [lx + x1, y + h, lz + x0], [lx + x0, y + h, lz + x0],
      ];
      const uvs = [
        tileUV(tile, 6 / 16, 8 / 16), tileUV(tile, 8 / 16, 8 / 16), tileUV(tile, 8 / 16, 10 / 16), tileUV(tile, 6 / 16, 10 / 16),
      ];
      pushQuad(buf, verts, uvs, [L, L, L, L], null);
    }

    for (let y = 0; y < WORLD_H; y++) {
      for (let lz = 0; lz < CHUNK; lz++) {
        for (let lx = 0; lx < CHUNK; lx++) {
          const id = chunk.blocks[(y << 8) | (lz << 4) | lx];
          if (id === B.AIR) continue;
          const blk = Blocks[id];
          const x = baseX + lx, z = baseZ + lz;
          const rt = blk.renderType;

          if (rt === 'cross') { emitCross(solid, x, y, z, blk.tex.side); continue; }
          if (rt === 'torch') { emitTorch(solid, x, y, z, blk.tex.side); continue; }

          if (rt === 'liquid') {
            const meta = chunk.meta[(y << 8) | (lz << 4) | lx];
            const above = gb(x, y + 1, z);
            const h = liquidHeight(id, meta, above);
            const isWater = id === B.WATER;
            const anim = [1, isWater ? 0.8 : 1.0];
            for (let fi = 0; fi < 6; fi++) {
              const f = FACES[fi];
              const nid = gb(x + f.dir[0], y + f.dir[1], z + f.dir[2]);
              if (nid === id) continue;                    // same liquid culls
              const nblk = Blocks[nid];
              if (nblk && nblk.opaque) continue;
              if (fi !== 2 && nid === B.ICE) continue;     // ice caps water sides
              // top + side faces clip to the surface height
              emitCubeFace(liquid, x, y, z, fi, blk.tex.side, false, fi === 3 ? undefined : h, anim);
            }
            continue;
          }

          // cube-ish (cube, leaves, cactus, ice)
          const isIce = id === B.ICE;
          const buf = isIce ? liquid : solid;
          const anim = isIce ? [0, 0.8] : null;
          const meta = chunk.meta[(y << 8) | (lz << 4) | lx];
          for (let fi = 0; fi < 6; fi++) {
            const f = FACES[fi];
            const nid = gb(x + f.dir[0], y + f.dir[1], z + f.dir[2]);
            const nblk = Blocks[nid];
            if (nblk && nblk.opaque) continue;
            if (nid === id && blk.cullsSame) continue;
            if (rt === 'cactus' && (fi === 2 || fi === 3) && nid === B.CACTUS) continue;
            emitCubeFace(buf, x, y, z, fi, tileFor(id, blk, fi, meta), rt === 'cactus' && fi < 2 || rt === 'cactus' && fi >= 4, undefined, anim);
          }
        }
      }
    }

    return {
      solid: solid.pos.length ? solid : null,
      liquid: liquid.pos.length ? liquid : null,
    };
  }

  // Standalone unit-cube geometry for an item/falling-block entity or held block.
  function buildBlockGeometry(id, scale = 1) {
    const blk = Blocks[id];
    const pos = [], uv = [], light = [], index = [];
    const tiles = [blk.tex.side, blk.tex.side, blk.tex.top, blk.tex.bottom, blk.tex.front || blk.tex.side, blk.tex.side];
    for (let fi = 0; fi < 6; fi++) {
      const f = FACES[fi];
      const vi = pos.length / 3;
      const tile = tiles[fi];
      for (let i = 0; i < 4; i++) {
        const c = f.c[i];
        pos.push((c[0] - 0.5) * scale, (c[1] - 0.5) * scale, (c[2] - 0.5) * scale);
        const uA = FACE_UAXIS[fi], vA = FACE_VAXIS[fi];
        const uu = c[uA], vv = c[vA];
        const u = (tile[0] + MCUtil.clamp(uu, 0.001, 0.999)) / 16;
        const v = 1 - (tile[1] + 1 - MCUtil.clamp(vv, 0.001, 0.999)) / 16;
        uv.push(u, v);
        light.push(1, 0, f.shade);
      }
      index.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(light, 3));
    g.setIndex(index);
    g.computeBoundingSphere();
    return g;
  }

  // Flat quad geometry showing an item sprite (for dropped tools/items)
  function buildSpriteGeometry() {
    const g = new THREE.BufferGeometry();
    const pos = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
    const uv = [0, 0, 1, 0, 1, 1, 0, 1];
    const light = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1];
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(light, 3));
    g.setIndex([0, 1, 2, 0, 2, 3, 2, 1, 0, 3, 2, 0]);
    g.computeBoundingSphere();
    return g;
  }

  return { meshChunk, buildBlockGeometry, buildSpriteGeometry };
})();
