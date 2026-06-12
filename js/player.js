// Player: Minecraft-accurate per-tick physics (20 TPS), AABB collision with step-up,
// raycast targeting, mining (hardness formula), placing, health/hunger/air, inventory.
// Constants per minecraft.wiki + decompiled-source values (see research notes).
'use strict';

const GRAVITY = 0.08, V_DRAG = 0.98, JUMP_VY = 0.42;
const PLAYER_W = 0.6, PLAYER_H = 1.8, EYE_STAND = 1.62, EYE_SNEAK = 1.54;
const STEP_HEIGHT = 0.6;
const REACH_SURVIVAL = 4.5, REACH_CREATIVE = 5.0;

class Player {
  constructor(world, mode) {
    this.world = world;
    this.mode = mode || 'survival';
    this.x = 8; this.y = 80; this.z = 8;
    this.px = this.x; this.py = this.y; this.pz = this.z;
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.yaw = 0; this.pitch = 0;
    this.onGround = false;
    this.horizontalCollision = false;
    this.sprinting = false; this.sneaking = false;
    this.flying = false;
    this.inWater = false; this.inLava = false; this.eyeInWater = false;
    this.health = 20; this.hunger = 20; this.saturation = 5;
    this.exhaustion = 0; this.air = 300;
    this.foodTimer = 0; this.starveTimer = 0;
    this.fallDistance = 0;
    this.invuln = 0; this.burnTicks = 0; this.fireTimer = 0;
    this.dead = false;
    this.spawn = [8, 80, 8];
    this.inventory = new Array(36).fill(null);
    this.selected = 0;
    this.cursorItem = null;        // item held by mouse in UI
    this.breakPos = null; this.breakProgress = 0; this.breakCooldown = 0;
    this.placeCooldown = 0;
    this.jumpCooldown = 0;
    this.eatTicks = 0;
    this.bobPhase = 0; this.bobAmp = 0;
    this.eyeOffset = EYE_STAND; this.prevEyeOffset = EYE_STAND;
    this.lastJumpPress = -100;       // for double-tap fly toggle
    this.lastFwdPress = -100;        // for double-tap sprint
    this.tickCount = 0;
    this.stepDist = 0;
    this.lastDamageFlash = 0;        // consumed by UI
    this.events = [];                // {type, ...} consumed by Game/UI
  }

  heldItem() { return this.inventory[this.selected]; }
  heldItemDef() {
    const it = this.heldItem();
    return it ? Items[it.id] : null;
  }

  // ---------- inventory ----------
  addItem(id, count, dur) {
    const def = Items[id];
    if (!def) return count;
    let left = count;
    const max = def.stack;
    if (max > 1) {
      for (let i = 0; i < 36 && left > 0; i++) {
        const s = this.inventory[i];
        if (s && s.id === id && s.count < max) {
          const add = Math.min(max - s.count, left);
          s.count += add; left -= add;
        }
      }
    }
    for (let i = 0; i < 36 && left > 0; i++) {
      if (!this.inventory[i]) {
        const add = Math.min(max, left);
        this.inventory[i] = { id, count: add };
        if (dur !== undefined) this.inventory[i].dur = dur;
        left -= add;
      }
    }
    return left;
  }

  consumeHeld(n = 1) {
    if (this.mode === 'creative') return;
    const it = this.heldItem();
    if (!it) return;
    it.count -= n;
    if (it.count <= 0) this.inventory[this.selected] = null;
  }

  dropHeld(all = false) {
    const it = this.heldItem();
    if (!it) return;
    const n = all ? it.count : 1;
    const d = this.lookDir();
    Entities.spawnItem(this.world, this.x + d.x * 0.5, this.y + EYE_STAND - 0.3, this.z + d.z * 0.5,
      it.id, n, it.dur, [d.x * 0.25 + (Math.random() - 0.5) * 0.04, d.y * 0.25 + 0.08, d.z * 0.25 + (Math.random() - 0.5) * 0.04], 40);
    it.count -= n;
    if (it.count <= 0) this.inventory[this.selected] = null;
  }

  // ---------- geometry helpers ----------
  box(x = this.x, y = this.y, z = this.z) {
    const hw = PLAYER_W / 2;
    return { minX: x - hw, maxX: x + hw, minY: y, maxY: y + PLAYER_H, minZ: z - hw, maxZ: z + hw };
  }

  lookDir() {
    const cp = Math.cos(this.pitch);
    return new THREE.Vector3(Math.cos(this.yaw) * cp, Math.sin(this.pitch), Math.sin(this.yaw) * cp);
  }

  eyePos(alpha = 1) {
    return new THREE.Vector3(
      MCUtil.lerp(this.px, this.x, alpha),
      MCUtil.lerp(this.py, this.y, alpha) + MCUtil.lerp(this.prevEyeOffset, this.eyeOffset, alpha),
      MCUtil.lerp(this.pz, this.z, alpha));
  }

  // collide one axis: returns clipped delta
  collideAxis(box, d, axis) {
    const w = this.world;
    if (d === 0) return 0;
    const eps = 1e-7;
    const [lo, hi] = axis === 0 ? [box.minX, box.maxX] : axis === 1 ? [box.minY, box.maxY] : [box.minZ, box.maxZ];
    const y0 = Math.floor(box.minY), y1 = Math.floor(box.maxY - eps);
    const x0 = Math.floor(box.minX), x1 = Math.floor(box.maxX - eps);
    const z0 = Math.floor(box.minZ), z1 = Math.floor(box.maxZ - eps);
    if (d > 0) {
      const from = Math.floor(hi - eps), to = Math.floor(hi + d);
      for (let c = from; c <= to; c++) {
        for (let a = (axis === 0 ? y0 : x0); a <= (axis === 0 ? y1 : x1); a++) {
          for (let b = (axis === 2 ? y0 : z0); b <= (axis === 2 ? y1 : z1); b++) {
            let bx, by, bz;
            if (axis === 0) { bx = c; by = a; bz = b; }
            else if (axis === 1) { bx = a; by = c; bz = b; }
            else { bx = a; by = b; bz = c; }
            if (Blocks[w.getBlock(bx, by, bz)].solid) {
              d = Math.min(d, c - hi - eps);
              if (d < 0) d = 0;
              return d;
            }
          }
        }
      }
    } else {
      const from = Math.floor(lo + eps), to = Math.floor(lo + d);
      for (let c = from; c >= to; c--) {
        for (let a = (axis === 0 ? y0 : x0); a <= (axis === 0 ? y1 : x1); a++) {
          for (let b = (axis === 2 ? y0 : z0); b <= (axis === 2 ? y1 : z1); b++) {
            let bx, by, bz;
            if (axis === 0) { bx = c; by = a; bz = b; }
            else if (axis === 1) { bx = a; by = c; bz = b; }
            else { bx = a; by = b; bz = c; }
            if (Blocks[w.getBlock(bx, by, bz)].solid) {
              d = Math.max(d, c + 1 - lo + eps);
              if (d > 0) d = 0;
              return d;
            }
          }
        }
      }
    }
    return d;
  }

  boxCollides(box) {
    const eps = 1e-7;
    const w = this.world;
    for (let by = Math.floor(box.minY); by <= Math.floor(box.maxY - eps); by++) {
      for (let bx = Math.floor(box.minX); bx <= Math.floor(box.maxX - eps); bx++) {
        for (let bz = Math.floor(box.minZ); bz <= Math.floor(box.maxZ - eps); bz++) {
          if (Blocks[w.getBlock(bx, by, bz)].solid) return true;
        }
      }
    }
    return false;
  }

  // sneak edge protection: shrink horizontal movement that would leave ground
  clampSneak(dx, dz) {
    const step = 0.05;
    const onLedge = (tx, tz) => {
      const b = this.box(this.x + tx, this.y, this.z + tz);
      b.minY -= 0.6; b.maxY = b.minY + 0.6 - 1e-7;
      return this.boxCollides(b); // true = there IS ground below
    };
    let nx = dx;
    while (nx !== 0 && !onLedge(nx, 0)) {
      if (nx < step && nx >= -step) nx = 0;
      else nx -= Math.sign(nx) * step;
    }
    let nz = dz;
    while (nz !== 0 && !onLedge(nx, nz)) {
      if (nz < step && nz >= -step) nz = 0;
      else nz -= Math.sign(nz) * step;
    }
    return [nx, nz];
  }

  move(dx, dy, dz) {
    const w = this.world;
    if (this.sneaking && this.onGround && !this.flying) {
      [dx, dz] = this.clampSneak(dx, dz);
    }
    const origDx = dx, origDz = dz;
    let box = this.box();
    // Y first
    const cdy = this.collideAxis(box, dy, 1);
    this.y += cdy;
    const landed = dy < 0 && cdy > dy;
    box = this.box();
    // X
    let cdx = this.collideAxis(box, dx, 0);
    this.x += cdx;
    box = this.box();
    // Z
    let cdz = this.collideAxis(box, dz, 2);
    this.z += cdz;

    let hitX = cdx !== dx, hitZ = cdz !== dz;
    // step-up: retry from pre-move with a 0.6 lift when blocked horizontally on ground
    if ((hitX || hitZ) && (this.onGround || landed || this.inWater || this.inLava)) {
      const sx = this.x - cdx, sz = this.z - cdz, sy = this.y;
      // undo horizontal move
      this.x = sx; this.z = sz;
      let b2 = this.box();
      const up = this.collideAxis(b2, STEP_HEIGHT, 1);
      this.y += up;
      b2 = this.box();
      const sdx = this.collideAxis(b2, origDx, 0);
      this.x += sdx;
      b2 = this.box();
      const sdz = this.collideAxis(b2, origDz, 2);
      this.z += sdz;
      b2 = this.box();
      const down = this.collideAxis(b2, -up, 1);
      this.y += down;
      const stepGain = sdx * sdx + sdz * sdz;
      const flatGain = cdx * cdx + cdz * cdz;
      if (stepGain > flatGain + 1e-9) {
        hitX = sdx !== origDx; hitZ = sdz !== origDz;
        cdx = sdx; cdz = sdz;
      } else {
        // revert step attempt
        this.y = sy; this.x = sx + cdx; this.z = sz + cdz;
      }
    }

    this.horizontalCollision = hitX || hitZ;
    if (hitX) this.vx = 0;
    if (hitZ) this.vz = 0;
    if (cdy !== dy) {
      if (dy < 0) this.onGround = true;
      this.vy = 0;
    } else {
      this.onGround = false;
    }
    return [cdx, cdy, cdz];
  }

  fluidAt(shrink = 0.1) {
    // check AABB cells for water/lava
    const b = this.box();
    b.minX += shrink; b.maxX -= shrink; b.minZ += shrink; b.maxZ -= shrink;
    b.maxY = b.minY + PLAYER_H * 0.8;
    let water = false, lava = false;
    for (let by = Math.floor(b.minY); by <= Math.floor(b.maxY); by++) {
      for (let bx = Math.floor(b.minX); bx <= Math.floor(b.maxX); bx++) {
        for (let bz = Math.floor(b.minZ); bz <= Math.floor(b.maxZ); bz++) {
          const id = this.world.getBlock(bx, by, bz);
          if (id === B.WATER) water = true;
          else if (id === B.LAVA) lava = true;
        }
      }
    }
    return [water, lava];
  }

  applyDamage(n, source) {
    if (this.dead) return;
    if (this.mode === 'creative' && source !== 'void') return;
    if (this.invuln > 0 && source !== 'void') return;
    this.invuln = 10;
    this.health -= n;
    this.lastDamageFlash = 1;
    Sfx.hurt();
    if (this.health <= 0) {
      this.health = 0;
      this.die();
    }
  }

  die() {
    this.dead = true;
    // scatter inventory
    for (let i = 0; i < 36; i++) {
      const it = this.inventory[i];
      if (it) {
        Entities.spawnItem(this.world, this.x, this.y + 0.8, this.z, it.id, it.count, it.dur,
          [(Math.random() - 0.5) * 0.3, Math.random() * 0.2 + 0.1, (Math.random() - 0.5) * 0.3], 20);
        this.inventory[i] = null;
      }
    }
    this.cursorItem = null;
    this.events.push({ type: 'death' });
  }

  respawn() {
    this.dead = false;
    this.health = 20; this.hunger = 20; this.saturation = 5;
    this.exhaustion = 0; this.air = 300; this.fallDistance = 0;
    this.burnTicks = 0; this.invuln = 20;
    this.x = this.spawn[0]; this.y = this.spawn[1]; this.z = this.spawn[2];
    this.px = this.x; this.py = this.y; this.pz = this.z;
    this.vx = this.vy = this.vz = 0;
    this.flying = false;
  }

  addExhaustion(n) {
    if (this.mode === 'creative') return;
    this.exhaustion += n;
    while (this.exhaustion >= 4) {
      this.exhaustion -= 4;
      if (this.saturation > 0) this.saturation = Math.max(0, this.saturation - 1);
      else this.hunger = Math.max(0, this.hunger - 1);
    }
  }

  // ---------- the 20 TPS tick ----------
  tick(input) {
    const w = this.world;
    this.tickCount++;
    this.px = this.x; this.py = this.y; this.pz = this.z;
    this.prevEyeOffset = this.eyeOffset;
    if (this.invuln > 0) this.invuln--;
    if (this.breakCooldown > 0) this.breakCooldown--;
    if (this.placeCooldown > 0) this.placeCooldown--;
    if (this.jumpCooldown > 0) this.jumpCooldown--;
    if (this.dead) return;

    // fluid state
    const [water, lava] = this.fluidAt();
    const wasInWater = this.inWater;
    this.inWater = water; this.inLava = lava;
    if (water && !wasInWater && this.vy < -0.2) Sfx.splash();
    const eyeY = this.y + this.eyeOffset;
    const eyeBlock = w.getBlock(Math.floor(this.x), Math.floor(eyeY), Math.floor(this.z));
    this.eyeInWater = eyeBlock === B.WATER;

    // sneaking / sprinting
    this.sneaking = input.sneak && !this.flying;
    const wantFwd = input.fwd;
    if (input.fwdPressed) {
      if (this.tickCount - this.lastFwdPress < 7) input.sprintKey = true;
      this.lastFwdPress = this.tickCount;
    }
    if (input.sprintKey && wantFwd && !this.sneaking && (this.hunger > 6 || this.mode === 'creative')) {
      this.sprinting = true;
    }
    if (!wantFwd || this.sneaking || (this.mode === 'survival' && this.hunger <= 6)) {
      this.sprinting = false;
    }

    // creative fly toggle (double-tap space)
    if (input.jumpPressed && this.mode === 'creative') {
      if (this.tickCount - this.lastJumpPress < 7) {
        this.flying = !this.flying;
        this.vy = 0;
      }
      this.lastJumpPress = this.tickCount;
    }

    // eye height
    this.eyeOffset = this.sneaking ? EYE_SNEAK : EYE_STAND;

    // movement input -> world-space direction
    let ix = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    let iz = (input.fwd ? 1 : 0) - (input.back ? 1 : 0);
    const ilen = Math.hypot(ix, iz);
    if (ilen > 0) { ix /= ilen; iz /= ilen; }
    const fx = Math.cos(this.yaw), fz = Math.sin(this.yaw);
    const rx = -Math.sin(this.yaw), rz = Math.cos(this.yaw);
    let dirX = fx * iz + rx * ix;
    let dirZ = fz * iz + rz * ix;

    let M = this.sprinting ? 1.3 : this.sneaking ? 0.3 : 1.0;
    M *= 0.98; // input scale

    const prevX = this.x, prevZ = this.z;

    if (this.flying) {
      const accel = 0.049 * (this.sprinting ? 2 : 1);
      this.vx += dirX * accel * (ilen > 0 ? 1 : 0);
      this.vz += dirZ * accel * (ilen > 0 ? 1 : 0);
      if (input.jump) this.vy += 0.15;
      if (input.sneak) this.vy -= 0.15;
      this.move(this.vx, this.vy, this.vz);
      this.vx *= 0.91; this.vz *= 0.91; this.vy *= 0.6;
      if (this.onGround) this.flying = false;
      this.fallDistance = 0;
    } else if (this.inWater || this.inLava) {
      const drag = this.inLava ? 0.5 : 0.8;
      const accel = 0.02 * M;
      this.vx += dirX * accel;
      this.vz += dirZ * accel;
      if (input.jump) this.vy += 0.04;
      const beforeVy = this.vy;
      this.move(this.vx, this.vy, this.vz);
      this.vx *= drag; this.vz *= drag;
      this.vy = this.vy * drag - 0.02;
      // hop out of water at edges: if blocked horizontally and the space 0.6 up is free
      if (this.horizontalCollision) {
        const b = this.box(this.x, this.y + 0.6, this.z);
        b.maxY = b.minY + PLAYER_H;
        if (!this.boxCollides(b)) this.vy = 0.3;
      }
      this.fallDistance = 0;
      this.addExhaustion(0.01 * Math.hypot(this.x - prevX, this.z - prevZ));
      void beforeVy;
    } else {
      // normal land/air movement
      let accel, drag;
      if (this.onGround) {
        const below = w.getBlock(Math.floor(this.x), Math.floor(this.y - 0.5), Math.floor(this.z));
        const slip = Blocks[below] ? Blocks[below].slipperiness : 0.6;
        accel = 0.1 * M * Math.pow(0.6 / slip, 3);
        drag = slip * 0.91;
      } else {
        accel = 0.02 * M;
        drag = 0.91;
      }
      if (input.jump && this.onGround && this.jumpCooldown <= 0) {
        this.vy = JUMP_VY;
        this.jumpCooldown = 10;
        if (this.sprinting) {
          this.vx += Math.cos(this.yaw) * 0.2;
          this.vz += Math.sin(this.yaw) * 0.2;
          this.addExhaustion(0.2);
        } else {
          this.addExhaustion(0.05);
        }
      }
      if (ilen > 0) {
        this.vx += dirX * accel;
        this.vz += dirZ * accel;
      }
      const yBefore = this.y;
      this.move(this.vx, this.vy, this.vz);
      const dy = this.y - yBefore;
      this.vx *= drag; this.vz *= drag;
      this.vy = (this.vy - GRAVITY) * V_DRAG;
      // fall distance
      if (dy < 0) this.fallDistance -= dy;
      if (this.onGround) {
        if (this.fallDistance > 3 && this.mode === 'survival') {
          const dmg = Math.floor(this.fallDistance - 3);
          if (dmg > 0) this.applyDamage(dmg, 'fall');
        }
        this.fallDistance = 0;
      }
      if (this.sprinting && this.onGround) {
        this.addExhaustion(0.1 * Math.hypot(this.x - prevX, this.z - prevZ));
      }
    }

    // velocity epsilon
    if (Math.abs(this.vx) < 0.005) this.vx = 0;
    if (Math.abs(this.vy) < 0.005) this.vy = 0;
    if (Math.abs(this.vz) < 0.005) this.vz = 0;

    // footsteps + view bob
    const speed = Math.hypot(this.x - prevX, this.z - prevZ);
    const targetAmp = (this.onGround && speed > 0.012 && !this.flying) ? Math.min(1, speed * 5) : 0;
    this.bobAmp += (targetAmp - this.bobAmp) * 0.4;
    this.bobPhase += speed * 1.7;
    this.stepDist += speed;
    if (this.stepDist > 1.8 && this.onGround) {
      this.stepDist = 0;
      const below = w.getBlock(Math.floor(this.x), Math.floor(this.y - 0.5), Math.floor(this.z));
      if (below !== B.AIR) Sfx.step(below);
    }

    // ---- environment damage ----
    if (this.mode === 'survival') {
      // lava
      if (this.inLava) {
        this.applyDamage(4, 'lava');
        this.burnTicks = 300;
      } else if (this.burnTicks > 0) {
        if (this.inWater) { this.burnTicks = 0; Sfx.fizz(); }
        else {
          this.burnTicks--;
          if (this.burnTicks % 20 === 0 && this.burnTicks > 0) this.applyDamage(1, 'fire');
        }
      }
      // cactus contact
      const b = this.box();
      outer:
      for (let by = Math.floor(b.minY - 0.1); by <= Math.floor(b.maxY); by++) {
        for (let bx = Math.floor(b.minX - 0.1); bx <= Math.floor(b.maxX + 0.1); bx++) {
          for (let bz = Math.floor(b.minZ - 0.1); bz <= Math.floor(b.maxZ + 0.1); bz++) {
            if (w.getBlock(bx, by, bz) === B.CACTUS) { this.applyDamage(1, 'cactus'); break outer; }
          }
        }
      }
      // drowning
      if (this.eyeInWater) {
        this.air--;
        if (this.air <= -20) { this.air = 0; this.applyDamage(2, 'drown'); if (this.health > 0) Sfx.bubble(); }
      } else {
        this.air = Math.min(300, this.air + 5);
      }
      // regen / starvation
      if (this.hunger >= 18 && this.health < 20) {
        this.foodTimer++;
        if (this.foodTimer >= 80) {
          this.foodTimer = 0;
          this.health = Math.min(20, this.health + 1);
          this.addExhaustion(6);
        }
      } else if (this.hunger <= 0) {
        this.starveTimer++;
        if (this.starveTimer >= 80) {
          this.starveTimer = 0;
          if (this.health > 1) this.applyDamage(1, 'starve');
        }
      } else {
        this.foodTimer = 0; this.starveTimer = 0;
      }
    }
    // void
    if (this.y < -16 && this.tickCount % 10 === 0) {
      this.invuln = 0;
      this.applyDamage(4, 'void');
    }

    // ---- eating ----
    const heldDef = this.heldItemDef();
    if (input.use && heldDef && heldDef.food && this.hunger < 20 && this.mode === 'survival') {
      this.eatTicks++;
      if (this.eatTicks % 5 === 0) Sfx.eat();
      if (this.eatTicks >= 32) {
        this.eatTicks = 0;
        this.hunger = Math.min(20, this.hunger + heldDef.food);
        this.saturation = Math.min(this.hunger, this.saturation + heldDef.saturation);
        this.consumeHeld();
        Sfx.burp();
      }
    } else {
      this.eatTicks = 0;
    }

    // ---- mining ----
    this.handleMining(input);
    // ---- placing / using ----
    if (input.use && this.placeCooldown <= 0 && !(heldDef && heldDef.food && this.mode === 'survival' && this.hunger < 20)) {
      this.tryUse();
    }
  }

  raycast() {
    const reach = this.mode === 'creative' ? REACH_CREATIVE : REACH_SURVIVAL;
    const o = this.eyePos(1);
    const d = this.lookDir();
    return Player.raycastWorld(this.world, o, d, reach);
  }

  static raycastWorld(world, o, d, maxDist) {
    let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
    const stepX = d.x > 0 ? 1 : -1, stepY = d.y > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    const tDeltaX = d.x !== 0 ? Math.abs(1 / d.x) : Infinity;
    const tDeltaY = d.y !== 0 ? Math.abs(1 / d.y) : Infinity;
    const tDeltaZ = d.z !== 0 ? Math.abs(1 / d.z) : Infinity;
    let tMaxX = d.x !== 0 ? ((d.x > 0 ? x + 1 - o.x : o.x - x) * tDeltaX) : Infinity;
    let tMaxY = d.y !== 0 ? ((d.y > 0 ? y + 1 - o.y : o.y - y) * tDeltaY) : Infinity;
    let tMaxZ = d.z !== 0 ? ((d.z > 0 ? z + 1 - o.z : o.z - z) * tDeltaZ) : Infinity;
    let face = [0, 0, 0];
    let t = 0;
    for (let i = 0; i < 256; i++) {
      const id = world.getBlock(x, y, z);
      if (id !== B.AIR && id !== B.WATER && id !== B.LAVA) {
        const blk = Blocks[id];
        if (blk.renderType === 'cross' || blk.renderType === 'torch') {
          // reduced box test
          const lo = 0.2, hi = 0.8, top = blk.renderType === 'torch' ? 0.65 : 0.8;
          const hit = Player.rayBox(o, d, x + lo, y, z + lo, x + hi, y + top, z + hi);
          if (hit && hit.t <= maxDist) {
            return { x, y, z, id, face: hit.face, t: hit.t };
          }
        } else {
          return { x, y, z, id, face, t };
        }
      }
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        x += stepX; t = tMaxX; tMaxX += tDeltaX; face = [-stepX, 0, 0];
      } else if (tMaxY < tMaxZ) {
        y += stepY; t = tMaxY; tMaxY += tDeltaY; face = [0, -stepY, 0];
      } else {
        z += stepZ; t = tMaxZ; tMaxZ += tDeltaZ; face = [0, 0, -stepZ];
      }
      if (t > maxDist) return null;
    }
    return null;
  }

  static rayBox(o, d, minX, minY, minZ, maxX, maxY, maxZ) {
    let tmin = -Infinity, tmax = Infinity, face = [0, 0, 0];
    const axes = [['x', minX, maxX, [1, 0, 0]], ['y', minY, maxY, [0, 1, 0]], ['z', minZ, maxZ, [0, 0, 1]]];
    for (const [ax, lo, hi, n] of axes) {
      const od = o[ax], dd = d[ax];
      if (Math.abs(dd) < 1e-9) {
        if (od < lo || od > hi) return null;
        continue;
      }
      let t1 = (lo - od) / dd, t2 = (hi - od) / dd;
      let f = dd > 0 ? [-n[0], -n[1], -n[2]] : n;
      if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
      if (t1 > tmin) { tmin = t1; face = f; }
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
    if (tmin < 0) return null;
    return { t: tmin, face };
  }

  canHarvest(blk) {
    if (!blk.requiredTier) return true;
    const it = this.heldItemDef();
    return !!(it && it.toolClass === blk.toolClass && it.tier >= blk.requiredTier);
  }

  miningDamagePerTick(blk) {
    if (blk.hardness < 0) return 0;
    if (blk.hardness === 0) return 2; // instant
    const it = this.heldItemDef();
    let speed = (it && it.toolClass && it.toolClass === blk.toolClass) ? it.speed : 1;
    if (this.eyeInWater) speed /= 5;
    if (!this.onGround) speed /= 5;
    let dmg = speed / blk.hardness;
    dmg /= this.canHarvest(blk) ? 30 : 100;
    return dmg;
  }

  handleMining(input) {
    if (!input.attack || this.dead) {
      this.breakPos = null;
      this.breakProgress = 0;
      return;
    }
    const hit = this.raycast();
    if (!hit) {
      this.breakPos = null; this.breakProgress = 0;
      if (input.attackPressed) Renderer.swing();
      return;
    }
    if (input.attackPressed) Renderer.swing();
    const posKey = `${hit.x},${hit.y},${hit.z}`;
    if (this.breakPos !== posKey) {
      this.breakPos = posKey;
      this.breakProgress = 0;
    }
    if (this.breakCooldown > 0) return;
    const blk = Blocks[hit.id];
    if (this.mode === 'creative') {
      this.breakBlock(hit.x, hit.y, hit.z, hit.id, false);
      this.breakCooldown = 5;
      Renderer.swing();
      return;
    }
    if (blk.hardness < 0) return; // bedrock
    this.breakProgress += this.miningDamagePerTick(blk);
    if (this.tickCount % 4 === 0) { Sfx.dig(hit.id); Renderer.swing(); }
    if (this.breakProgress >= 1) {
      this.breakBlock(hit.x, hit.y, hit.z, hit.id, true);
      this.breakProgress = 0;
      this.breakPos = null;
      this.breakCooldown = 6; // delay before next block (minecraft.wiki/w/Breaking)
    }
  }

  breakBlock(x, y, z, id, withDrops) {
    const w = this.world;
    const blk = Blocks[id];
    // furnace contents spill
    if (id === B.FURNACE || id === B.FURNACE_LIT) {
      const be = w.blockEntities.get(`${x},${y},${z}`);
      if (be) {
        for (const slot of ['input', 'fuel', 'output']) {
          if (be[slot]) Entities.spawnItem(w, x + 0.5, y + 0.5, z + 0.5, be[slot].id, be[slot].count, be[slot].dur);
        }
      }
    }
    w.setBlock(x, y, z, B.AIR, 0);
    // ice melts back to water when something is below
    if (id === B.ICE && Blocks[w.getBlock(x, y - 1, z)].solid) {
      w.setBlock(x, y, z, B.WATER, 0);
    }
    Renderer.spawnBreakParticles(w, x, y, z, id);
    Sfx.breakBlock(id);
    if (withDrops && this.mode === 'survival' && this.canHarvest(blk)) {
      const drops = blockDrops(id, Math.random);
      for (const d of drops) {
        Entities.spawnItem(w, x + 0.3 + Math.random() * 0.4, y + 0.3, z + 0.3 + Math.random() * 0.4, d.id, d.count);
      }
    }
    if (this.mode === 'survival') {
      this.addExhaustion(0.005);
      // tool durability
      const it = this.heldItem();
      const def = this.heldItemDef();
      if (it && def && def.type === 'tool' && blk.hardness > 0) {
        if (it.dur === undefined) it.dur = def.durability;
        it.dur -= def.toolClass === 'sword' ? 2 : 1;
        if (it.dur <= 0) {
          this.inventory[this.selected] = null;
          Sfx.toolBreak();
        }
      }
    }
  }

  tryUse() {
    const w = this.world;
    const hit = this.raycast();
    if (!hit) return;
    // interactive blocks
    if (!this.sneaking) {
      if (hit.id === B.CRAFTING_TABLE) { this.events.push({ type: 'openCrafting' }); this.placeCooldown = 4; return; }
      if (hit.id === B.FURNACE || hit.id === B.FURNACE_LIT) {
        this.events.push({ type: 'openFurnace', pos: [hit.x, hit.y, hit.z] });
        this.placeCooldown = 4;
        return;
      }
    }
    // place a block
    const it = this.heldItem();
    if (!it) return;
    const blk = Blocks[it.id];
    if (!blk || it.id === B.AIR || !Items[it.id] || Items[it.id].type !== 'block') return;

    let px = hit.x, py = hit.y, pz = hit.z;
    const targetBlk = Blocks[hit.id];
    if (!targetBlk.replaceable) {
      px += hit.face[0]; py += hit.face[1]; pz += hit.face[2];
    }
    if (py < 0 || py >= WORLD_H) return;
    const cur = w.getBlock(px, py, pz);
    if (cur !== B.AIR && !Blocks[cur].replaceable && !Blocks[cur].isPlant) return;

    // placement support rules
    const below = w.getBlock(px, py - 1, pz);
    if (blk.renderType === 'torch' && !Blocks[below].solid) return;
    if (blk.isPlant) {
      const need = it.id === B.DEAD_BUSH ? [B.SAND] : [B.GRASS, B.DIRT, B.SNOWY_GRASS];
      if (!need.includes(below)) return;
    }
    if (it.id === B.CACTUS) {
      if (!(below === B.SAND || below === B.CACTUS)) return;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (Blocks[w.getBlock(px + dx, py, pz + dz)].solid) return;
      }
    }
    // don't place inside the player
    if (blk.solid) {
      const bb = this.box();
      if (bb.maxX > px && bb.minX < px + 1 && bb.maxY > py && bb.minY < py + 1 && bb.maxZ > pz && bb.minZ < pz + 1) return;
    }
    // facing meta for furnace
    let meta = 0;
    if (it.id === B.FURNACE) {
      const dx = this.x - (px + 0.5), dz = this.z - (pz + 0.5);
      if (Math.abs(dx) > Math.abs(dz)) meta = dx > 0 ? 1 : 3;
      else meta = dz > 0 ? 2 : 0;
    }
    if (Blocks[cur].isPlant && cur !== B.AIR) w.popBlock(px, py, pz);
    w.setBlock(px, py, pz, it.id, meta);
    if (it.id === B.FURNACE) w.getBlockEntity(px, py, pz);
    Sfx.place(it.id);
    Renderer.swing();
    this.consumeHeld();
    this.placeCooldown = 4;
  }

  // middle-click pick block
  pickBlock() {
    const hit = this.raycast();
    if (!hit) return;
    let id = hit.id;
    if (id === B.FURNACE_LIT) id = B.FURNACE;
    if (id === B.SNOWY_GRASS) id = B.GRASS;
    // find in hotbar
    for (let i = 0; i < 9; i++) {
      if (this.inventory[i] && this.inventory[i].id === id) { this.selected = i; return; }
    }
    if (this.mode === 'creative') {
      this.inventory[this.selected] = { id, count: 64 };
    } else {
      for (let i = 9; i < 36; i++) {
        if (this.inventory[i] && this.inventory[i].id === id) {
          const tmp = this.inventory[this.selected];
          this.inventory[this.selected] = this.inventory[i];
          this.inventory[i] = tmp;
          return;
        }
      }
    }
  }

  serialize() {
    return {
      x: this.x, y: this.y, z: this.z, yaw: this.yaw, pitch: this.pitch,
      health: this.health, hunger: this.hunger, saturation: this.saturation,
      air: this.air, inventory: this.inventory, selected: this.selected,
      spawn: this.spawn, mode: this.mode, flying: this.flying,
    };
  }

  static deserialize(world, data) {
    const p = new Player(world, data.mode);
    Object.assign(p, {
      x: data.x, y: data.y, z: data.z, yaw: data.yaw || 0, pitch: data.pitch || 0,
      health: data.health, hunger: data.hunger, saturation: data.saturation,
      air: data.air, selected: data.selected || 0, spawn: data.spawn || [data.x, data.y, data.z],
      flying: data.flying || false,
    });
    p.inventory = data.inventory || new Array(36).fill(null);
    p.px = p.x; p.py = p.y; p.pz = p.z;
    return p;
  }
}
