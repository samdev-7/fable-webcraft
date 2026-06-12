// Rendering: Three.js scene, custom voxel shaders (sky/block light + AO + fog),
// day/night sky with sun/moon/stars/clouds, selection box, crack overlay,
// break particles, first-person held item.
'use strict';

const Renderer = (() => {
  let renderer, scene, camera;
  let matSolid, matLiquid, crackMat;
  let selBox, crackMesh;
  let celestial, sunMesh, moonMesh, stars, starsMat, cloudMesh, cloudTexture;
  let overlayScene, overlayCamera, heldGroup, heldMesh = null, heldItemId = null;
  let swingT = 1, equipT = 1;
  let baseFov = 70, fovMult = 1, fovMultTarget = 1;
  let renderDist = 8;
  const particles = [];
  let particleMesh, particleGeo;
  const MAX_PARTICLES = 300;

  const VSH = `
    attribute vec3 aLight;
    #ifdef LIQUID
    attribute vec2 aAnim;
    varying vec2 vAnim;
    #endif
    varying vec2 vUv;
    varying vec3 vLight;
    varying float vDist;
    void main() {
      vUv = uv;
      vLight = aLight;
      #ifdef LIQUID
      vAnim = aAnim;
      #endif
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vDist = length(mv.xyz);
      gl_Position = projectionMatrix * mv;
    }`;

  const FSH = `
    uniform sampler2D uAtlas;
    uniform float uNightSub;
    uniform vec3 uFogColor;
    uniform float uFogStart, uFogEnd;
    uniform float uWaterFrame;
    #ifdef ENTITY
    uniform vec2 uEntityLight;
    #endif
    varying vec2 vUv;
    varying vec3 vLight;
    varying float vDist;
    #ifdef LIQUID
    varying vec2 vAnim;
    #endif
    void main() {
      vec2 uv = vUv;
      #ifdef LIQUID
      if (vAnim.x > 0.5 && uWaterFrame > 0.5) uv.x += 1.0/16.0;
      #endif
      vec4 tex = texture2D(uAtlas, uv);
      #ifndef LIQUID
      if (tex.a < 0.5) discard;
      #endif
      #ifdef ENTITY
      float skyRaw = uEntityLight.x;
      float blockRaw = uEntityLight.y;
      #else
      float skyRaw = vLight.x;
      float blockRaw = vLight.y;
      #endif
      float skyL = max(skyRaw * 15.0 - uNightSub, 0.0);
      float lvl = max(skyL, blockRaw * 15.0) / 15.0;
      float br = lvl / (4.0 - 3.0 * lvl);          // classic brightness curve
      br = max(br, 0.02);
      vec3 col = tex.rgb * (br * vLight.z);
      float fog = smoothstep(uFogStart, uFogEnd, vDist);
      col = mix(col, uFogColor, fog);
      float alpha = tex.a;
      #ifdef LIQUID
      alpha *= vAnim.y;
      #endif
      gl_FragColor = vec4(col, alpha);
    }`;

  function makeUniforms() {
    return {
      uAtlas: { value: Textures.texture },
      uNightSub: { value: 0 },
      uFogColor: { value: new THREE.Color(0xc0d8ff) },
      uFogStart: { value: 100 },
      uFogEnd: { value: 140 },
      uWaterFrame: { value: 0 },
    };
  }
  const sharedUniformsList = [];

  function makeMaterial(defines, opts) {
    const u = makeUniforms();
    sharedUniformsList.push(u);
    return new THREE.ShaderMaterial(Object.assign({
      uniforms: u,
      vertexShader: VSH,
      fragmentShader: FSH,
      defines,
    }, opts));
  }

  function makeEntityMaterial() {
    const u = makeUniforms();
    u.uEntityLight = { value: new THREE.Vector2(1, 0) };
    sharedUniformsList.push(u);
    return new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: VSH,
      fragmentShader: FSH,
      defines: { ENTITY: 1 },
    });
  }

  // ---------- sky helpers ----------
  function smoothNoise(seed, x, y, cells, size) {
    const cs = size / cells;
    const gx = x / cs, gy = y / cs;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const v = (i, j) => MCUtil.hash2(seed, ((i % cells) + cells) % cells, ((j % cells) + cells) % cells);
    return MCUtil.lerp(MCUtil.lerp(v(x0, y0), v(x0 + 1, y0), sx), MCUtil.lerp(v(x0, y0 + 1), v(x0 + 1, y0 + 1), sx), sy);
  }

  function buildSky() {
    celestial = new THREE.Group();
    scene.add(celestial);

    const sunCanvas = document.createElement('canvas');
    sunCanvas.width = sunCanvas.height = 32;
    let c2 = sunCanvas.getContext('2d');
    c2.fillStyle = 'rgba(255,255,210,1)';
    c2.fillRect(4, 4, 24, 24);
    c2.fillStyle = 'rgba(255,255,160,0.6)';
    c2.fillRect(0, 0, 32, 32);
    const sunTex = new THREE.CanvasTexture(sunCanvas);
    sunTex.magFilter = THREE.NearestFilter;
    sunMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 18),
      new THREE.MeshBasicMaterial({ map: sunTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })
    );
    sunMesh.position.set(100, 0, 0);
    celestial.add(sunMesh);

    const moonCanvas = document.createElement('canvas');
    moonCanvas.width = moonCanvas.height = 32;
    c2 = moonCanvas.getContext('2d');
    c2.fillStyle = '#d8d8e8';
    c2.fillRect(6, 6, 20, 20);
    c2.fillStyle = '#b8b8c8';
    c2.fillRect(10, 10, 6, 6); c2.fillRect(18, 16, 5, 5); c2.fillRect(12, 20, 4, 3);
    const moonTex = new THREE.CanvasTexture(moonCanvas);
    moonTex.magFilter = THREE.NearestFilter;
    moonMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(11, 11),
      new THREE.MeshBasicMaterial({ map: moonTex, transparent: true, depthWrite: false, fog: false })
    );
    moonMesh.position.set(-100, 0, 0);
    celestial.add(moonMesh);

    // stars
    const starPos = [];
    const rng = MCUtil.mulberry32(777);
    for (let i = 0; i < 700; i++) {
      const t = rng() * Math.PI * 2, p = Math.acos(rng() * 2 - 1);
      const r = 95;
      starPos.push(r * Math.sin(p) * Math.cos(t), r * Math.sin(p) * Math.sin(t), r * Math.cos(p));
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    starsMat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.5, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false });
    stars = new THREE.Points(starGeo, starsMat);
    celestial.add(stars);

    // clouds: each texture pixel = one 12x12 cell
    const cc = document.createElement('canvas');
    cc.width = cc.height = 256;
    const cctx = cc.getContext('2d');
    const img = cctx.createImageData(256, 256);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
      const v = smoothNoise(31337, x, y, 32, 256) * 0.65 + smoothNoise(7331, x, y, 96, 256) * 0.35;
      const on = v > 0.62;
      const i = (y * 256 + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = 255;
      img.data[i + 3] = on ? 255 : 0;
    }
    cctx.putImageData(img, 0, 0);
    cloudTexture = new THREE.CanvasTexture(cc);
    cloudTexture.magFilter = THREE.NearestFilter;
    cloudTexture.minFilter = THREE.NearestFilter;
    cloudTexture.wrapS = cloudTexture.wrapT = THREE.RepeatWrapping;
    const cloudSize = 1800;
    cloudTexture.repeat.set(cloudSize / (12 * 256), cloudSize / (12 * 256));
    cloudMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(cloudSize, cloudSize),
      new THREE.MeshBasicMaterial({ map: cloudTexture, transparent: true, opacity: 0.8, depthWrite: false, fog: false, side: THREE.DoubleSide })
    );
    cloudMesh.rotation.x = -Math.PI / 2;
    cloudMesh.position.y = 130;
    cloudMesh.renderOrder = 2;
    scene.add(cloudMesh);
  }

  // MC celestial angle (skewed so day is longer than the raw fraction)
  function celestialAngle(time) {
    let f = time / 24000 - 0.25;
    if (f < 0) f += 1;
    const f1 = 1 - (Math.cos(f * Math.PI) + 1) / 2;
    return f + (f1 - f) / 3;
  }

  const DAY_SKY = new THREE.Color(0x78a7ff);
  const DAY_FOG = new THREE.Color(0xc0d8ff);
  const tmpSky = new THREE.Color(), tmpFog = new THREE.Color(), tmpSunset = new THREE.Color();
  let fogDim = 1; // darkens fog/sky underground (classic cave/void fog feel)

  function updateSky(world, camPos, cameraIn) {
    // dim fog by sky light at the camera (smoothed)
    const camSky = world.getSky(Math.floor(camPos.x), Math.floor(camPos.y), Math.floor(camPos.z));
    const dimTarget = MCUtil.clamp(camSky / 15, 0.02, 1);
    fogDim += (dimTarget - fogDim) * 0.06;
    const angle = celestialAngle(world.time);
    const cosA = Math.cos(angle * Math.PI * 2);
    const skyFactor = MCUtil.clamp(cosA * 2 + 0.5, 0, 1);
    const nightSub = (1 - skyFactor) * 11;

    const theta = angle * Math.PI * 2 + Math.PI / 2;
    celestial.position.copy(camPos);
    celestial.rotation.z = theta - Math.PI / 2;
    sunMesh.lookAt(camPos);
    moonMesh.lookAt(camPos);

    // star brightness
    let sb = MCUtil.clamp(1 - (cosA * 2 + 0.25), 0, 1);
    starsMat.opacity = sb * sb * 0.7;

    // sky + fog colors (MC day/night multipliers)
    tmpSky.copy(DAY_SKY);
    tmpFog.copy(DAY_FOG);
    const fr = skyFactor * 0.94 + 0.06, fb = skyFactor * 0.91 + 0.09;
    tmpSky.r *= fr; tmpSky.g *= fr; tmpSky.b *= fb;
    tmpFog.r *= fr; tmpFog.g *= fr; tmpFog.b *= fb;

    // sunset/sunrise tint band
    if (cosA >= -0.4 && cosA <= 0.4) {
      const f3 = cosA / 0.4 * 0.5 + 0.5;
      const a = 1 - (1 - Math.sin(f3 * Math.PI)) * 0.99;
      const alpha = a * a * 0.6;
      tmpSunset.setRGB(f3 * 0.3 + 0.7, f3 * f3 * 0.7 + 0.2, 0.2);
      tmpFog.lerp(tmpSunset, alpha);
      tmpSky.lerp(tmpSunset, alpha * 0.5);
    }

    tmpFog.multiplyScalar(fogDim);
    tmpSky.multiplyScalar(fogDim);

    let fogStart = renderDist * 16 * 0.7, fogEnd = renderDist * 16 * 0.98;
    if (cameraIn === B.WATER) {
      tmpFog.setRGB(0.02 + skyFactor * 0.1, 0.06 + skyFactor * 0.12, 0.35 + skyFactor * 0.3);
      fogStart = 4; fogEnd = 28;
      tmpSky.copy(tmpFog);
    } else if (cameraIn === B.LAVA) {
      tmpFog.setRGB(0.6, 0.1, 0.0);
      fogStart = 0; fogEnd = 2.2;
      tmpSky.copy(tmpFog);
    }

    scene.background = tmpSky;
    const wf = Math.floor(world.gameTick / 8) % 2;
    for (const u of sharedUniformsList) {
      u.uNightSub.value = nightSub;
      u.uFogColor.value.copy(tmpFog);
      u.uFogStart.value = fogStart;
      u.uFogEnd.value = fogEnd;
      u.uWaterFrame.value = wf;
    }

    // clouds drift west, pattern fixed in world space
    cloudMesh.position.x = camPos.x;
    cloudMesh.position.z = camPos.z;
    const drift = world.gameTick * 0.03;
    const period = 12 * 256;
    cloudTexture.offset.x = ((camPos.x - drift) % period) / period;
    cloudTexture.offset.y = (-(camPos.z) % period) / period;
    cloudMesh.material.opacity = 0.75;
    const cl = 0.2 + skyFactor * 0.8; // clouds darken at night
    cloudMesh.material.color.setRGB(cl, cl, cl);

    sunMesh.visible = cameraIn !== B.WATER && cameraIn !== B.LAVA;
    moonMesh.visible = sunMesh.visible;
    stars.visible = sunMesh.visible;
    cloudMesh.visible = sunMesh.visible;
    return { skyFactor, nightSub };
  }

  // ---------- chunk meshes ----------
  function setChunkMesh(chunk, kind, buf, material) {
    if (!chunk.meshes) chunk.meshes = {};
    const old = chunk.meshes[kind];
    if (old) {
      scene.remove(old);
      old.geometry.dispose();
      chunk.meshes[kind] = null;
    }
    if (!buf) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2));
    g.setAttribute('aLight', new THREE.Float32BufferAttribute(buf.light, 3));
    if (buf.anim) g.setAttribute('aAnim', new THREE.Float32BufferAttribute(buf.anim, 2));
    g.setIndex(buf.index);
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, material);
    mesh.position.set(chunk.cx * 16, 0, chunk.cz * 16);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    if (kind === 'liquid') mesh.renderOrder = 1;
    chunk.meshes[kind] = mesh;
    scene.add(mesh);
  }

  function buildChunkMeshes(world, chunk) {
    const res = Mesher.meshChunk(world, chunk);
    setChunkMesh(chunk, 'solid', res.solid, matSolid);
    setChunkMesh(chunk, 'liquid', res.liquid, matLiquid);
    chunk.dirty = false;
  }

  function updateChunks(world, pcx, pcz, budgetMs) {
    const t0 = performance.now();
    // light updates mark meshes dirty
    if (world.dirtyLight.size) {
      for (const key of world.dirtyLight) {
        const c = world.chunks.get(key);
        if (c) c.dirty = true;
      }
      world.dirtyLight.clear();
    }
    const cands = [];
    for (const c of world.chunks.values()) {
      const dist = Math.max(Math.abs(c.cx - pcx), Math.abs(c.cz - pcz));
      const vis = dist <= renderDist;
      if (c.meshes) {
        if (c.meshes.solid) c.meshes.solid.visible = vis;
        if (c.meshes.liquid) c.meshes.liquid.visible = vis;
      }
      if (vis && c.dirty && c.state >= ST_LIT && world.neighborsAtLeast(c.cx, c.cz, ST_LIT)) {
        cands.push([dist, c]);
      }
    }
    cands.sort((a, b) => a[0] - b[0]);
    let built = 0;
    for (const [, c] of cands) {
      if (performance.now() - t0 > budgetMs && built > 0) break;
      buildChunkMeshes(world, c);
      built++;
    }
    return built;
  }

  function removeChunk(chunk) {
    if (!chunk.meshes) return;
    for (const kind of ['solid', 'liquid']) {
      const m = chunk.meshes[kind];
      if (m) { scene.remove(m); m.geometry.dispose(); }
    }
    chunk.meshes = null;
  }

  // ---------- selection + crack ----------
  function buildSelection() {
    const g = new THREE.BoxGeometry(1.002, 1.002, 1.002);
    const edges = new THREE.EdgesGeometry(g);
    selBox = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6 }));
    selBox.visible = false;
    scene.add(selBox);

    crackMat = new THREE.ShaderMaterial({
      uniforms: {
        uAtlas: { value: Textures.texture },
        uTile: { value: new THREE.Vector2(2 / 16, 1 - 4 / 16) },
      },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `uniform sampler2D uAtlas; uniform vec2 uTile; varying vec2 vUv;
        void main(){ vec4 t = texture2D(uAtlas, uTile + vUv/16.0); if (t.a < 0.1) discard; gl_FragColor = vec4(t.rgb, t.a*0.8); }`,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    crackMesh = new THREE.Mesh(new THREE.BoxGeometry(1.004, 1.004, 1.004), crackMat);
    crackMesh.visible = false;
    scene.add(crackMesh);
  }

  function setSelection(pos, blockId) {
    if (!pos) { selBox.visible = false; return; }
    selBox.visible = true;
    let cy = 0.5, sy = 1.002;
    const blk = Blocks[blockId];
    if (blk && blk.renderType === 'cross') { sy = 0.75; cy = 0.375; }
    if (blk && blk.renderType === 'torch') { sy = 0.64; cy = 0.32; }
    selBox.scale.set(1, sy / 1.002, 1);
    selBox.position.set(pos[0] + 0.5, pos[1] + cy, pos[2] + 0.5);
  }

  function setCrack(pos, stage) {
    if (!pos || stage === null || stage < 0) { crackMesh.visible = false; return; }
    crackMesh.visible = true;
    crackMesh.position.set(pos[0] + 0.5, pos[1] + 0.5, pos[2] + 0.5);
    const idx = 50 + MCUtil.clamp(stage, 0, 9); // crack tiles start at atlas index 50
    crackMat.uniforms.uTile.value.set((idx % 16) / 16, 1 - (Math.floor(idx / 16) + 1) / 16);
  }

  // ---------- particles ----------
  function initParticles() {
    particleGeo = new THREE.BufferGeometry();
    const pos = new Float32Array(MAX_PARTICLES * 4 * 3);
    const corner = new Float32Array(MAX_PARTICLES * 4 * 2);
    const uv = new Float32Array(MAX_PARTICLES * 4 * 2);
    const bright = new Float32Array(MAX_PARTICLES * 4);
    const index = [];
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const vi = i * 4;
      index.push(vi, vi + 1, vi + 2, vi, vi + 2, vi + 3);
    }
    particleGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    particleGeo.setAttribute('aCorner', new THREE.BufferAttribute(corner, 2));
    particleGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    particleGeo.setAttribute('aBright', new THREE.BufferAttribute(bright, 1));
    particleGeo.setIndex(index);
    particleGeo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uAtlas: { value: Textures.texture }, uFogColor: { value: new THREE.Color(0xc0d8ff) } },
      vertexShader: `
        attribute vec2 aCorner; attribute float aBright;
        varying vec2 vUv; varying float vBright;
        void main(){
          vUv = uv; vBright = aBright;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          mv.xy += aCorner;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D uAtlas; varying vec2 vUv; varying float vBright;
        void main(){
          vec4 t = texture2D(uAtlas, vUv);
          if (t.a < 0.5) discard;
          gl_FragColor = vec4(t.rgb * vBright, 1.0);
        }`,
    });
    particleMesh = new THREE.Mesh(particleGeo, mat);
    particleMesh.frustumCulled = false;
    scene.add(particleMesh);
  }

  function spawnBreakParticles(world, x, y, z, blockId, count = 20) {
    const blk = Blocks[blockId];
    if (!blk || !blk.tex) return;
    const tile = blk.tex.side;
    const sky = world.getSky(x, y, z) / 15, bl = world.getBlockLight(x, y, z) / 15;
    const nightSub = matSolid.uniforms.uNightSub.value;
    const lvl = Math.max(Math.max(sky * 15 - nightSub, 0), bl * 15) / 15;
    const bright = Math.max(lvl / (4 - 3 * lvl), 0.05);
    for (let i = 0; i < count; i++) {
      if (particles.length >= MAX_PARTICLES) particles.shift();
      const u0 = (tile[0] + 0.125 + Math.random() * 0.625) / 16;
      const v0 = 1 - (tile[1] + 0.125 + Math.random() * 0.625) / 16;
      particles.push({
        x: x + 0.2 + Math.random() * 0.6, y: y + 0.2 + Math.random() * 0.6, z: z + 0.2 + Math.random() * 0.6,
        vx: (Math.random() - 0.5) * 4, vy: Math.random() * 4 + 1, vz: (Math.random() - 0.5) * 4,
        life: 0.4 + Math.random() * 0.5,
        size: 0.06 + Math.random() * 0.06,
        u: u0, v: v0, bright,
      });
    }
  }

  function updateParticles(dt) {
    const pos = particleGeo.attributes.position.array;
    const corner = particleGeo.attributes.aCorner.array;
    const uv = particleGeo.attributes.uv.array;
    const bright = particleGeo.attributes.aBright.array;
    let n = 0;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      p.vy -= 16 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (n < MAX_PARTICLES) {
        const vi = n * 4;
        const px = p.x, py = p.y, pz = p.z;
        const offs = [[-p.size, -p.size], [p.size, -p.size], [p.size, p.size], [-p.size, p.size]];
        const du = 2 / 256; // ~2px of atlas
        const uvc = [[p.u, p.v - du], [p.u + du, p.v - du], [p.u + du, p.v], [p.u, p.v]];
        for (let k = 0; k < 4; k++) {
          pos[(vi + k) * 3] = px; pos[(vi + k) * 3 + 1] = py; pos[(vi + k) * 3 + 2] = pz;
          corner[(vi + k) * 2] = offs[k][0]; corner[(vi + k) * 2 + 1] = offs[k][1];
          uv[(vi + k) * 2] = uvc[k][0]; uv[(vi + k) * 2 + 1] = uvc[k][1];
          bright[vi + k] = p.bright;
        }
        n++;
      }
    }
    particleGeo.attributes.position.needsUpdate = true;
    particleGeo.attributes.aCorner.needsUpdate = true;
    particleGeo.attributes.uv.needsUpdate = true;
    particleGeo.attributes.aBright.needsUpdate = true;
    particleGeo.setDrawRange(0, n * 6);
  }

  // ---------- held item ----------
  let heldMat = null;
  function setHeldItem(itemId) {
    if (itemId === heldItemId) return;
    heldItemId = itemId;
    equipT = 0;
  }

  function rebuildHeldMesh() {
    if (heldMesh) {
      heldGroup.remove(heldMesh);
      if (heldMesh.geometry) heldMesh.geometry.dispose();
      heldMesh = null;
    }
    if (heldItemId === null || heldItemId === undefined) return;
    const blk = Blocks[heldItemId];
    if (blk && blk.tex && blk.renderType !== 'cross' && blk.renderType !== 'torch') {
      if (!heldMat) heldMat = makeEntityMaterial();
      heldMesh = new THREE.Mesh(Mesher.buildBlockGeometry(heldItemId, 1), heldMat);
      heldMesh.scale.set(0.42, 0.42, 0.42);
      heldMesh.position.set(0.72, -0.62, -1.05);
      heldMesh.rotation.set(0, Math.PI / 4 + 0.15, 0);
    } else {
      const canvas = Textures.itemCanvas(heldItemId);
      const tex = new THREE.CanvasTexture(canvas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.5, side: THREE.DoubleSide });
      heldMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), mat);
      heldMesh.position.set(0.85, -0.55, -1.3);
      heldMesh.rotation.set(0.1, -Math.PI / 8, 0.1);
      heldMesh._tintable = mat;
    }
    if (heldMesh) heldGroup.add(heldMesh);
  }
  let heldBuilt = null;

  function swing() { swingT = 0; }

  function updateHeld(dt, world, eyePos, bobPhase, bobAmp) {
    if (heldBuilt !== heldItemId && equipT >= 0.5) { rebuildHeldMesh(); heldBuilt = heldItemId; }
    swingT = Math.min(1, swingT + dt / 0.3);
    equipT = Math.min(1, equipT + dt / 0.3);
    heldGroup.position.set(0, 0, 0);
    heldGroup.rotation.set(0, 0, 0);
    // equip slide
    let yOff = 0;
    if (equipT < 0.5) yOff = -equipT * 2 * 0.6;
    else yOff = -(1 - equipT) * 2 * 0.6;
    // swing arc
    if (swingT < 1) {
      const s = Math.sin(swingT * Math.PI);
      heldGroup.rotation.x = -s * 0.9;
      heldGroup.rotation.y = -s * 0.4;
      heldGroup.position.z = -s * 0.25;
      heldGroup.position.y = -s * 0.2;
    }
    heldGroup.position.y += yOff + Math.abs(Math.sin(bobPhase)) * 0.03 * bobAmp - 0.02 * bobAmp;
    heldGroup.position.x += Math.sin(bobPhase) * 0.03 * bobAmp;
    // lighting from world at eye
    const sky = world.getSky(Math.floor(eyePos.x), Math.floor(eyePos.y), Math.floor(eyePos.z)) / 15;
    const bl = world.getBlockLight(Math.floor(eyePos.x), Math.floor(eyePos.y), Math.floor(eyePos.z)) / 15;
    if (heldMat) heldMat.uniforms.uEntityLight.value.set(sky, bl);
    if (heldMesh && heldMesh._tintable) {
      const nightSub = matSolid.uniforms.uNightSub.value;
      const lvl = Math.max(Math.max(sky * 15 - nightSub, 0), bl * 15) / 15;
      const br = Math.max(lvl / (4 - 3 * lvl), 0.04);
      heldMesh._tintable.color.setRGB(br, br, br);
    }
  }

  // ---------- main ----------
  function init(canvas) {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(baseFov, window.innerWidth / window.innerHeight, 0.05, 1000);

    matSolid = makeMaterial({}, {});
    matLiquid = makeMaterial({ LIQUID: 1 }, { transparent: true, side: THREE.DoubleSide });

    overlayScene = new THREE.Scene();
    overlayCamera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 10);
    heldGroup = new THREE.Group();
    overlayScene.add(heldGroup);

    buildSky();
    buildSelection();
    initParticles();

    window.addEventListener('resize', () => {
      renderer.setSize(window.innerWidth, window.innerHeight);
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      overlayCamera.aspect = camera.aspect;
      overlayCamera.updateProjectionMatrix();
    });
  }

  function setRenderDistance(d) { renderDist = d; }
  function setFov(f) { baseFov = f; }

  function render(world, eyePos, pitch, yaw, dt, opts) {
    fovMultTarget = opts.fovMult || 1;
    fovMult += (fovMultTarget - fovMult) * Math.min(1, dt * 10);
    camera.fov = baseFov * fovMult;
    camera.updateProjectionMatrix();

    camera.position.copy(eyePos);
    // view bob
    if (opts.bobAmp > 0) {
      const bp = opts.bobPhase;
      const right = new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw));
      camera.position.addScaledVector(right, Math.sin(bp) * 0.04 * opts.bobAmp);
      camera.position.y += -Math.abs(Math.cos(bp)) * 0.055 * opts.bobAmp + 0.02 * opts.bobAmp;
    }
    camera.rotation.order = 'YXZ';
    camera.rotation.set(pitch, -yaw - Math.PI / 2, 0);

    const cameraIn = opts.cameraIn || B.AIR;
    updateSky(world, camera.position, cameraIn);
    updateParticles(dt);
    updateHeld(dt, world, eyePos, opts.bobPhase || 0, opts.bobAmp || 0);

    renderer.autoClear = true;
    renderer.render(scene, camera);
    if (opts.showHeld !== false) {
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(overlayScene, overlayCamera);
      renderer.autoClear = true;
    }
  }

  return {
    init, render, updateChunks, removeChunk, setSelection, setCrack,
    spawnBreakParticles, setHeldItem, swing, setRenderDistance, setFov,
    makeEntityMaterial, buildChunkMeshes,
    get scene() { return scene; },
    get camera() { return camera; },
    get matSolid() { return matSolid; },
    get renderDist() { return renderDist; },
  };
})();
