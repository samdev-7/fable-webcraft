// Non-player entities: dropped items, falling sand/gravel.
'use strict';

const Entities = (() => {
  const list = [];
  const spriteTexCache = {};

  function spriteTexture(itemId) {
    if (!spriteTexCache[itemId]) {
      const tex = new THREE.CanvasTexture(Textures.itemCanvas(itemId));
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      spriteTexCache[itemId] = tex;
    }
    return spriteTexCache[itemId];
  }

  function makeItemMesh(itemId) {
    const blk = Blocks[itemId];
    if (blk && blk.tex && blk.renderType !== 'cross' && blk.renderType !== 'torch') {
      const mat = Renderer.makeEntityMaterial();
      const mesh = new THREE.Mesh(Mesher.buildBlockGeometry(itemId, 0.25), mat);
      mesh._entityMat = mat;
      return mesh;
    }
    const mat = new THREE.MeshBasicMaterial({ map: spriteTexture(itemId), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), mat);
    mesh._tintMat = mat;
    return mesh;
  }

  function solidAt(world, x, y, z) {
    return Blocks[world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))].solid;
  }

  function spawnItem(world, x, y, z, id, count, dur, vel, pickupDelay = 10) {
    const e = {
      kind: 'item', id, count, dur,
      x, y, z, px: x, py: y, pz: z,
      vx: vel ? vel[0] : (Math.random() - 0.5) * 0.2,
      vy: vel ? vel[1] : 0.2,
      vz: vel ? vel[2] : (Math.random() - 0.5) * 0.2,
      age: 0, pickupDelay,
      mesh: makeItemMesh(id),
    };
    Renderer.scene.add(e.mesh);
    list.push(e);
    return e;
  }

  function spawnFalling(world, x, y, z, id) {
    const mat = Renderer.makeEntityMaterial();
    const mesh = new THREE.Mesh(Mesher.buildBlockGeometry(id, 1), mat);
    mesh._entityMat = mat;
    const e = {
      kind: 'falling', id,
      x: x + 0.5, y, z: z + 0.5, px: x + 0.5, py: y, pz: z + 0.5,
      vx: 0, vy: 0, vz: 0, age: 0, mesh,
    };
    Renderer.scene.add(e.mesh);
    list.push(e);
    return e;
  }

  function remove(e) {
    Renderer.scene.remove(e.mesh);
    if (e.mesh.geometry) e.mesh.geometry.dispose();
    const i = list.indexOf(e);
    if (i >= 0) list.splice(i, 1);
  }

  // 20 TPS tick
  function tick(world, player) {
    for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      e.age++;
      e.px = e.x; e.py = e.y; e.pz = e.z;

      if (e.kind === 'item') {
        if (e.pickupDelay > 0) e.pickupDelay--;
        // physics: gravity + drag, rest on ground
        const inWater = world.getBlock(Math.floor(e.x), Math.floor(e.y + 0.1), Math.floor(e.z)) === B.WATER;
        e.vy -= inWater ? 0.012 : 0.04;
        if (inWater) e.vy = Math.max(e.vy, -0.03);
        let nx = e.x + e.vx, ny = e.y + e.vy, nz = e.z + e.vz;
        if (e.vy < 0 && solidAt(world, e.x, ny, e.z)) {
          ny = Math.floor(e.y) + 0.001 > ny ? Math.floor(e.y) : ny;
          ny = Math.floor(e.y); // rest on cell floor
          e.vy = 0;
          e.vx *= 0.6; e.vz *= 0.6;
        }
        if (solidAt(world, nx, ny + 0.1, e.z)) { nx = e.x; e.vx = 0; }
        if (solidAt(world, nx, ny + 0.1, nz)) { nz = e.z; e.vz = 0; }
        e.x = nx; e.y = ny; e.z = nz;
        e.vx *= 0.98; e.vz *= 0.98; e.vy *= 0.98;
        // burn in lava
        if (world.getBlock(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)) === B.LAVA) { remove(e); continue; }
        // despawn after 5 min
        if (e.age > 6000) { remove(e); continue; }
        // pickup
        if (e.pickupDelay <= 0 && player && !player.dead) {
          const dx = e.x - player.x, dy = e.y - (player.y + 0.9), dz = e.z - player.z;
          if (dx * dx + dz * dz < 1.3 && Math.abs(dy) < 1.6) {
            const leftover = player.addItem(e.id, e.count, e.dur);
            if (leftover < e.count) {
              Sfx.pop();
              if (leftover <= 0) { remove(e); continue; }
              e.count = leftover;
            }
          }
        }
      } else if (e.kind === 'falling') {
        e.vy = (e.vy - 0.04) * 0.98;
        const ny = e.y + e.vy;
        const bx = Math.floor(e.x), bz = Math.floor(e.z);
        const cellBelow = Math.floor(ny - 0.001);
        if (Blocks[world.getBlock(bx, cellBelow, bz)].solid) {
          // land in the cell above the obstruction
          const landY = cellBelow + 1;
          const cur = world.getBlock(bx, landY, bz);
          if (cur === B.AIR || Blocks[cur].replaceable || Blocks[cur].isPlant) {
            if (Blocks[cur].isPlant) world.popBlock(bx, landY, bz);
            world.setBlock(bx, landY, bz, e.id, 0);
          } else {
            spawnItem(world, e.x, landY + 0.5, e.z, e.id, 1);
          }
          remove(e);
          continue;
        }
        if (ny < -32) { remove(e); continue; }
        e.y = ny;
      }
    }
  }

  // render interpolation + spin/hover + lighting
  function updateRender(world, alpha, t) {
    const nightSub = Renderer.matSolid.uniforms.uNightSub.value;
    for (const e of list) {
      const x = MCUtil.lerp(e.px, e.x, alpha);
      const y = MCUtil.lerp(e.py, e.y, alpha);
      const z = MCUtil.lerp(e.pz, e.z, alpha);
      if (e.kind === 'item') {
        const hover = Math.sin((e.age + alpha) * 0.1) * 0.06 + 0.2;
        e.mesh.position.set(x, y + hover, z);
        e.mesh.rotation.y = (e.age + alpha) * 0.06;
      } else {
        e.mesh.position.set(x, y + 0.5, z);
      }
      const sky = world.getSky(Math.floor(x), Math.floor(y + 0.3), Math.floor(z)) / 15;
      const bl = world.getBlockLight(Math.floor(x), Math.floor(y + 0.3), Math.floor(z)) / 15;
      if (e.mesh._entityMat) e.mesh._entityMat.uniforms.uEntityLight.value.set(sky, bl);
      if (e.mesh._tintMat) {
        const lvl = Math.max(Math.max(sky * 15 - nightSub, 0), bl * 15) / 15;
        const br = Math.max(lvl / (4 - 3 * lvl), 0.04);
        e.mesh._tintMat.color.setRGB(br, br, br);
      }
    }
  }

  function clear() {
    while (list.length) remove(list[0]);
  }

  return { list, spawnItem, spawnFalling, tick, updateRender, clear, remove };
})();
