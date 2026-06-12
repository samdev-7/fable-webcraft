// DOM UI: HUD (hotbar/hearts/hunger/bubbles), inventory + crafting + furnace screens
// with MC click semantics, pause/options, title screen, death screen, F3 debug.
'use strict';

const UI = (() => {
  let game = null, player = null;
  let root, hudEl, hotbarEl, heartsEl, hungerEl, bubblesEl, itemNameEl, crosshairEl;
  let screenEl = null, screenType = null, furnacePos = null;
  let cursorEl, debugEl, vignetteEl, pauseEl, titleEl, deathEl, loadingEl;
  let craftGrid = [], craftSize = 0;
  let itemNameTimer = 0;
  let debugVisible = false;
  let slotEls = [];      // active screen slots for refresh
  let hotbarCanvases = [];
  let lastHudRefresh = 0;

  // ---------- pixel sprites for HUD ----------
  function spriteCanvas(rows, pal, scale = 2) {
    const c = document.createElement('canvas');
    const h = rows.length, w = Math.max(...rows.map(r => r.length));
    c.width = w * scale; c.height = h * scale;
    const ctx = c.getContext('2d');
    for (let y = 0; y < h; y++) for (let x = 0; x < rows[y].length; x++) {
      const ch = rows[y][x];
      if (ch === '.' || !pal[ch]) continue;
      ctx.fillStyle = pal[ch];
      ctx.fillRect(x * scale, y * scale, scale, scale);
    }
    return c;
  }
  const HEART_MAP = [
    '.oo.oo.', 'oRRoRRo', 'oRRRRRo', 'oRrRRro', '.oRRRo.', '..oRo..', '...o...',
  ];
  const heartFull = spriteCanvas(HEART_MAP, { o: '#1b0000', R: '#e3170d', r: '#7a0c06' });
  const heartHalf = spriteCanvas(HEART_MAP.map(r => r.slice(0, 4).padEnd(7, '.')), { o: '#1b0000', R: '#e3170d', r: '#7a0c06' });
  const heartEmpty = spriteCanvas(HEART_MAP, { o: '#3a3a3a', R: '#181818', r: '#101010' });
  const HUNGER_MAP = [
    '..ooo..', '.oBBBo.', 'oBBbBBo', 'oBBBBo.', '.oBBo..', '.wow...', 'ow.....',
  ];
  const hungerFull = spriteCanvas(HUNGER_MAP, { o: '#2b1500', B: '#b56d18', b: '#8a4d0e', w: '#e8e0d0' });
  const hungerHalf = spriteCanvas(HUNGER_MAP.map(r => r.slice(0, 4).padEnd(7, '.')), { o: '#2b1500', B: '#b56d18', b: '#8a4d0e', w: '#e8e0d0' });
  const hungerEmpty = spriteCanvas(HUNGER_MAP, { o: '#3a3a3a', B: '#181818', b: '#101010', w: '#222' });
  const BUBBLE_MAP = [
    '.ooo.', 'oBBbo', 'oBBBo', 'obBBo', '.ooo.',
  ];
  const bubbleFull = spriteCanvas(BUBBLE_MAP, { o: '#123', B: '#7db4e8', b: '#cfe8ff' });

  function el(tag, cls, parent, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  // ---------- item icon drawing ----------
  function drawSlot(canvas, item) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!item) return;
    Textures.drawIcon(ctx, item.id, 2, 2, canvas.width - 4);
    if (item.count > 1) {
      ctx.font = 'bold 14px monospace';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#000';
      ctx.fillText(item.count, canvas.width - 2, canvas.height - 2);
      ctx.fillStyle = '#fff';
      ctx.fillText(item.count, canvas.width - 3, canvas.height - 3);
    }
    const def = Items[item.id];
    if (def && def.type === 'tool' && item.dur !== undefined && item.dur < def.durability) {
      const f = item.dur / def.durability;
      ctx.fillStyle = '#000';
      ctx.fillRect(3, canvas.height - 5, canvas.width - 6, 3);
      ctx.fillStyle = `hsl(${f * 120},90%,50%)`;
      ctx.fillRect(3, canvas.height - 5, (canvas.width - 6) * f, 2);
    }
  }

  // ---------- HUD ----------
  function buildHud() {
    hudEl = el('div', 'hud', root);
    crosshairEl = el('div', 'crosshair', hudEl, '+');
    heartsEl = el('div', 'hearts', hudEl);
    hungerEl = el('div', 'hunger', hudEl);
    bubblesEl = el('div', 'bubbles', hudEl);
    hotbarEl = el('div', 'hotbar', hudEl);
    itemNameEl = el('div', 'item-name', hudEl);
    hotbarCanvases = [];
    for (let i = 0; i < 9; i++) {
      const slot = el('div', 'hb-slot', hotbarEl);
      const c = el('canvas', '', slot);
      c.width = c.height = 40;
      hotbarCanvases.push(c);
    }
    vignetteEl = el('div', 'vignette', root);
    debugEl = el('div', 'debug', root);
    debugEl.style.display = 'none';
  }

  function refreshHud() {
    if (!player) return;
    // hotbar
    for (let i = 0; i < 9; i++) {
      drawSlot(hotbarCanvases[i], player.inventory[i]);
      hotbarCanvases[i].parentElement.classList.toggle('sel', i === player.selected);
    }
    const survival = player.mode === 'survival';
    heartsEl.style.display = survival ? 'flex' : 'none';
    hungerEl.style.display = survival ? 'flex' : 'none';
    if (survival) {
      // hearts
      if (heartsEl.childElementCount !== 10) {
        heartsEl.innerHTML = ''; hungerEl.innerHTML = '';
        for (let i = 0; i < 10; i++) { el('div', 'icon', heartsEl); el('div', 'icon', hungerEl); }
      }
      for (let i = 0; i < 10; i++) {
        const hp = player.health - i * 2;
        const img = hp >= 2 ? heartFull : hp >= 1 ? heartHalf : heartEmpty;
        const cell = heartsEl.children[i];
        if (cell._img !== img) { cell._img = img; cell.innerHTML = ''; cell.appendChild(cloneCanvas(img)); }
        const hg = player.hunger - (9 - i) * 2;
        const img2 = hg >= 2 ? hungerFull : hg >= 1 ? hungerHalf : hungerEmpty;
        const cell2 = hungerEl.children[i];
        if (cell2._img !== img2) { cell2._img = img2; cell2.innerHTML = ''; cell2.appendChild(cloneCanvas(img2)); }
      }
      // bubbles
      const bubbles = player.eyeInWater ? Math.ceil(player.air / 30) : -1;
      if (bubbles >= 0) {
        bubblesEl.style.display = 'flex';
        if (bubblesEl.childElementCount !== 10) {
          bubblesEl.innerHTML = '';
          for (let i = 0; i < 10; i++) el('div', 'icon', bubblesEl);
        }
        for (let i = 0; i < 10; i++) {
          const cell = bubblesEl.children[i];
          const show = (9 - i) < bubbles;
          if (cell._show !== show) {
            cell._show = show; cell.innerHTML = '';
            if (show) cell.appendChild(cloneCanvas(bubbleFull));
          }
        }
      } else bubblesEl.style.display = 'none';
    } else {
      bubblesEl.style.display = 'none';
    }
  }
  function cloneCanvas(c) {
    const n = document.createElement('canvas');
    n.width = c.width; n.height = c.height;
    n.getContext('2d').drawImage(c, 0, 0);
    return n;
  }

  function showItemName() {
    const it = player.heldItem();
    itemNameEl.textContent = it ? Items[it.id].name : '';
    itemNameEl.style.opacity = 1;
    itemNameTimer = 2;
  }

  // ---------- generic container screens ----------
  function slotDescGet(d) {
    if (d.type === 'inv') return player.inventory[d.idx];
    if (d.type === 'craft') return craftGrid[d.idx];
    if (d.type === 'result') return craftResult();
    if (d.type === 'furnace') return furnaceBE()[d.key];
    if (d.type === 'creative') return { id: d.id, count: 1 };
    return null;
  }
  function slotDescSet(d, item) {
    if (d.type === 'inv') player.inventory[d.idx] = item;
    else if (d.type === 'craft') craftGrid[d.idx] = item;
    else if (d.type === 'furnace') furnaceBE()[d.key] = item;
  }
  function furnaceBE() {
    return game.world.getBlockEntity(furnacePos[0], furnacePos[1], furnacePos[2]);
  }
  function craftResult() {
    const w = craftSize;
    const grid = [];
    for (let i = 0; i < w * w; i++) grid.push(craftGrid[i] ? craftGrid[i].id : 0);
    return matchRecipe(grid, w, w);
  }
  function consumeCraftIngredients() {
    for (let i = 0; i < craftGrid.length; i++) {
      if (craftGrid[i]) {
        craftGrid[i].count--;
        if (craftGrid[i].count <= 0) craftGrid[i] = null;
      }
    }
  }

  function clickSlot(d, button, shift) {
    Sfx.click();
    const cur = player.cursorItem;
    if (d.type === 'creative') {
      if (cur) player.cursorItem = null;
      else player.cursorItem = { id: d.id, count: Items[d.id].stack };
      return;
    }
    if (d.type === 'result') {
      const res = craftResult();
      if (!res) return;
      const def = Items[res.id];
      if (shift) {
        // craft as many as possible
        let guard = 0;
        while (guard++ < 64) {
          const r = craftResult();
          if (!r) break;
          if (player.addItem(r.id, r.count) > 0) break;
          consumeCraftIngredients();
        }
        return;
      }
      if (!cur) {
        player.cursorItem = { id: res.id, count: res.count };
        consumeCraftIngredients();
      } else if (cur.id === res.id && cur.count + res.count <= def.stack) {
        cur.count += res.count;
        consumeCraftIngredients();
      }
      return;
    }
    const s = slotDescGet(d);
    // shift-click: quick move
    if (shift && s) {
      let leftover;
      if (d.type === 'inv') {
        leftover = moveToRange(s, d.idx < 9 ? [9, 36] : [0, 9]);
      } else {
        leftover = moveToRange(s, [0, 36]);
      }
      slotDescSet(d, leftover > 0 ? Object.assign({}, s, { count: leftover }) : null);
      return;
    }
    const isOutput = d.type === 'furnace' && d.key === 'output';
    if (button === 0) {
      if (!cur) {
        if (s) { player.cursorItem = s; slotDescSet(d, null); }
      } else if (isOutput) {
        if (s && s.id === cur.id && cur.count + s.count <= Items[cur.id].stack) { cur.count += s.count; slotDescSet(d, null); }
      } else if (!s) {
        slotDescSet(d, cur); player.cursorItem = null;
      } else if (s.id === cur.id && Items[s.id].stack > 1 && s.dur === undefined && cur.dur === undefined) {
        const max = Items[s.id].stack;
        const add = Math.min(max - s.count, cur.count);
        s.count += add; cur.count -= add;
        if (cur.count <= 0) player.cursorItem = null;
      } else {
        slotDescSet(d, cur); player.cursorItem = s;
      }
    } else if (button === 2) {
      if (!cur) {
        if (s) {
          const take = Math.ceil(s.count / 2);
          player.cursorItem = Object.assign({}, s, { count: take });
          s.count -= take;
          slotDescSet(d, s.count > 0 ? s : null);
        }
      } else if (!isOutput) {
        if (!s) {
          slotDescSet(d, Object.assign({}, cur, { count: 1 }));
          cur.count--;
          if (cur.count <= 0) player.cursorItem = null;
        } else if (s.id === cur.id && s.count < Items[s.id].stack && s.dur === undefined) {
          s.count++; cur.count--;
          if (cur.count <= 0) player.cursorItem = null;
        }
      }
    }
  }

  // move stack into inventory range [a,b); returns leftover count
  function moveToRange(item, [a, b]) {
    let left = item.count;
    const max = Items[item.id].stack;
    if (max > 1 && item.dur === undefined) {
      for (let i = a; i < b && left > 0; i++) {
        const s = player.inventory[i];
        if (s && s.id === item.id && s.count < max && s.dur === undefined) {
          const add = Math.min(max - s.count, left);
          s.count += add; left -= add;
        }
      }
    }
    for (let i = a; i < b && left > 0; i++) {
      if (!player.inventory[i]) {
        player.inventory[i] = Object.assign({}, item, { count: left });
        left = 0;
      }
    }
    return left;
  }

  function buildSlotEl(parent, desc) {
    const s = el('div', 'slot', parent);
    const c = el('canvas', '', s);
    c.width = c.height = 40;
    s.addEventListener('mousedown', ev => {
      ev.preventDefault();
      clickSlot(desc, ev.button, ev.shiftKey);
      refreshScreen();
      refreshHud();
    });
    s.addEventListener('contextmenu', ev => ev.preventDefault());
    slotEls.push([c, desc]);
    return s;
  }

  function refreshScreen() {
    for (const [c, desc] of slotEls) {
      drawSlot(c, slotDescGet(desc));
    }
    if (screenType === 'furnace' && screenEl) {
      const be = furnaceBE();
      const burnEl = screenEl.querySelector('.burn-fill');
      const cookEl = screenEl.querySelector('.cook-fill');
      if (burnEl) burnEl.style.height = `${be.burnMax > 0 ? (be.burn / be.burnMax) * 100 : 0}%`;
      if (cookEl) cookEl.style.width = `${(be.cook / SMELT_TICKS) * 100}%`;
    }
    if (cursorEl) {
      const c = cursorEl.firstChild;
      drawSlot(c, player.cursorItem);
    }
  }

  function addInventoryRows(parent) {
    const main = el('div', 'grid g9', parent);
    for (let i = 9; i < 36; i++) buildSlotEl(main, { type: 'inv', idx: i });
    const hb = el('div', 'grid g9 hbrow', parent);
    for (let i = 0; i < 9; i++) buildSlotEl(hb, { type: 'inv', idx: i });
  }

  function openScreen(type, pos) {
    closeScreen(false);
    screenType = type;
    furnacePos = pos || null;
    slotEls = [];
    screenEl = el('div', 'screen-overlay', root);
    const panel = el('div', 'panel', screenEl);
    document.exitPointerLock && document.exitPointerLock();

    if (type === 'inventory') {
      if (player.mode === 'creative') {
        el('div', 'panel-title', panel, 'Items');
        const all = el('div', 'grid g9 creative-grid', panel);
        const ids = Object.keys(Items).map(Number).filter(id => id !== B.AIR && (!Blocks[id] || id !== B.FURNACE_LIT) && id !== B.SNOWY_GRASS).sort((a, b) => a - b);
        for (const id of ids) buildSlotEl(all, { type: 'creative', id });
        addInventoryRows(panel);
      } else {
        el('div', 'panel-title', panel, 'Crafting');
        const top = el('div', 'row', panel);
        craftSize = 2; craftGrid = new Array(4).fill(null);
        const cg = el('div', 'grid g2', top);
        for (let i = 0; i < 4; i++) buildSlotEl(cg, { type: 'craft', idx: i });
        el('div', 'arrow', top, '→');
        const rg = el('div', 'grid g1', top);
        buildSlotEl(rg, { type: 'result' });
        addInventoryRows(panel);
      }
    } else if (type === 'crafting') {
      el('div', 'panel-title', panel, 'Crafting Table');
      const top = el('div', 'row', panel);
      craftSize = 3; craftGrid = new Array(9).fill(null);
      const cg = el('div', 'grid g3', top);
      for (let i = 0; i < 9; i++) buildSlotEl(cg, { type: 'craft', idx: i });
      el('div', 'arrow', top, '→');
      const rg = el('div', 'grid g1', top);
      buildSlotEl(rg, { type: 'result' });
      addInventoryRows(panel);
    } else if (type === 'furnace') {
      el('div', 'panel-title', panel, 'Furnace');
      const top = el('div', 'row furnace-row', panel);
      const colL = el('div', 'fcol', top);
      buildSlotEl(colL, { type: 'furnace', key: 'input' });
      const burn = el('div', 'burn', colL);
      el('div', 'burn-fill', burn);
      buildSlotEl(colL, { type: 'furnace', key: 'fuel' });
      const cookWrap = el('div', 'cook', top);
      el('div', 'cook-fill', cookWrap);
      buildSlotEl(el('div', 'fcol out', top), { type: 'furnace', key: 'output' });
      addInventoryRows(panel);
    }

    cursorEl = el('div', 'cursor-item', root);
    const cc = el('canvas', '', cursorEl);
    cc.width = cc.height = 40;
    refreshScreen();
  }

  function closeScreen(relock = true) {
    if (!screenEl) return;
    // return crafting grid + cursor to inventory
    for (let i = 0; i < craftGrid.length; i++) {
      if (craftGrid[i]) {
        const left = player.addItem(craftGrid[i].id, craftGrid[i].count, craftGrid[i].dur);
        if (left > 0) Entities.spawnItem(game.world, player.x, player.y + 1, player.z, craftGrid[i].id, left);
        craftGrid[i] = null;
      }
    }
    if (player.cursorItem) {
      const c = player.cursorItem;
      const left = player.addItem(c.id, c.count, c.dur);
      if (left > 0) Entities.spawnItem(game.world, player.x, player.y + 1, player.z, c.id, left);
      player.cursorItem = null;
    }
    screenEl.remove(); screenEl = null; screenType = null;
    if (cursorEl) { cursorEl.remove(); cursorEl = null; }
    refreshHud();
    if (relock && game.state === 'playing') game.requestLock();
  }

  // ---------- menus ----------
  function showPause() {
    if (pauseEl) return;
    pauseEl = el('div', 'menu-overlay', root);
    const panel = el('div', 'menu', pauseEl);
    el('div', 'menu-title', panel, 'Game Menu');
    const resume = el('button', 'btn', panel, 'Back to Game');
    resume.onclick = () => { hidePause(); game.requestLock(); };
    const opts = el('button', 'btn', panel, 'Options...');
    opts.onclick = () => showOptions(panel);
    const quit = el('button', 'btn', panel, 'Save and Quit to Title');
    quit.onclick = () => { game.saveGame(); game.quitToTitle(); };
  }
  function hidePause() {
    if (pauseEl) { pauseEl.remove(); pauseEl = null; }
  }

  function showOptions(parent) {
    const o = game.options;
    const wrap = el('div', 'options', parent);
    const mk = (label, min, max, step, val, fn) => {
      const row = el('div', 'opt-row', wrap);
      const lab = el('label', '', row, `${label}: ${val}`);
      const inp = el('input', '', row);
      inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = val;
      inp.oninput = () => { lab.textContent = `${label}: ${inp.value}`; fn(Number(inp.value)); };
    };
    mk('Render Distance', 3, 12, 1, o.renderDist, v => { o.renderDist = v; game.applyOptions(); });
    mk('FOV', 50, 110, 1, o.fov, v => { o.fov = v; game.applyOptions(); });
    mk('Mouse Sensitivity', 1, 20, 1, o.sens, v => { o.sens = v; game.applyOptions(); });
    mk('Volume', 0, 100, 5, o.volume, v => { o.volume = v; game.applyOptions(); });
    const bobRow = el('div', 'opt-row', wrap);
    const bobBtn = el('button', 'btn small', bobRow, `View Bobbing: ${o.bob ? 'ON' : 'OFF'}`);
    bobBtn.onclick = () => { o.bob = !o.bob; bobBtn.textContent = `View Bobbing: ${o.bob ? 'ON' : 'OFF'}`; game.applyOptions(); };
  }

  function showDeath() {
    deathEl = el('div', 'death-overlay', root);
    const panel = el('div', 'menu death', deathEl);
    el('div', 'menu-title', panel, 'You died!');
    const btn = el('button', 'btn', panel, 'Respawn');
    btn.onclick = () => {
      deathEl.remove(); deathEl = null;
      player.respawn();
      game.requestLock();
    };
    const quit = el('button', 'btn', panel, 'Title Screen');
    quit.onclick = () => { deathEl.remove(); deathEl = null; game.saveGame(); game.quitToTitle(); };
  }

  // ---------- title ----------
  const SPLASHES = ['Also try Minecraft!', 'Now in JavaScript!', '100% Web!', 'Procedural textures!', 'Punch trees!', 'Beta vibes!', 'One HTML file away!', 'Watch out for lava!'];
  function showTitle() {
    if (titleEl) titleEl.remove();
    titleEl = el('div', 'title-screen', root);
    const logo = el('div', 'logo', titleEl, 'WEBCRAFT');
    el('div', 'splash', logo, SPLASHES[Math.floor(Math.random() * SPLASHES.length)]);
    const panel = el('div', 'title-panel', titleEl);

    const worlds = game.listWorlds();
    if (worlds.length) {
      el('div', 'subtitle', panel, 'Saved Worlds');
      const list = el('div', 'world-list', panel);
      for (const wname of worlds) {
        const row = el('div', 'world-row', list);
        el('span', '', row, wname);
        const play = el('button', 'btn small', row, 'Play');
        play.onclick = () => { titleEl.remove(); titleEl = null; game.loadWorld(wname); };
        const del = el('button', 'btn small danger', row, 'X');
        del.onclick = () => { game.deleteWorld(wname); showTitle(); };
      }
    }

    el('div', 'subtitle', panel, 'Create New World');
    const nameInp = el('input', 'text-input', panel);
    nameInp.placeholder = 'World name';
    nameInp.value = 'New World';
    const seedInp = el('input', 'text-input', panel);
    seedInp.placeholder = 'Seed (optional)';
    let mode = 'survival';
    const modeBtn = el('button', 'btn', panel, 'Game Mode: Survival');
    modeBtn.onclick = () => {
      mode = mode === 'survival' ? 'creative' : 'survival';
      modeBtn.textContent = `Game Mode: ${mode === 'survival' ? 'Survival' : 'Creative'}`;
    };
    const create = el('button', 'btn primary', panel, 'Create New World');
    create.onclick = () => {
      titleEl.remove(); titleEl = null;
      game.newWorld(nameInp.value || 'New World', seedInp.value, mode);
    };
    el('div', 'footer', titleEl, 'WASD move · Space jump · Shift sneak · Ctrl sprint · E inventory · Q drop · F3 debug');
  }

  function showLoading(msg) {
    if (!loadingEl) {
      loadingEl = el('div', 'loading-screen', root);
      el('div', 'loading-msg', loadingEl, msg || 'Building terrain...');
      const bar = el('div', 'loading-bar', loadingEl);
      el('div', 'loading-fill', bar);
    }
    loadingEl.style.display = 'flex';
  }
  function setLoadingProgress(f, msg) {
    if (!loadingEl) return;
    loadingEl.querySelector('.loading-fill').style.width = `${Math.round(f * 100)}%`;
    if (msg) loadingEl.querySelector('.loading-msg').textContent = msg;
  }
  function hideLoading() {
    if (loadingEl) { loadingEl.remove(); loadingEl = null; }
  }

  // ---------- per-frame ----------
  let fps = 0, fpsCount = 0, fpsTime = 0;
  function frame(dt, mouse) {
    fpsCount++; fpsTime += dt;
    if (fpsTime >= 0.5) { fps = Math.round(fpsCount / fpsTime); fpsCount = 0; fpsTime = 0; }
    if (!player) return;
    // damage vignette
    if (player.lastDamageFlash > 0) {
      player.lastDamageFlash = Math.max(0, player.lastDamageFlash - dt * 3);
      vignetteEl.style.boxShadow = `inset 0 0 ${60 + player.lastDamageFlash * 40}px rgba(255,0,0,${player.lastDamageFlash * 0.55})`;
    } else vignetteEl.style.boxShadow = 'none';
    // item name fade
    if (itemNameTimer > 0) {
      itemNameTimer -= dt;
      if (itemNameTimer <= 0) itemNameEl.style.opacity = 0;
    }
    // HUD refresh ~10 Hz
    lastHudRefresh += dt;
    if (lastHudRefresh > 0.1) {
      lastHudRefresh = 0;
      refreshHud();
      if (screenEl) refreshScreen();
    }
    // cursor item follows mouse
    if (cursorEl && mouse) {
      cursorEl.style.left = `${mouse.x - 20}px`;
      cursorEl.style.top = `${mouse.y - 20}px`;
    }
    // debug
    if (debugVisible) {
      const w = game.world;
      const bx = Math.floor(player.x), by = Math.floor(player.y), bz = Math.floor(player.z);
      const dirs = ['east (+X)', 'south (+Z)', 'west (-X)', 'north (-Z)'];
      const yawDeg = ((player.yaw * 180 / Math.PI) % 360 + 360) % 360;
      const facing = dirs[Math.floor(((yawDeg + 45) % 360) / 90)];
      let meshCount = 0;
      for (const c of w.chunks.values()) if (c.meshes && c.meshes.solid) meshCount++;
      debugEl.innerHTML = [
        `WebCraft (fps: ${fps})`,
        `XYZ: ${player.x.toFixed(3)} / ${player.y.toFixed(3)} / ${player.z.toFixed(3)}`,
        `Block: ${bx} ${by} ${bz}  Chunk: ${bx >> 4} ${bz >> 4}`,
        `Facing: ${facing} (yaw ${yawDeg.toFixed(1)}, pitch ${(player.pitch * 180 / Math.PI).toFixed(1)})`,
        `Biome: ${w.gen.biomeAt(bx, bz)}`,
        `Light: sky ${w.getSky(bx, by, bz)}, block ${w.getBlockLight(bx, by, bz)}`,
        `Time: ${w.time} (day ${w.day})  Seed: ${w.seed}`,
        `Chunks: ${w.chunks.size} loaded, ${meshCount} meshed`,
        `Entities: ${Entities.list.length}  Mode: ${player.mode}${player.flying ? ' (flying)' : ''}`,
        `Vel: ${player.vx.toFixed(3)} ${player.vy.toFixed(3)} ${player.vz.toFixed(3)} ${player.onGround ? 'onGround' : ''}`,
      ].join('<br>');
    }
  }

  function toggleDebug() {
    debugVisible = !debugVisible;
    debugEl.style.display = debugVisible ? 'block' : 'none';
  }

  function init(gameRef) {
    game = gameRef;
    root = document.getElementById('ui');
    buildHud();
  }

  return {
    init, frame, refreshHud, showItemName, toggleDebug,
    openScreen, closeScreen, showPause, hidePause, showDeath, showTitle,
    showLoading, setLoadingProgress, hideLoading,
    setPlayer(p) { player = p; },
    get screenOpen() { return !!screenEl; },
    get pauseOpen() { return !!pauseEl; },
    get deathOpen() { return !!deathEl; },
    get screenType() { return screenType; },
  };
})();
