// Game orchestration: boot, input, fixed-timestep loop (20 TPS + interpolation),
// world create/load/save, pointer lock, wiring between modules.
'use strict';

const Game = (() => {
  const TICK = 1 / 20;
  let world = null, player = null;
  let state = 'title'; // title | loading | playing
  let canvas;
  let accumulator = 0, lastTime = 0;
  let worldName = 'World';
  let locked = false;
  const mouse = { x: 0, y: 0 };
  let saveTimer = 0;

  const keys = {};
  const edge = { jumpPressed: false, fwdPressed: false, attackPressed: false };
  let attackHeld = false, useHeld = false;

  const options = loadOptions();
  function loadOptions() {
    try {
      return Object.assign({ renderDist: 7, fov: 70, sens: 8, volume: 70, bob: true },
        JSON.parse(localStorage.getItem('webcraft_options') || '{}'));
    } catch (e) { return { renderDist: 7, fov: 70, sens: 8, volume: 70, bob: true }; }
  }
  function applyOptions() {
    Renderer.setRenderDistance(options.renderDist);
    Renderer.setFov(options.fov);
    Sfx.setVolume(options.volume / 100);
    localStorage.setItem('webcraft_options', JSON.stringify(options));
  }

  // ---------- worlds ----------
  function listWorlds() {
    try { return JSON.parse(localStorage.getItem('webcraft_worlds') || '[]'); } catch (e) { return []; }
  }
  function saveWorldList(list) { localStorage.setItem('webcraft_worlds', JSON.stringify(list)); }

  function newWorld(name, seedStr, mode) {
    let seed;
    if (seedStr && seedStr.trim()) {
      const n = Number(seedStr);
      seed = Number.isFinite(n) && seedStr.trim().match(/^-?\d+$/) ? (n >>> 0) : MCUtil.hashString(seedStr);
    } else {
      seed = (Math.random() * 4294967296) >>> 0;
    }
    worldName = uniqueName(name);
    world = new World(seed);
    player = new Player(world, mode);
    findSpawn();
    const list = listWorlds();
    list.unshift(worldName);
    saveWorldList(list);
    startLoading(true);
  }

  function uniqueName(name) {
    const list = listWorlds();
    let n = name, i = 2;
    while (list.includes(n)) n = `${name} (${i++})`;
    return n;
  }

  function loadWorld(name) {
    let data;
    try { data = JSON.parse(localStorage.getItem('webcraft_world_' + name)); } catch (e) { data = null; }
    if (!data) { UI.showTitle(); return; }
    worldName = name;
    world = World.deserialize(data.world);
    player = Player.deserialize(world, data.player);
    startLoading();
  }

  function deleteWorld(name) {
    localStorage.removeItem('webcraft_world_' + name);
    saveWorldList(listWorlds().filter(n => n !== name));
  }

  function saveGame() {
    if (!world || !player) return;
    try {
      localStorage.setItem('webcraft_world_' + worldName,
        JSON.stringify({ world: world.serialize(), player: player.serialize(), version: 1 }));
    } catch (e) {
      console.warn('Save failed (storage full?)', e);
    }
  }

  function findSpawn() {
    const gen = world.gen;
    for (const [dx, dz] of World.spiralOffsets(24)) {
      const x = dx * 8, z = dz * 8;
      const h = gen.heightAt(x, z);
      if (h >= 63 && h <= 84) {
        const biome = gen.biomeAt(x, z, h);
        if (biome !== Biome.OCEAN) {
          player.spawn = [x + 0.5, h + 1, z + 0.5];
          player.x = x + 0.5; player.y = h + 1; player.z = z + 0.5;
          return;
        }
      }
    }
    player.spawn = [0.5, 80, 0.5];
  }

  // ---------- wiring ----------
  function hookWorld() {
    world.onBlockDrops = (drops, x, y, z) => {
      for (const d of drops) Entities.spawnItem(world, x + 0.5, y + 0.3, z + 0.5, d.id, d.count);
    };
    world.onFallingBlock = (x, y, z, id) => Entities.spawnFalling(world, x, y, z, id);
    world.onChunkDispose = c => Renderer.removeChunk(c);
  }

  function startLoading(isNewWorld) {
    state = 'loading';
    hookWorld();
    Entities.clear();
    applyOptions();
    UI.setPlayer(player);
    UI.showLoading('Building terrain...');
    const pcx = Math.floor(player.x / 16), pcz = Math.floor(player.z / 16);
    const target = Math.pow(options.renderDist * 2 + 1, 2);
    const step = () => {
      const t0 = performance.now();
      while (performance.now() - t0 < 40) {
        world.ensureArea(pcx, pcz, options.renderDist, 30);
      }
      let lit = 0;
      for (const c of world.chunks.values()) if (c.state >= ST_LIT) lit++;
      UI.setLoadingProgress(Math.min(1, lit / target));
      if (lit >= target) {
        // new worlds spawn on the surface; loaded games keep their position unless stuck
        if (isNewWorld || playerStuck()) snapToSurface();
        Renderer.updateChunks(world, pcx, pcz, 1000);
        UI.hideLoading();
        state = 'playing';
        UI.refreshHud();
        requestLock();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function playerStuck() {
    const b = player.box();
    for (let y = Math.floor(b.minY); y <= Math.floor(b.maxY - 0.001); y++) {
      for (let x = Math.floor(b.minX); x <= Math.floor(b.maxX); x++) {
        for (let z = Math.floor(b.minZ); z <= Math.floor(b.maxZ); z++) {
          if (Blocks[world.getBlock(x, y, z)].solid) return true;
        }
      }
    }
    return false;
  }

  function snapToSurface() {
    const x = Math.floor(player.x), z = Math.floor(player.z);
    for (let y = WORLD_H - 2; y > 0; y--) {
      const id = world.getBlock(x, y, z);
      if (Blocks[id].solid) {
        player.y = y + 1;
        player.py = player.y;
        player.spawn[1] = y + 1;
        return;
      }
    }
  }

  function quitToTitle() {
    state = 'title';
    if (document.exitPointerLock) document.exitPointerLock();
    UI.hidePause();
    // tear down scene chunks
    for (const c of world.chunks.values()) Renderer.removeChunk(c);
    Entities.clear();
    world = null; player = null;
    UI.showTitle();
  }

  function requestLock() {
    if (state !== 'playing') return;
    canvas.requestPointerLock && canvas.requestPointerLock();
  }

  // ---------- input ----------
  function setupInput() {
    document.addEventListener('keydown', e => {
      if (e.repeat) { if (e.code !== 'KeyW') e.preventDefault(); return; }
      keys[e.code] = true;
      if (state !== 'playing') return;
      switch (e.code) {
        case 'KeyW': edge.fwdPressed = true; break;
        case 'Space': edge.jumpPressed = true; e.preventDefault(); break;
        case 'KeyE':
          e.preventDefault();
          if (UI.screenOpen) UI.closeScreen();
          else if (!UI.pauseOpen && !UI.deathOpen) UI.openScreen('inventory');
          break;
        case 'KeyQ':
          if (!UI.screenOpen && !UI.pauseOpen) player.dropHeld(false);
          break;
        case 'F3': e.preventDefault(); UI.toggleDebug(); break;
        case 'Escape':
          if (UI.screenOpen) UI.closeScreen();
          break;
        default:
          if (e.code.startsWith('Digit')) {
            const n = Number(e.code.slice(5));
            if (n >= 1 && n <= 9 && !UI.screenOpen) {
              player.selected = n - 1;
              UI.showItemName(); UI.refreshHud();
            }
          }
      }
    });
    document.addEventListener('keyup', e => { keys[e.code] = false; });

    document.addEventListener('mousemove', e => {
      mouse.x = e.clientX; mouse.y = e.clientY;
      if (locked && player && state === 'playing') {
        const sens = options.sens * 0.0003;
        player.yaw += e.movementX * sens;
        player.pitch -= e.movementY * sens;
        player.pitch = MCUtil.clamp(player.pitch, -Math.PI / 2 + 0.001, Math.PI / 2 - 0.001);
      }
    });

    canvas.addEventListener('mousedown', e => {
      Sfx.resume();
      if (state !== 'playing') return;
      if (!locked && !UI.screenOpen && !UI.pauseOpen && !UI.deathOpen) {
        requestLock();
        return;
      }
      if (!locked) return;
      if (e.button === 0) { attackHeld = true; edge.attackPressed = true; }
      else if (e.button === 2) useHeld = true;
      else if (e.button === 1) { e.preventDefault(); player.pickBlock(); UI.refreshHud(); }
    });
    document.addEventListener('mouseup', e => {
      if (e.button === 0) attackHeld = false;
      else if (e.button === 2) useHeld = false;
    });
    document.addEventListener('contextmenu', e => e.preventDefault());

    document.addEventListener('wheel', e => {
      if (state !== 'playing' || UI.screenOpen || !player) return;
      const d = Math.sign(e.deltaY);
      player.selected = ((player.selected + d) % 9 + 9) % 9;
      UI.showItemName(); UI.refreshHud();
    }, { passive: true });

    document.addEventListener('pointerlockchange', () => {
      locked = document.pointerLockElement === canvas;
      if (!locked && state === 'playing' && !UI.screenOpen && !UI.deathOpen) {
        UI.showPause();
        attackHeld = useHeld = false;
      }
      if (locked) UI.hidePause();
    });

    window.addEventListener('beforeunload', () => { if (state === 'playing') saveGame(); });
  }

  function buildTickInput() {
    const uiOpen = UI.screenOpen || UI.pauseOpen || UI.deathOpen;
    const input = {
      fwd: !uiOpen && !!keys.KeyW,
      back: !uiOpen && !!keys.KeyS,
      left: !uiOpen && !!keys.KeyA,
      right: !uiOpen && !!keys.KeyD,
      jump: !uiOpen && !!keys.Space,
      sneak: !uiOpen && (!!keys.ShiftLeft || !!keys.ShiftRight),
      sprintKey: !uiOpen && (!!keys.ControlLeft || !!keys.ControlRight),
      attack: !uiOpen && attackHeld && locked,
      use: !uiOpen && useHeld && locked,
      jumpPressed: !uiOpen && edge.jumpPressed,
      fwdPressed: !uiOpen && edge.fwdPressed,
      attackPressed: !uiOpen && edge.attackPressed,
    };
    edge.jumpPressed = edge.fwdPressed = edge.attackPressed = false;
    return input;
  }

  // ---------- main loop ----------
  function loop(t) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.25, (t - lastTime) / 1000 || 0.016);
    lastTime = t;
    if (state !== 'playing' || !player) return;

    // fixed timestep simulation
    accumulator += dt;
    let steps = 0;
    while (accumulator >= TICK && steps < 5) {
      const input = buildTickInput();
      const heldBefore = player.heldItem();
      player.tick(input);
      world.tick(player.x, player.z);
      Entities.tick(world, player);
      if (player.heldItem() !== heldBefore) UI.refreshHud();
      accumulator -= TICK;
      steps++;
    }
    if (steps === 5) accumulator = 0;
    const alpha = accumulator / TICK;

    // drain player events
    while (player.events.length) {
      const ev = player.events.shift();
      if (ev.type === 'death') UI.showDeath();
      else if (ev.type === 'openCrafting') UI.openScreen('crafting');
      else if (ev.type === 'openFurnace') UI.openScreen('furnace', ev.pos);
    }

    // chunk pipeline + meshing
    const pcx = Math.floor(player.x / 16), pcz = Math.floor(player.z / 16);
    world.ensureArea(pcx, pcz, options.renderDist, 5);
    Renderer.updateChunks(world, pcx, pcz, 6);
    saveTimer += dt;
    if (saveTimer > 15) {
      saveTimer = 0;
      world.unloadFar(pcx, pcz, options.renderDist);
      saveGame();
    }

    // selection + crack overlay
    const hit = locked && !player.dead ? player.raycast() : null;
    Renderer.setSelection(hit ? [hit.x, hit.y, hit.z] : null, hit ? hit.id : 0);
    if (player.breakPos && player.breakProgress > 0) {
      const [bx, by, bz] = player.breakPos.split(',').map(Number);
      Renderer.setCrack([bx, by, bz], Math.min(9, Math.floor(player.breakProgress * 10)));
    } else {
      Renderer.setCrack(null, null);
    }

    // held item
    const held = player.heldItem();
    Renderer.setHeldItem(held ? held.id : null);

    // camera
    const eye = player.eyePos(alpha);
    const eyeBlock = world.getBlock(Math.floor(eye.x), Math.floor(eye.y), Math.floor(eye.z));
    let fovMult = 1;
    if (player.sprinting) fovMult *= 1.15;
    if (player.flying) fovMult *= 1.1;

    Entities.updateRender(world, alpha, t / 1000);
    Renderer.render(world, eye, player.pitch, player.yaw, dt, {
      cameraIn: (eyeBlock === B.WATER || eyeBlock === B.LAVA) ? eyeBlock : B.AIR,
      fovMult,
      bobPhase: player.bobPhase,
      bobAmp: options.bob ? player.bobAmp : 0,
      showHeld: !player.dead,
    });

    UI.frame(dt, mouse);
  }

  // ---------- boot ----------
  function init() {
    canvas = document.getElementById('game');
    Textures.init();
    Renderer.init(canvas);
    applyOptions();
    UI.init(api);
    setupInput();
    UI.showTitle();
    requestAnimationFrame(t => { lastTime = t; requestAnimationFrame(loop); });
  }

  const api = {
    init, newWorld, loadWorld, deleteWorld, listWorlds, saveGame, quitToTitle, requestLock, applyOptions,
    options,
    get world() { return world; },
    get player() { return player; },
    get state() { return state; },
  };
  return api;
})();

window.addEventListener('DOMContentLoaded', () => Game.init());
