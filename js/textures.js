// Procedural 16x16 pixel-art texture atlas + item sprites (canvas-generated, deterministic).
'use strict';

const Textures = (() => {
  const TILE = 16, ATLAS_TILES = 16;
  const tiles = {};            // name -> [tx, ty]
  let atlasCanvas = null;
  const itemCanvasCache = {};

  function hex(c) {
    const n = parseInt(c.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Small tile painter over ImageData
  class Tile {
    constructor() { this.d = new Uint8ClampedArray(TILE * TILE * 4); }
    set(x, y, color, a = 255) {
      if (x < 0 || y < 0 || x >= TILE || y >= TILE) return;
      const [r, g, b] = typeof color === 'string' ? hex(color) : color;
      const i = (y * TILE + x) * 4;
      this.d[i] = r; this.d[i + 1] = g; this.d[i + 2] = b; this.d[i + 3] = a;
    }
    get(x, y) {
      const i = ((y & 15) * TILE + (x & 15)) * 4;
      return [this.d[i], this.d[i + 1], this.d[i + 2], this.d[i + 3]];
    }
    fill(color) { for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) this.set(x, y, color); }
    shade(x, y, f) { // multiply existing pixel
      const i = (y * TILE + x) * 4;
      this.d[i] *= f; this.d[i + 1] *= f; this.d[i + 2] *= f;
    }
  }

  // Tileable value noise in [0,1): lattice wraps so textures tile seamlessly
  function vnoise(seed, x, y, cells) {
    const cs = TILE / cells;
    const gx = x / cs, gy = y / cs;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const v = (i, j) => MCUtil.hash2(seed, ((i % cells) + cells) % cells, ((j % cells) + cells) % cells);
    return MCUtil.lerp(
      MCUtil.lerp(v(x0, y0), v(x0 + 1, y0), sx),
      MCUtil.lerp(v(x0, y0 + 1), v(x0 + 1, y0 + 1), sx), sy);
  }

  // Blotchy fill: pick from palette using smoothed noise + per-pixel jitter (MC-style speckle)
  function blotch(t, seed, palette, cells = 4, jitter = 0.35) {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      let v = vnoise(seed, x, y, cells) * (1 - jitter) + MCUtil.hash2(seed + 7, x, y) * jitter;
      const idx = Math.min(palette.length - 1, Math.floor(v * palette.length));
      t.set(x, y, palette[idx]);
    }
  }

  function speckle(t, seed, base, spots, prob) {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const r = MCUtil.hash2(seed, x, y);
      t.set(x, y, r < prob ? spots[Math.floor(MCUtil.hash2(seed + 1, x, y) * spots.length)] : base[Math.floor(r * 31) % base.length]);
    }
  }

  // Ore: stone base + small plus-shaped clusters of ore color
  function ore(t, seed, colors) {
    blotch(t, 10, ['#6e6e6e', '#787878', '#828282', '#8c8c8c'], 4);
    const rng = MCUtil.mulberry32(seed);
    const n = 5;
    for (let i = 0; i < n; i++) {
      const cx = 2 + Math.floor(rng() * 12), cy = 2 + Math.floor(rng() * 12);
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1], [-1, 0], [0, -1], [2, 0], [0, 2]];
      const cnt = 4 + Math.floor(rng() * 4);
      for (let k = 0; k < cnt; k++) {
        const [dx, dy] = pts[k];
        t.set(cx + dx, cy + dy, colors[Math.floor(rng() * colors.length)]);
      }
    }
  }

  function drawMap(t, rows, palette, alphaBg = true) {
    if (!alphaBg) t.fill('#000000');
    for (let y = 0; y < rows.length && y < TILE; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length && x < TILE; x++) {
        const ch = row[x];
        if (ch !== '.' && palette[ch]) t.set(x, y, palette[ch]);
      }
    }
  }

  // ---------- tile generators ----------
  const GEN = {};
  const STONE_PAL = ['#6e6e6e', '#787878', '#828282', '#8c8c8c'];
  const DIRT_PAL = ['#6b4a33', '#79553a', '#866043', '#92684a'];
  const GRASS_PAL = ['#509328', '#5fa730', '#6cb33b', '#7cc24a'];
  const PLANK_PAL = ['#8f7140', '#977846', '#a2824e', '#aa8a55'];

  GEN.stone = t => blotch(t, 10, STONE_PAL, 4);
  GEN.dirt = t => blotch(t, 20, DIRT_PAL, 5, 0.55);
  GEN.grass_top = t => blotch(t, 30, GRASS_PAL, 5, 0.5);
  GEN.grass_side = t => {
    blotch(t, 20, DIRT_PAL, 5, 0.55);
    for (let x = 0; x < TILE; x++) {
      const depth = 2 + Math.floor(MCUtil.hash2(31, x, 0) * 3); // jagged grass overhang
      for (let y = 0; y < depth; y++) {
        t.set(x, y, GRASS_PAL[Math.floor(MCUtil.hash2(32, x, y) * GRASS_PAL.length)]);
      }
    }
  };
  GEN.grass_snow_side = t => {
    blotch(t, 20, DIRT_PAL, 5, 0.55);
    for (let x = 0; x < TILE; x++) {
      const depth = 2 + Math.floor(MCUtil.hash2(33, x, 0) * 3);
      for (let y = 0; y < depth; y++) t.set(x, y, ['#eef6f6', '#f4fafa', '#fcffff'][Math.floor(MCUtil.hash2(34, x, y) * 3)]);
    }
  };
  GEN.cobble = t => {
    // voronoi pebbles with dark seams
    const rng = MCUtil.mulberry32(40);
    const pts = [];
    for (let i = 0; i < 7; i++) pts.push([rng() * TILE, rng() * TILE, 0.75 + rng() * 0.45]);
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      let d1 = 1e9, d2 = 1e9, shade = 1;
      for (const [px, py, s] of pts) {
        // wrapped distance for tiling
        let dx = Math.abs(x - px), dy = Math.abs(y - py);
        dx = Math.min(dx, TILE - dx); dy = Math.min(dy, TILE - dy);
        const d = dx * dx + dy * dy;
        if (d < d1) { d2 = d1; d1 = d; shade = s; } else if (d < d2) d2 = d;
      }
      const edge = Math.sqrt(d2) - Math.sqrt(d1);
      let v = 110 * shade + MCUtil.hash2(41, x, y) * 24 - 12;
      if (edge < 1.1) v *= 0.55;
      v = MCUtil.clamp(v, 30, 170);
      t.set(x, y, [v, v, v]);
    }
  };
  GEN.planks = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const board = y >> 2;
      let c = PLANK_PAL[(Math.floor(MCUtil.hash2(50, x, y) * 2) + board) % PLANK_PAL.length];
      if ((y & 3) === 3) c = '#6b5430';                       // horizontal seam
      const joint = (board % 2 === 0) ? 11 : 3;               // staggered vertical joints
      if (x === joint && (y & 3) !== 3) c = '#6b5430';
      t.set(x, y, c);
      if (MCUtil.hash2(51, x, y) < 0.12 && (y & 3) !== 3) t.shade(x, y, 0.88); // grain
    }
  };
  GEN.bedrock = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const v = vnoise(60, x, y, 5) * 0.65 + MCUtil.hash2(61, x, y) * 0.35;
      const pal = ['#191919', '#2e2e2e', '#494949', '#5f5f5f', '#757575'];
      t.set(x, y, pal[Math.min(4, Math.floor(v * 5))]);
    }
  };
  GEN.sand = t => blotch(t, 70, ['#cfc593', '#d6cc9c', '#dcd3a4', '#e2d9ab'], 5, 0.5);
  GEN.gravel = t => blotch(t, 80, ['#6f6b66', '#7d756c', '#84807b', '#9a948e', '#a89f96'], 6, 0.6);
  GEN.log_oak = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const streak = vnoise(90, x * 3, y, 8); // vertical bark streaks
      const pal = ['#4a3a28', '#54432f', '#5d4a35', '#67523b'];
      t.set(x, y, pal[Math.min(3, Math.floor(streak * 4))]);
    }
  };
  GEN.log_oak_top = t => {
    blotch(t, 91, ['#54432f', '#5d4a35'], 4);
    for (let y = 2; y < 14; y++) for (let x = 2; x < 14; x++) {
      const d = Math.max(Math.abs(x - 7.5), Math.abs(y - 7.5));
      const ring = Math.floor(d);
      t.set(x, y, (ring % 2 === 0) ? '#b39b67' : '#9a7d4d');
    }
  };
  GEN.log_birch = t => {
    blotch(t, 92, ['#cfcabd', '#d7d3c8', '#e0dcd2'], 4, 0.4);
    const rng = MCUtil.mulberry32(93);
    for (let i = 0; i < 9; i++) {
      const x = Math.floor(rng() * 14), y = Math.floor(rng() * 16), w = 1 + Math.floor(rng() * 3);
      for (let k = 0; k < w; k++) t.set(x + k, y, '#3a3a35');
    }
  };
  GEN.log_spruce = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const streak = vnoise(94, x * 3, y, 8);
      const pal = ['#33271a', '#3f3220', '#4a3a25', '#553f2a'];
      t.set(x, y, pal[Math.min(3, Math.floor(streak * 4))]);
    }
  };
  function leavesGen(seed, pal) {
    return t => {
      for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
        if (MCUtil.hash2(seed, x, y) < 0.18) { t.set(x, y, [0, 0, 0], 0); continue; } // holes
        const v = vnoise(seed + 1, x, y, 5) * 0.5 + MCUtil.hash2(seed + 2, x, y) * 0.5;
        t.set(x, y, pal[Math.min(pal.length - 1, Math.floor(v * pal.length))]);
      }
    };
  }
  GEN.leaves_oak = leavesGen(100, ['#365a13', '#406419', '#48721c', '#4f7d21', '#578a26']);
  GEN.leaves_birch = leavesGen(103, ['#547538', '#5f8340', '#6a8f47', '#73994f']);
  GEN.leaves_spruce = leavesGen(106, ['#27422a', '#2f4d31', '#39593a', '#446844']);
  GEN.gold_ore = t => ore(t, 110, ['#fcee4b', '#e8d33a', '#fff98e']);
  GEN.iron_ore = t => ore(t, 111, ['#d8af93', '#c89878', '#e8c3a8']);
  GEN.coal_ore = t => ore(t, 112, ['#272727', '#373737', '#1c1c1c']);
  GEN.diamond_ore = t => ore(t, 113, ['#5decf5', '#3fc8d6', '#9ff5fa']);
  GEN.redstone_ore = t => ore(t, 114, ['#aa0404', '#d40b0b', '#ff3c3c']);
  GEN.obsidian = t => blotch(t, 120, ['#0c0a18', '#120e24', '#1a1430', '#241c40', '#312752'], 4, 0.3);
  GEN.glass = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) t.set(x, y, [255, 255, 255], 0);
    for (let i = 0; i < TILE; i++) {
      t.set(i, 0, '#cfe4ea'); t.set(i, 15, '#cfe4ea'); t.set(0, i, '#cfe4ea'); t.set(15, i, '#cfe4ea');
    }
    for (let k = 0; k < 5; k++) { t.set(2 + k, 7 - k, '#e8f5f8'); t.set(3 + k, 7 - k, '#e8f5f8'); } // streak
  };
  GEN.sandstone_top = t => blotch(t, 130, ['#d2c697', '#d8cda0', '#dbd1a6'], 4, 0.3);
  GEN.sandstone_side = t => {
    blotch(t, 131, ['#d2c697', '#d8cda0', '#dbd1a6'], 4, 0.3);
    for (let x = 0; x < TILE; x++) {
      t.set(x, 0, '#dbd1a6'); t.set(x, 1, '#dbd1a6');
      if (MCUtil.hash2(132, x, 0) < 0.5) t.set(x, 7, '#bfb284');
      if (MCUtil.hash2(132, x, 1) < 0.5) t.set(x, 10, '#bfb284');
      t.set(x, 14, '#c8bc8d'); t.set(x, 15, '#c8bc8d');
    }
  };
  GEN.sandstone_bottom = t => blotch(t, 133, ['#c8bc8d', '#cfc593'], 4, 0.3);
  GEN.snow = t => blotch(t, 140, ['#eef6f6', '#f4fafa', '#fcffff'], 4, 0.3);
  GEN.ice = t => blotch(t, 141, ['#73a3f5', '#7dadff', '#88b5ff', '#93bdff'], 4, 0.25);
  GEN.cactus_side = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      let c = ['#4f7022', '#587c27', '#5f8629'][Math.floor(MCUtil.hash2(150, x, y) * 3)];
      if (x % 4 === 1) c = '#3d5c17';                          // ribs
      t.set(x, y, c);
    }
    for (let i = 0; i < 6; i++) t.set(3 + ((i * 5) % 11), (i * 7) % 16, '#dce8c0'); // spines
  };
  GEN.cactus_top = t => {
    blotch(t, 151, ['#587c27', '#5f8629'], 4, 0.3);
    for (let i = 2; i < 14; i++) { t.set(i, 7, '#3d5c17'); t.set(7, i, '#3d5c17'); }
  };
  GEN.cactus_bottom = t => blotch(t, 152, ['#4f7022', '#587c27'], 4, 0.3);
  GEN.tall_grass = t => {
    const rng = MCUtil.mulberry32(160);
    for (let i = 0; i < 9; i++) {
      const x = 1 + Math.floor(rng() * 14);
      const h = 5 + Math.floor(rng() * 9);
      const lean = rng() < 0.5 ? -1 : 1;
      for (let k = 0; k < h; k++) {
        const yy = 15 - k;
        const xx = x + (k > h * 0.6 ? lean : 0);
        t.set(xx, yy, GRASS_PAL[Math.floor(rng() * GRASS_PAL.length)]);
      }
    }
  };
  GEN.dandelion = t => drawMap(t, [
    '................', '................', '......yy........', '.....yYYy.......',
    '.....yYYy.......', '......yy........', '.......g........', '.......g........',
    '......gg........', '.......g........', '.......g........', '......gG........',
    '.......g........', '......gg........', '................', '................',
  ], { y: '#d6b815', Y: '#ffec4f', g: '#3e6420', G: '#4f7d2a' });
  GEN.poppy = t => drawMap(t, [
    '................', '......rr........', '.....rRRr.......', '.....RRdR.......',
    '.....rRRr.......', '......rr........', '.......g........', '.......g........',
    '......gg........', '.......g........', '.......g........', '......gG........',
    '.......g........', '......gg........', '................', '................',
  ], { r: '#8a0c0c', R: '#d10f0f', d: '#1a1a1a', g: '#3e6420', G: '#4f7d2a' });
  GEN.dead_bush = t => drawMap(t, [
    '................', '................', '..b.....b.......', '...b...b....b...',
    '....b.b....b....', '..b..bb...b.....', '...b.Bb..b......', '....bBBbb.......',
    '......BB........', '......B.........', '......B.........', '......B.........',
    '.....BB.........', '................', '................', '................',
  ], { b: '#6b4d2c', B: '#7a5b35' });
  GEN.sapling = t => drawMap(t, [
    '................', '......LL........', '.....LLLL.......', '....LLLLLL......',
    '....LLlLLL......', '.....LLLL.......', '......LL........', '.......t........',
    '.......t........', '......tt........', '.......t........', '.......t........',
    '......tt........', '................', '................', '................',
  ], { L: '#48721c', l: '#578a26', t: '#6b5430' });
  GEN.torch = t => drawMap(t, [
    '................', '................', '................', '................',
    '................', '......ww........', '......YY........', '......YO........',
    '......ss........', '......sS........', '......sS........', '......sS........',
    '......sS........', '......sS........', '......sS........', '................',
  ], { w: '#fff4c1', Y: '#ffd962', O: '#f0a010', s: '#6b5430', S: '#8a6d3b' });
  GEN.ct_top = t => {
    GEN.planks(t);
    for (let i = 0; i < TILE; i++) { // frame + grid
      t.set(i, 0, '#6b5430'); t.set(i, 15, '#6b5430'); t.set(0, i, '#6b5430'); t.set(15, i, '#6b5430');
    }
    for (let i = 2; i < 14; i++) { t.set(i, 7, '#5c4628'); t.set(7, i, '#5c4628'); t.set(i, 8, '#5c4628'); t.set(8, i, '#5c4628'); }
  };
  GEN.ct_side = t => {
    GEN.planks(t);
    for (let y = 3; y < 9; y++) for (let x = 3; x < 13; x++) t.set(x, y, '#7a623a');
    drawMap(t, [
      '................', '................', '................', '................',
      '....gg...ss.....', '....gg..ss......', '....gg.ss.......', '................',
    ], { g: '#9a9a9a', s: '#5c4628' });
  };
  GEN.ct_front = t => {
    GEN.planks(t);
    for (let y = 3; y < 9; y++) for (let x = 3; x < 13; x++) t.set(x, y, '#7a623a');
    drawMap(t, [
      '................', '................', '................', '....hh..........',
      '....hh.dd.......', '.......dd.......', '....ss..........', '....ss..........',
    ], { h: '#8c8c8c', d: '#4a3a28', s: '#9a7d4d' });
  };
  GEN.furnace_top = t => blotch(t, 170, ['#767676', '#7e7e7e', '#868686'], 4, 0.3);
  GEN.furnace_side = t => {
    blotch(t, 171, ['#7a7a7a', '#828282', '#8c8c8c'], 3, 0.25);
    for (let i = 0; i < TILE; i++) { t.set(i, 0, '#969696'); t.set(i, 15, '#5a5a5a'); t.set(0, i, '#6a6a6a'); t.set(15, i, '#6a6a6a'); }
  };
  GEN.furnace_front = t => {
    GEN.furnace_side(t);
    for (let y = 8; y < 14; y++) for (let x = 4; x < 12; x++) t.set(x, y, '#1d1d1d');
  };
  GEN.furnace_front_lit = t => {
    GEN.furnace_side(t);
    for (let y = 8; y < 14; y++) for (let x = 4; x < 12; x++) {
      const f = MCUtil.hash2(172, x, y);
      t.set(x, y, f < 0.3 ? '#fcd64a' : f < 0.6 ? '#f0820f' : '#c33e0c');
    }
    for (let x = 4; x < 12; x++) t.set(x, 8, '#1d1d1d');
  };
  GEN.stone_bricks = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const row = y >> 3;
      const xoff = row % 2 === 0 ? 0 : 4;
      const bx = ((x + xoff) >> 3);
      let v = 105 + MCUtil.hash3(180, bx, row, 0) * 30 + MCUtil.hash2(181, x, y) * 18;
      if ((y & 7) === 7 || ((x + xoff) & 7) === 7) v = 62;     // mortar
      t.set(x, y, [v, v, v]);
    }
  };
  GEN.water0 = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const w = vnoise(190, x, y + 0, 4);
      const pal = ['#1f40c8', '#2447d6', '#2a4fdd', '#3c63e8'];
      t.set(x, y, pal[Math.min(3, Math.floor(w * 4))], 220);
    }
  };
  GEN.water1 = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const w = vnoise(190, x + 2, y + 1, 4);
      const pal = ['#1f40c8', '#2447d6', '#2a4fdd', '#3c63e8'];
      t.set(x, y, pal[Math.min(3, Math.floor(w * 4))], 220);
    }
  };
  GEN.lava0 = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const w = vnoise(195, x, y, 4) * 0.7 + MCUtil.hash2(196, x, y) * 0.3;
      const pal = ['#863c10', '#c33e0c', '#e06010', '#f0a010', '#fcd64a'];
      t.set(x, y, pal[Math.min(4, Math.floor(w * 5))]);
    }
  };
  GEN.lava1 = t => {
    for (let y = 0; y < TILE; y++) for (let x = 0; x < TILE; x++) {
      const w = vnoise(195, x + 3, y + 2, 4) * 0.7 + MCUtil.hash2(197, x, y) * 0.3;
      const pal = ['#863c10', '#c33e0c', '#e06010', '#f0a010', '#fcd64a'];
      t.set(x, y, pal[Math.min(4, Math.floor(w * 5))]);
    }
  };
  for (let s = 0; s < 10; s++) {
    GEN['crack' + s] = (t => {
      const stage = s;
      return tt => {
        const rng = MCUtil.mulberry32(900 + stage);
        const lines = 2 + stage;
        for (let i = 0; i < lines; i++) {
          let x = 4 + Math.floor(rng() * 8), y = 4 + Math.floor(rng() * 8);
          const len = 4 + stage + Math.floor(rng() * 4);
          for (let k = 0; k < len; k++) {
            tt.set(x, y, [20, 20, 20], 150 + stage * 8);
            x += Math.floor(rng() * 3) - 1; y += Math.floor(rng() * 3) - 1;
            x = MCUtil.clamp(x, 0, 15); y = MCUtil.clamp(y, 0, 15);
          }
        }
        // pits grow with stage
        for (let k = 0; k < stage * 4; k++) {
          tt.set(Math.floor(rng() * 16), Math.floor(rng() * 16), [25, 25, 25], 170);
        }
      };
    })(s);
  }

  const TILE_ORDER = [
    'stone', 'dirt', 'grass_top', 'grass_side', 'cobble', 'planks', 'bedrock', 'sand',
    'gravel', 'log_oak', 'log_oak_top', 'log_birch', 'log_spruce', 'leaves_oak', 'leaves_birch', 'leaves_spruce',
    'gold_ore', 'iron_ore', 'coal_ore', 'diamond_ore', 'redstone_ore', 'obsidian', 'glass', 'sandstone_top',
    'sandstone_side', 'sandstone_bottom', 'snow', 'grass_snow_side', 'ice', 'cactus_side', 'cactus_top', 'cactus_bottom',
    'tall_grass', 'dandelion', 'poppy', 'dead_bush', 'sapling', 'torch', 'ct_top', 'ct_side',
    'ct_front', 'furnace_top', 'furnace_side', 'furnace_front', 'furnace_front_lit', 'stone_bricks', 'water0', 'water1',
    'lava0', 'lava1',
    'crack0', 'crack1', 'crack2', 'crack3', 'crack4', 'crack5', 'crack6', 'crack7', 'crack8', 'crack9',
  ];

  function buildAtlas() {
    atlasCanvas = document.createElement('canvas');
    atlasCanvas.width = atlasCanvas.height = TILE * ATLAS_TILES;
    const ctx = atlasCanvas.getContext('2d');
    TILE_ORDER.forEach((name, i) => {
      const tx = i % ATLAS_TILES, ty = Math.floor(i / ATLAS_TILES);
      tiles[name] = [tx, ty];
      const t = new Tile();
      GEN[name](t);
      ctx.putImageData(new ImageData(t.d, TILE, TILE), tx * TILE, ty * TILE);
    });
  }

  // Per-face tile assignment for blocks: {top, bottom, side, front?}
  function assignBlockTextures() {
    const T = n => tiles[n];
    const set = (id, top, bottom, side, front) => {
      Blocks[id].tex = { top: T(top), bottom: T(bottom), side: T(side), front: front ? T(front) : null };
    };
    set(B.STONE, 'stone', 'stone', 'stone');
    set(B.GRASS, 'grass_top', 'dirt', 'grass_side');
    set(B.DIRT, 'dirt', 'dirt', 'dirt');
    set(B.COBBLESTONE, 'cobble', 'cobble', 'cobble');
    set(B.PLANKS, 'planks', 'planks', 'planks');
    set(B.SAPLING, 'sapling', 'sapling', 'sapling');
    set(B.BEDROCK, 'bedrock', 'bedrock', 'bedrock');
    set(B.WATER, 'water0', 'water0', 'water0');
    set(B.LAVA, 'lava0', 'lava0', 'lava0');
    set(B.SAND, 'sand', 'sand', 'sand');
    set(B.GRAVEL, 'gravel', 'gravel', 'gravel');
    set(B.GOLD_ORE, 'gold_ore', 'gold_ore', 'gold_ore');
    set(B.IRON_ORE, 'iron_ore', 'iron_ore', 'iron_ore');
    set(B.COAL_ORE, 'coal_ore', 'coal_ore', 'coal_ore');
    set(B.LOG_OAK, 'log_oak_top', 'log_oak_top', 'log_oak');
    set(B.LEAVES_OAK, 'leaves_oak', 'leaves_oak', 'leaves_oak');
    set(B.GLASS, 'glass', 'glass', 'glass');
    set(B.SANDSTONE, 'sandstone_top', 'sandstone_bottom', 'sandstone_side');
    set(B.DIAMOND_ORE, 'diamond_ore', 'diamond_ore', 'diamond_ore');
    set(B.REDSTONE_ORE, 'redstone_ore', 'redstone_ore', 'redstone_ore');
    set(B.OBSIDIAN, 'obsidian', 'obsidian', 'obsidian');
    set(B.TORCH, 'torch', 'torch', 'torch');
    set(B.CRAFTING_TABLE, 'ct_top', 'planks', 'ct_side', 'ct_front');
    set(B.FURNACE, 'furnace_top', 'furnace_top', 'furnace_side', 'furnace_front');
    set(B.FURNACE_LIT, 'furnace_top', 'furnace_top', 'furnace_side', 'furnace_front_lit');
    set(B.TALL_GRASS, 'tall_grass', 'tall_grass', 'tall_grass');
    set(B.DANDELION, 'dandelion', 'dandelion', 'dandelion');
    set(B.POPPY, 'poppy', 'poppy', 'poppy');
    set(B.DEAD_BUSH, 'dead_bush', 'dead_bush', 'dead_bush');
    set(B.CACTUS, 'cactus_top', 'cactus_bottom', 'cactus_side');
    set(B.SNOWY_GRASS, 'snow', 'dirt', 'grass_snow_side');
    set(B.SNOW_BLOCK, 'snow', 'snow', 'snow');
    set(B.LOG_BIRCH, 'log_oak_top', 'log_oak_top', 'log_birch');
    set(B.LEAVES_BIRCH, 'leaves_birch', 'leaves_birch', 'leaves_birch');
    set(B.LOG_SPRUCE, 'log_oak_top', 'log_oak_top', 'log_spruce');
    set(B.LEAVES_SPRUCE, 'leaves_spruce', 'leaves_spruce', 'leaves_spruce');
    set(B.STONE_BRICKS, 'stone_bricks', 'stone_bricks', 'stone_bricks');
    set(B.ICE, 'ice', 'ice', 'ice');
  }

  // ---------- item sprites ----------
  const TOOL_PALETTES = {
    1: { H: '#9c7f4e', h: '#bfa068', d: '#735e39' },     // wood
    2: { H: '#8f8f8f', h: '#adadad', d: '#6b6b6b' },     // stone
    3: { H: '#d8d8d8', h: '#ffffff', d: '#a8a8a8' },     // iron
    4: { H: '#33ebcb', h: '#8cf4e2', d: '#1d9e89' },     // diamond
  };
  const STICK_PAL = { S: '#8b5e33', s: '#5c3d1e' };

  const TOOL_MAPS = {
    pickaxe: [
      '...hHHHHHHd.....',
      '..hHHHHHHHHHd...',
      '.hHHd.....dHHd..',
      '.HHd....s..dHH..',
      '.Hd....sS...dHH.',
      '.d....sS.....dH.',
      '.....sS.......d.',
      '....sS..........',
      '...sS...........',
      '..sS............',
      '.sS.............',
      'sS..............',
      'S...............',
    ],
    axe: [
      '....hHHh........',
      '...hHHHHd.......',
      '...HHdsSd.......',
      '...dH.sS.d......',
      '.....sS.dd......',
      '....sS..........',
      '...sS...........',
      '..sS............',
      '.sS.............',
      'sS..............',
      'S...............',
    ],
    shovel: [
      '.........hHHd...',
      '........hHHHH...',
      '........dHHHH...',
      '.......s.dHd....',
      '......sS..d.....',
      '.....sS.........',
      '....sS..........',
      '...sS...........',
      '..sS............',
      '.sS.............',
      'sS..............',
      'S...............',
    ],
    sword: [
      '............hHd.',
      '...........hHd..',
      '..........hHd...',
      '.........hHd....',
      '........hHd.....',
      '.......hHd......',
      '..s...hHd.......',
      '...s.hHd........',
      '....sHd.........',
      '...sSs..........',
      '..sS.s..........',
      '.sS.............',
      'sS..............',
    ],
  };

  const ITEM_MAPS = {
    [I.STICK]: [['..........Ss....', '.........Ss.....', '........Ss......', '.......Ss.......',
      '......Ss........', '.....Ss.........', '....Ss..........', '...Ss...........'], STICK_PAL, 3],
    [I.COAL]: [['.....ddddd......', '....dDDDDdd.....', '...dDDhDDDdd....', '...dDDDDDDDd....',
      '...dDDDDhDDd....', '....dDDDDDd.....', '.....ddddd......'], { D: '#2b2b2b', d: '#161616', h: '#4f4f4f' }, 4],
    [I.CHARCOAL]: [['.....ddddd......', '....dDDDDdd.....', '...dDDhDDDdd....', '...dDDDDDDDd....',
      '...dDDDDhDDd....', '....dDDDDDd.....', '.....ddddd......'], { D: '#39301f', d: '#211b10', h: '#5c4c30' }, 4],
    [I.IRON_INGOT]: [['....hhhhhhhh....', '...hHHHHHHHHd...', '..hHHHHHHHHHd...', '..dHHHHHHHHdd...',
      '...ddddddddd....'], { H: '#d8d8d8', h: '#f5f5f5', d: '#9a9a9a' }, 6],
    [I.GOLD_INGOT]: [['....hhhhhhhh....', '...hHHHHHHHHd...', '..hHHHHHHHHHd...', '..dHHHHHHHHdd...',
      '...ddddddddd....'], { H: '#f3c821', h: '#fce877', d: '#b8901a' }, 6],
    [I.DIAMOND]: [['.....hHHHh......', '....hHHHHHd.....', '...hHHHHHHHd....', '....dHHHHHd.....',
      '.....dHHHd......', '......dHd.......', '.......d........'], { H: '#5fe8e0', h: '#aef7f1', d: '#2aa39b' }, 4],
    [I.REDSTONE_DUST]: [['......r.........', '....r.R..r......', '...rRrRrRr......', '..rRRRRRRRr.....',
      '.rRRrRRRRRRr....', '..rrRRRrRrr.....'], { r: '#a00a0a', R: '#ff2b2b' }, 7],
    [I.FLINT]: [['....ddd.........', '...dDDdd........', '..dDDDDdd.......', '..dDDhDDDd......',
      '...dDDDDDd......', '....ddDDd.......', '......dd........'], { D: '#3a3c42', d: '#28292d', h: '#54565e' }, 4],
    [I.APPLE]: [['.......s........', '......s.L.......', '....RR.sLL......', '...RRRhRRRR.....',
      '..RRRhRRRRRr....', '..RRRRRRRRRr....', '..RRRRRRRRRr....', '..rRRRRRRRr.....',
      '...rRRRRRr......', '....rr.rr.......'], { R: '#e2240e', r: '#9c1206', h: '#ff7a5a', s: '#5b4226', L: '#3f7d1f' }, 3],
  };

  function makeItemCanvas(id) {
    const c = document.createElement('canvas');
    c.width = c.height = TILE;
    const ctx = c.getContext('2d');
    const t = new Tile();
    const item = Items[id];
    if (item && item.type === 'tool') {
      const pal = Object.assign({}, TOOL_PALETTES[item.tier], STICK_PAL);
      drawMap(t, TOOL_MAPS[item.toolClass], pal);
    } else if (ITEM_MAPS[id]) {
      const [rows, pal, yoff] = ITEM_MAPS[id];
      const shifted = [];
      for (let i = 0; i < yoff; i++) shifted.push('');
      ITEM_MAPS[id][0].forEach(r => shifted.push(r));
      drawMap(t, shifted, pal);
    } else if (Blocks[id]) {
      // cross-render blocks: use their tile directly
      const [tx, ty] = Blocks[id].tex ? Blocks[id].tex.side : tiles.stone;
      const actx = atlasCanvas.getContext('2d');
      const img = actx.getImageData(tx * TILE, ty * TILE, TILE, TILE);
      ctx.putImageData(img, 0, 0);
      return c;
    }
    ctx.putImageData(new ImageData(t.d, TILE, TILE), 0, 0);
    return c;
  }

  function itemCanvas(id) {
    if (!itemCanvasCache[id]) itemCanvasCache[id] = makeItemCanvas(id);
    return itemCanvasCache[id];
  }

  // Draw item icon (block = isometric cube, item = sprite) into a 2d ctx at x,y with size px
  function drawIcon(ctx, id, x, y, px) {
    ctx.imageSmoothingEnabled = false;
    const blk = Blocks[id];
    if (blk && blk.tex && (blk.renderType === 'cube' || blk.renderType === 'cactus' || blk.renderType === 'leaves' || blk.renderType === 'liquid')) {
      const tileImg = (txty) => { // sub-canvas of one tile
        const cc = document.createElement('canvas');
        cc.width = cc.height = TILE;
        cc.getContext('2d').putImageData(atlasCanvas.getContext('2d').getImageData(txty[0] * TILE, txty[1] * TILE, TILE, TILE), 0, 0);
        return cc;
      };
      if (!blk._iconCache) {
        const cc = document.createElement('canvas');
        cc.width = cc.height = 32;
        const c2 = cc.getContext('2d');
        c2.imageSmoothingEnabled = false;
        const top = tileImg(blk.tex.top), side = tileImg(blk.tex.front || blk.tex.side);
        // top face
        c2.save();
        c2.setTransform(0.875, 0.4375, -0.875, 0.4375, 16, 0.5);
        c2.drawImage(top, 0, 0, 16, 16, 0, 0, 16, 16);
        c2.restore();
        // left face (darker)
        c2.save();
        c2.setTransform(0.875, 0.4375, 0, 1.0, 2, 7.5);
        c2.drawImage(side, 0, 0, 16, 16, 0, 0, 16, 16);
        c2.globalCompositeOperation = 'source-atop';
        c2.fillStyle = 'rgba(0,0,0,0.35)';
        c2.fillRect(0, 0, 16, 16);
        c2.restore();
        // right face (slightly darker)
        c2.save();
        c2.setTransform(0.875, -0.4375, 0, 1.0, 16, 14.5);
        c2.drawImage(side, 0, 0, 16, 16, 0, 0, 16, 16);
        c2.globalCompositeOperation = 'source-atop';
        c2.fillStyle = 'rgba(0,0,0,0.18)';
        c2.fillRect(0, 0, 16, 16);
        c2.restore();
        blk._iconCache = cc;
      }
      ctx.drawImage(blk._iconCache, x, y, px, px);
    } else {
      ctx.drawImage(itemCanvas(id), x, y, px, px);
    }
  }

  let threeTexture = null;
  function init() {
    buildAtlas();
    assignBlockTextures();
    threeTexture = new THREE.CanvasTexture(atlasCanvas);
    threeTexture.magFilter = THREE.NearestFilter;
    threeTexture.minFilter = THREE.NearestFilter;
    threeTexture.generateMipmaps = false;
    threeTexture.wrapS = threeTexture.wrapT = THREE.ClampToEdgeWrapping;
    return threeTexture;
  }

  return {
    TILE, ATLAS_TILES, tiles, init,
    get texture() { return threeTexture; },
    get canvas() { return atlasCanvas; },
    itemCanvas, drawIcon,
  };
})();
