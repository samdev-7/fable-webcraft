// Block + item registry, crafting recipes, smelting data.
// Values follow Minecraft Java Edition (minecraft.wiki) wherever applicable.
'use strict';

const B = {
  AIR: 0, STONE: 1, GRASS: 2, DIRT: 3, COBBLESTONE: 4, PLANKS: 5, SAPLING: 6,
  BEDROCK: 7, WATER: 8, LAVA: 9, SAND: 10, GRAVEL: 11, GOLD_ORE: 12, IRON_ORE: 13,
  COAL_ORE: 14, LOG_OAK: 15, LEAVES_OAK: 16, GLASS: 17, SANDSTONE: 18,
  DIAMOND_ORE: 19, REDSTONE_ORE: 20, OBSIDIAN: 21, TORCH: 22, CRAFTING_TABLE: 23,
  FURNACE: 24, FURNACE_LIT: 25, TALL_GRASS: 26, DANDELION: 27, POPPY: 28,
  DEAD_BUSH: 29, CACTUS: 30, SNOWY_GRASS: 31, SNOW_BLOCK: 32, LOG_BIRCH: 33,
  LEAVES_BIRCH: 34, LOG_SPRUCE: 35, LEAVES_SPRUCE: 36, STONE_BRICKS: 37, ICE: 38,
};

const I = {
  STICK: 256, COAL: 257, CHARCOAL: 258, IRON_INGOT: 259, GOLD_INGOT: 260,
  DIAMOND: 261, REDSTONE_DUST: 262, FLINT: 263, APPLE: 264,
  WOODEN_PICKAXE: 265, STONE_PICKAXE: 266, IRON_PICKAXE: 267, DIAMOND_PICKAXE: 268,
  WOODEN_AXE: 269, STONE_AXE: 270, IRON_AXE: 271, DIAMOND_AXE: 272,
  WOODEN_SHOVEL: 273, STONE_SHOVEL: 274, IRON_SHOVEL: 275, DIAMOND_SHOVEL: 276,
  WOODEN_SWORD: 277, STONE_SWORD: 278, IRON_SWORD: 279, DIAMOND_SWORD: 280,
};

// Tool tiers: 0 hand, 1 wood, 2 stone, 3 iron, 4 diamond
// Tier dig-speed multipliers (minecraft.wiki/w/Breaking): wood 2, stone 4, iron 6, diamond 8
const TIER_SPEED = [1, 2, 4, 6, 8];
const TIER_DURABILITY = [0, 59, 131, 250, 1561];

const Blocks = [];
function defBlock(id, def) {
  Blocks[id] = Object.assign({
    id, name: '?', tex: null,           // tex set by textures.js tile names
    solid: true, opaque: true, renderType: 'cube',
    hardness: 1, toolClass: null, requiredTier: 0,
    drop: undefined,                    // undefined = drops itself; -1 = nothing; or item id
    dropCount: 1,
    lightEmission: 0, replaceable: false, isPlant: false,
    cullsSame: false,                   // glass/ice/water hide faces between identical neighbors
    slipperiness: 0.6, sound: 'stone', stack: 64,
  }, def);
}

defBlock(B.AIR, { name: 'Air', solid: false, opaque: false, replaceable: true, hardness: 0, renderType: 'none' });
defBlock(B.STONE, { name: 'Stone', hardness: 1.5, toolClass: 'pickaxe', requiredTier: 1, drop: B.COBBLESTONE });
defBlock(B.GRASS, { name: 'Grass Block', hardness: 0.6, toolClass: 'shovel', drop: B.DIRT, sound: 'grass' });
defBlock(B.DIRT, { name: 'Dirt', hardness: 0.5, toolClass: 'shovel', sound: 'gravel' });
defBlock(B.COBBLESTONE, { name: 'Cobblestone', hardness: 2.0, toolClass: 'pickaxe', requiredTier: 1 });
defBlock(B.PLANKS, { name: 'Oak Planks', hardness: 2.0, toolClass: 'axe', sound: 'wood' });
defBlock(B.SAPLING, { name: 'Oak Sapling', solid: false, opaque: false, renderType: 'cross', hardness: 0, isPlant: true, sound: 'grass' });
defBlock(B.BEDROCK, { name: 'Bedrock', hardness: -1 });
defBlock(B.WATER, { name: 'Water', solid: false, opaque: false, renderType: 'liquid', hardness: 100, drop: -1, replaceable: true, cullsSame: true });
defBlock(B.LAVA, { name: 'Lava', solid: false, opaque: false, renderType: 'liquid', hardness: 100, drop: -1, replaceable: true, cullsSame: true, lightEmission: 15 });
defBlock(B.SAND, { name: 'Sand', hardness: 0.5, toolClass: 'shovel', sound: 'sand' });
defBlock(B.GRAVEL, { name: 'Gravel', hardness: 0.6, toolClass: 'shovel', sound: 'gravel' });
defBlock(B.GOLD_ORE, { name: 'Gold Ore', hardness: 3.0, toolClass: 'pickaxe', requiredTier: 3 });
defBlock(B.IRON_ORE, { name: 'Iron Ore', hardness: 3.0, toolClass: 'pickaxe', requiredTier: 2 });
defBlock(B.COAL_ORE, { name: 'Coal Ore', hardness: 3.0, toolClass: 'pickaxe', requiredTier: 1, drop: I.COAL });
defBlock(B.LOG_OAK, { name: 'Oak Log', hardness: 2.0, toolClass: 'axe', sound: 'wood' });
defBlock(B.LEAVES_OAK, { name: 'Oak Leaves', hardness: 0.2, opaque: false, renderType: 'leaves', sound: 'grass' });
defBlock(B.GLASS, { name: 'Glass', hardness: 0.3, opaque: false, drop: -1, cullsSame: true, sound: 'glass' });
defBlock(B.SANDSTONE, { name: 'Sandstone', hardness: 0.8, toolClass: 'pickaxe', requiredTier: 1 });
defBlock(B.DIAMOND_ORE, { name: 'Diamond Ore', hardness: 3.0, toolClass: 'pickaxe', requiredTier: 3, drop: I.DIAMOND });
defBlock(B.REDSTONE_ORE, { name: 'Redstone Ore', hardness: 3.0, toolClass: 'pickaxe', requiredTier: 3, drop: I.REDSTONE_DUST, dropCount: 4 });
defBlock(B.OBSIDIAN, { name: 'Obsidian', hardness: 50, toolClass: 'pickaxe', requiredTier: 4 });
defBlock(B.TORCH, { name: 'Torch', solid: false, opaque: false, renderType: 'torch', hardness: 0, lightEmission: 14, sound: 'wood' });
defBlock(B.CRAFTING_TABLE, { name: 'Crafting Table', hardness: 2.5, toolClass: 'axe', sound: 'wood' });
defBlock(B.FURNACE, { name: 'Furnace', hardness: 3.5, toolClass: 'pickaxe', requiredTier: 1 });
defBlock(B.FURNACE_LIT, { name: 'Furnace', hardness: 3.5, toolClass: 'pickaxe', requiredTier: 1, drop: B.FURNACE, lightEmission: 13 });
defBlock(B.TALL_GRASS, { name: 'Grass', solid: false, opaque: false, renderType: 'cross', hardness: 0, drop: -1, replaceable: true, isPlant: true, sound: 'grass' });
defBlock(B.DANDELION, { name: 'Dandelion', solid: false, opaque: false, renderType: 'cross', hardness: 0, isPlant: true, sound: 'grass' });
defBlock(B.POPPY, { name: 'Poppy', solid: false, opaque: false, renderType: 'cross', hardness: 0, isPlant: true, sound: 'grass' });
defBlock(B.DEAD_BUSH, { name: 'Dead Bush', solid: false, opaque: false, renderType: 'cross', hardness: 0, drop: -1, isPlant: true, sound: 'grass' });
defBlock(B.CACTUS, { name: 'Cactus', hardness: 0.4, renderType: 'cactus', opaque: false, sound: 'cloth' });
defBlock(B.SNOWY_GRASS, { name: 'Grass Block', hardness: 0.6, toolClass: 'shovel', drop: B.DIRT, sound: 'snow' });
defBlock(B.SNOW_BLOCK, { name: 'Snow Block', hardness: 0.2, toolClass: 'shovel', sound: 'snow' });
defBlock(B.LOG_BIRCH, { name: 'Birch Log', hardness: 2.0, toolClass: 'axe', sound: 'wood' });
defBlock(B.LEAVES_BIRCH, { name: 'Birch Leaves', hardness: 0.2, opaque: false, renderType: 'leaves', sound: 'grass' });
defBlock(B.LOG_SPRUCE, { name: 'Spruce Log', hardness: 2.0, toolClass: 'axe', sound: 'wood' });
defBlock(B.LEAVES_SPRUCE, { name: 'Spruce Leaves', hardness: 0.2, opaque: false, renderType: 'leaves', sound: 'grass' });
defBlock(B.STONE_BRICKS, { name: 'Stone Bricks', hardness: 1.5, toolClass: 'pickaxe', requiredTier: 1 });
defBlock(B.ICE, { name: 'Ice', hardness: 0.5, toolClass: 'pickaxe', opaque: false, drop: -1, cullsSame: true, slipperiness: 0.98, sound: 'glass' });

// ---- Items (non-block) ----
const Items = {};
function defItem(id, def) {
  Items[id] = Object.assign({ id, name: '?', stack: 64, type: 'item' }, def);
}
for (const blk of Blocks) {
  if (blk && blk.id !== B.AIR) Items[blk.id] = { id: blk.id, name: blk.name, stack: 64, type: 'block' };
}
defItem(I.STICK, { name: 'Stick' });
defItem(I.COAL, { name: 'Coal' });
defItem(I.CHARCOAL, { name: 'Charcoal' });
defItem(I.IRON_INGOT, { name: 'Iron Ingot' });
defItem(I.GOLD_INGOT, { name: 'Gold Ingot' });
defItem(I.DIAMOND, { name: 'Diamond' });
defItem(I.REDSTONE_DUST, { name: 'Redstone Dust' });
defItem(I.FLINT, { name: 'Flint' });
defItem(I.APPLE, { name: 'Apple', food: 4, saturation: 2.4 });

const TOOL_NAMES = { pickaxe: 'Pickaxe', axe: 'Axe', shovel: 'Shovel', sword: 'Sword' };
const TIER_NAMES = ['', 'Wooden', 'Stone', 'Iron', 'Diamond'];
function defTool(id, cls, tier) {
  Items[id] = {
    id, name: `${TIER_NAMES[tier]} ${TOOL_NAMES[cls]}`, stack: 1, type: 'tool',
    toolClass: cls, tier, speed: TIER_SPEED[tier], durability: TIER_DURABILITY[tier],
  };
}
defTool(I.WOODEN_PICKAXE, 'pickaxe', 1); defTool(I.STONE_PICKAXE, 'pickaxe', 2);
defTool(I.IRON_PICKAXE, 'pickaxe', 3); defTool(I.DIAMOND_PICKAXE, 'pickaxe', 4);
defTool(I.WOODEN_AXE, 'axe', 1); defTool(I.STONE_AXE, 'axe', 2);
defTool(I.IRON_AXE, 'axe', 3); defTool(I.DIAMOND_AXE, 'axe', 4);
defTool(I.WOODEN_SHOVEL, 'shovel', 1); defTool(I.STONE_SHOVEL, 'shovel', 2);
defTool(I.IRON_SHOVEL, 'shovel', 3); defTool(I.DIAMOND_SHOVEL, 'shovel', 4);
defTool(I.WOODEN_SWORD, 'sword', 1); defTool(I.STONE_SWORD, 'sword', 2);
defTool(I.IRON_SWORD, 'sword', 3); defTool(I.DIAMOND_SWORD, 'sword', 4);

// What a block drops when mined (already assumes harvest check passed). rand: ()=>[0,1)
function blockDrops(id, rand) {
  const blk = Blocks[id];
  if (!blk) return [];
  // Leaves: sapling 5%, apple 0.5% (oak), nothing otherwise
  if (id === B.LEAVES_OAK || id === B.LEAVES_BIRCH || id === B.LEAVES_SPRUCE) {
    const out = [];
    if (rand() < 0.05) out.push({ id: B.SAPLING, count: 1 });
    if (id === B.LEAVES_OAK && rand() < 0.005) out.push({ id: I.APPLE, count: 1 });
    return out;
  }
  if (id === B.GRAVEL && rand() < 0.1) return [{ id: I.FLINT, count: 1 }];
  if (id === B.REDSTONE_ORE) return [{ id: I.REDSTONE_DUST, count: 4 + Math.floor(rand() * 2) }];
  if (blk.drop === -1) return [];
  if (blk.drop !== undefined) return [{ id: blk.drop, count: blk.dropCount }];
  return [{ id, count: 1 }];
}

// ---- Crafting ----
// Shaped: pattern rows with chars, key maps char -> item id (or array of ids).
// Shapeless: ingredients = array of item ids.
const Recipes = [];
function shaped(pattern, key, resultId, resultCount) {
  Recipes.push({ type: 'shaped', pattern, key, result: { id: resultId, count: resultCount || 1 } });
}
function shapeless(ingredients, resultId, resultCount) {
  Recipes.push({ type: 'shapeless', ingredients, result: { id: resultId, count: resultCount || 1 } });
}

for (const log of [B.LOG_OAK, B.LOG_BIRCH, B.LOG_SPRUCE]) shapeless([log], B.PLANKS, 4);
shaped(['P', 'P'], { P: B.PLANKS }, I.STICK, 4);
shaped(['PP', 'PP'], { P: B.PLANKS }, B.CRAFTING_TABLE, 1);
shaped(['CCC', 'C.C', 'CCC'], { C: B.COBBLESTONE }, B.FURNACE, 1);
shaped(['C', 'S'], { C: [I.COAL, I.CHARCOAL], S: I.STICK }, B.TORCH, 4);
shaped(['SS', 'SS'], { S: B.SAND }, B.SANDSTONE, 1);
shaped(['SS', 'SS'], { S: B.STONE }, B.STONE_BRICKS, 4);

const TOOL_MATS = [[1, B.PLANKS], [2, B.COBBLESTONE], [3, I.IRON_INGOT], [4, I.DIAMOND]];
const TOOL_IDS = {
  pickaxe: [0, I.WOODEN_PICKAXE, I.STONE_PICKAXE, I.IRON_PICKAXE, I.DIAMOND_PICKAXE],
  axe: [0, I.WOODEN_AXE, I.STONE_AXE, I.IRON_AXE, I.DIAMOND_AXE],
  shovel: [0, I.WOODEN_SHOVEL, I.STONE_SHOVEL, I.IRON_SHOVEL, I.DIAMOND_SHOVEL],
  sword: [0, I.WOODEN_SWORD, I.STONE_SWORD, I.IRON_SWORD, I.DIAMOND_SWORD],
};
for (const [tier, mat] of TOOL_MATS) {
  shaped(['MMM', '.S.', '.S.'], { M: mat, S: I.STICK }, TOOL_IDS.pickaxe[tier], 1);
  shaped(['MM', 'MS', '.S'], { M: mat, S: I.STICK }, TOOL_IDS.axe[tier], 1);
  shaped(['M', 'S', 'S'], { M: mat, S: I.STICK }, TOOL_IDS.shovel[tier], 1);
  shaped(['M', 'M', 'S'], { M: mat, S: I.STICK }, TOOL_IDS.sword[tier], 1);
}

// grid: array of size w*h with item ids (0 = empty). Returns {id, count} or null.
function matchRecipe(grid, w, h) {
  // bounding box of non-empty cells
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (grid[y * w + x]) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  if (maxX < 0) return null;
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const cells = [];
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) cells.push(grid[(y + minY) * w + (x + minX)]);

  for (const r of Recipes) {
    if (r.type === 'shapeless') {
      const need = r.ingredients.slice();
      const have = cells.filter(c => c);
      if (have.length !== need.length) continue;
      let ok = true;
      for (const c of have) {
        const i = need.indexOf(c);
        if (i < 0) { ok = false; break; }
        need.splice(i, 1);
      }
      if (ok) return Object.assign({}, r.result);
    } else {
      const pw = r.pattern[0].length, ph = r.pattern.length;
      if (pw !== bw || ph !== bh) continue;
      for (const mirror of [false, true]) {
        let ok = true;
        for (let y = 0; y < ph && ok; y++) for (let x = 0; x < pw && ok; x++) {
          const ch = r.pattern[y][mirror ? pw - 1 - x : x];
          const cell = cells[y * bw + x];
          if (ch === '.' || ch === ' ') { if (cell) ok = false; }
          else {
            const want = r.key[ch];
            if (Array.isArray(want) ? !want.includes(cell) : want !== cell) ok = false;
          }
        }
        if (ok) return Object.assign({}, r.result);
        if (pw === 1) break; // no point mirroring 1-wide
      }
    }
  }
  return null;
}

// ---- Smelting ----
const Smelting = {
  [B.IRON_ORE]: { id: I.IRON_INGOT, count: 1 },
  [B.GOLD_ORE]: { id: I.GOLD_INGOT, count: 1 },
  [B.SAND]: { id: B.GLASS, count: 1 },
  [B.COBBLESTONE]: { id: B.STONE, count: 1 },
  [B.LOG_OAK]: { id: I.CHARCOAL, count: 1 },
  [B.LOG_BIRCH]: { id: I.CHARCOAL, count: 1 },
  [B.LOG_SPRUCE]: { id: I.CHARCOAL, count: 1 },
};
// Fuel burn time in ticks (minecraft.wiki/w/Smelting): coal 1600, logs/planks 300, stick 100
const FuelTicks = {
  [I.COAL]: 1600, [I.CHARCOAL]: 1600,
  [B.LOG_OAK]: 300, [B.LOG_BIRCH]: 300, [B.LOG_SPRUCE]: 300,
  [B.PLANKS]: 300, [B.CRAFTING_TABLE]: 300,
  [I.STICK]: 100, [B.SAPLING]: 100, [B.DEAD_BUSH]: 100,
};
const SMELT_TICKS = 200; // 10 seconds per item
