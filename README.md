# WebCraft

A from-scratch Minecraft clone that runs entirely in the browser — no build step, no
external assets. All textures, sounds and world data are generated procedurally at runtime.
Mechanics follow Minecraft Java Edition values from [minecraft.wiki](https://minecraft.wiki)
(classic/Beta-era world generation, modern-verified physics and breaking formulas).

## Run it

Any static file server works:

```sh
node serve.js          # then open http://localhost:8917
```

or `npx serve`, `python3 -m http.server`, etc. Opening `index.html` directly from disk
(`file://`) also works in most browsers since everything is plain script tags.

## What's implemented

**World** — infinite chunked terrain (16×16×128), seeded; biomes (plains, forest, desert,
ocean, beach, snowy tundra, mountains); spaghetti + cheese caves with lava below y=10;
Beta-era ore tables (coal/iron/gold/redstone/diamond veins per chunk); oak/birch/spruce
trees, cacti, flowers, tall grass; bedrock floor; falling sand/gravel.

**Lighting** — full flood-fill engine with 0–15 sky light + block light, MC's downward
sunlight rule, legacy water opacity 3, smooth lighting with ambient occlusion, the classic
`L/(4-3L)` brightness curve, and night sky light dropping 15→4.

**Physics (per-tick, 20 TPS)** — gravity 0.08/drag 0.98, jump 0.42 (1.25-block jump),
ground formula `v·0.546 + 0.1·M` (walk 4.32 m/s, sprint 5.6, sneak 1.3), air accel 0.02,
water drag 0.8 with +0.04 swim and the 0.3 wall-hop, step height 0.6, sneak edge
protection, fall damage `floor(d−3)`, ice slipperiness 0.98, creative flight.

**Breaking** — exact wiki formula (`speed/hardness/30` harvestable else `/100`), tool tiers
×2/4/6/8, ×1/5 penalties off-ground and underwater, real hardness table, tier gating
(stone pick for iron, iron for diamond, diamond for obsidian), crack overlay, tool durability.

**Liquids** — water spreads 7 every 5 ticks, lava 3 (steps of 2) every 30, falling columns,
infinite-source rule, water+lava → obsidian/cobblestone/stone, drowning (300 air ticks,
10 bubbles), surface heights at `(8−level)/9`.

**Survival** — health/hunger/saturation/exhaustion with wiki costs, regen at hunger ≥18,
starvation floor at 1 HP, apples from oak leaves, eating (32 ticks), lava fire damage,
cactus damage, drowning, void damage; death drops inventory; respawn at spawn point.

**Crafting & smelting** — 2×2 inventory grid + 3×3 crafting table with shaped (mirrorable)
and shapeless recipes: planks, sticks, torches, crafting table, furnace, sandstone, stone
bricks, full tool set in 4 tiers. Furnace block entity with real fuel burn times (coal 1600
ticks, etc.), 200-tick smelts: iron/gold ingots, glass, stone, charcoal.

**World simulation** — day/night cycle (24000 ticks = 20 min) with MC's celestial angle
formula, sunrise/sunset tinting, stars, square sun/moon, drifting 12×12 clouds; random
ticks: grass spread/death, sapling growth into trees, leaf decay (distance 6), cactus growth.

**The rest** — inventory with full MC click semantics (left/right/shift-click, drag), creative
mode with item palette + flight, hotbar/hearts/hunger/bubbles HUD, F3 debug screen,
item entities with pickup, view bobbing, sprint FOV, held item with swing animation,
procedural audio (dig/place/steps/pop/hurt/splash/eat...), multiple saved worlds in
localStorage, options (render distance, FOV, sensitivity, volume, bobbing).

## Controls

| Key | Action |
| --- | --- |
| WASD / Space / Shift | move / jump / sneak |
| Ctrl or double-tap W | sprint |
| Left / Right mouse | mine / place & use |
| Middle mouse | pick block |
| 1–9, scroll | hotbar |
| E | inventory · Q drop · F3 debug |
| Double-tap Space | fly (creative) |

## Not implemented

Mobs, redstone, the Nether/End, enchanting, farming, beds, stairs/slabs and other
non-cube block shapes (chests, doors). Textures are original Minecraft-style pixel art
generated in canvas — no copyrighted assets are used.
