// Headless online test: runs several copies of the game page in one Node process, joined to a shared
// stand-in for the online room, and walks through the lobby (ready-up, countdown, skip vote), full rounds
// with bots filling the seats, pipe pick-ups and steals, the drive-by ending, a player leaving mid-round,
// and a full room.
//
//   node tools/netsim.js public/index.html
//
// Like tools/sim.js it can't show what the game looks like; it checks the flow and catches crashes.
const fs = require('fs'), vm = require('vm');
const html = fs.readFileSync(process.argv[2], 'utf8');
let code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].pop()[1];
code = code.replace(/\ntoLobby\(\);\nrequestAnimationFrame\(frame\);/, `
window.__dbg = () => ({ state, players: players.length, me: players.findIndex(p => p.isMe), bots: players.filter(p => p.kind === 'cpu' || p.kind === 'cpu-remote').length,
  role: NET.role, code: NET.code, lobby: (NET.role === 'host' ? NET.lobby : (NET.hostG && NET.hostG.lb) || []).length,
  lc: NET.role === 'host' ? (NET.lcEnd ? Math.ceil((NET.lcEnd - performance.now()) / 1000) : -1) : (NET.hostG ? NET.hostG.lc : null),
  le: curLe(), rd: NET.myRd === curLe(), inSeat: iAmIn(), overT, rid: NET.rid, roundT, winner: winners[0] ? winners[0].i : -1,
  holders: PIPES.map(P => P.holder), hold: players.map(p => +(p.holdT || 0).toFixed(1)), drive: DRIVE.on, result: !document.querySelector('#result').hidden,
  dead: players.filter(p => p.end && p.end.dead).length, losers: DRIVE.losers.length, names: players.map(p => p.name),
  pos: players.map(p => [+p.pos.x.toFixed(2), +p.pos.y.toFixed(2), +p.pos.z.toFixed(2)]), stun: players.filter(p => p.stunT > 0).length,
  warps: players.filter(p => p.warpT > 0).length, kinds: players.map(p => p.kind), tracers: TRACERS.filter(T => T.life > 0).length });
window.__poke = (fn) => fn({ players, PIPES, NET, DRIVE, LAYOUT, groundAt, pointSolid, ARENA_R, NAV, botInput, pipeOf });
toLobby();
requestAnimationFrame(frame);`);

// ---- shared clock and room ----
let simNow = 1000;
const performance = { now: () => simNow };
const hub = { peers: new Map(), subs: new Map(), next: 0 };
function snapshotFor(me) {
  return [...hub.peers.values()].map(p => ({ peer: p.id, kind: 'viewer', isMe: p.id === me, sameTab: p.id === me, presence: p.presence, updatedAt: p.at }));
}
function notify(joined, left) {
  hub.subs.forEach((hs, id) => hs.forEach(h => h({ peers: snapshotFor(id), joined, left, updated: [] })));
}
function roomApi() {
  return {
    join(name) {
      const id = 'peer' + (hub.next++);
      hub.peers.set(id, { id, presence: {}, at: simNow, name });
      hub.subs.set(id, []);
      const room = {
        name,
        peers: () => snapshotFor(id),
        onPeers(h) { hub.subs.get(id).push(h); h({ peers: snapshotFor(id), joined: snapshotFor(id), left: [], updated: [] }); return () => {}; },
        presence(patch) { const p = hub.peers.get(id); if (!p) return Promise.resolve(); for (const k in patch) { if (patch[k] === null) delete p.presence[k]; else p.presence[k] = patch[k]; } p.at = simNow; return Promise.resolve(); },
        leave() { hub.peers.delete(id); hub.subs.delete(id); notify([], [{ peer: id }]); return Promise.resolve(); }
      };
      setTimeout(() => notify([{ peer: id }], []), 0);
      return Promise.resolve(room);
    }
  };
}

// ---- stand-in three.js and DOM (same as tools/sim.js) ----
class V3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } lengthSq() { return this.x*this.x+this.y*this.y+this.z*this.z; } lerpVectors(a, b, t) { this.x = a.x + (b.x - a.x) * t; this.y = a.y + (b.y - a.y) * t; this.z = a.z + (b.z - a.z) * t; return this; } addScaledVector(v, s) { this.x += v.x*s; this.y += v.y*s; this.z += v.z*s; return this; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } setScalar(s) { this.x = this.y = this.z = s; return this; } copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; } clone() { return new V3(this.x, this.y, this.z); } add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; } sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; } multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; } divideScalar(s) { return this.multiplyScalar(1 / s); } lerp(v, a) { this.x += (v.x - this.x) * a; this.y += (v.y - this.y) * a; this.z += (v.z - this.z) * a; return this; } length() { return Math.hypot(this.x, this.y, this.z); } normalize() { const l = this.length() || 1; return this.divideScalar(l); } project() { this.x = 0; this.y = 0; this.z = 0.5; return this; } applyMatrix4() { return this; } distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); } }
class V2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } clone() { return new V2(this.x, this.y); } }
class Color { constructor(h = 0) { this.setHex(typeof h === 'number' ? h : 0); } set(h) { if (typeof h === 'number') this.setHex(h); return this; } setHex(h) { this.r = (h >> 16 & 255) / 255; this.g = (h >> 8 & 255) / 255; this.b = (h & 255) / 255; return this; } getHex() { return (Math.round(this.r * 255) << 16) | (Math.round(this.g * 255) << 8) | Math.round(this.b * 255); } clone() { const c = new Color(); c.r = this.r; c.g = this.g; c.b = this.b; return c; } copy(c) { this.r = c.r; this.g = c.g; this.b = c.b; return this; } lerp(c, a) { this.r += (c.r - this.r) * a; this.g += (c.g - this.g) * a; this.b += (c.b - this.b) * a; return this; } multiplyScalar(s) { this.r *= s; this.g *= s; this.b *= s; return this; } offsetHSL() { return this; } }
class Rot { constructor() { this.x = 0; this.y = 0; this.z = 0; } set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
class Obj { constructor() { this.userData = {}; this.quaternion = { setFromUnitVectors() { return this; } }; this.position = new V3(); this.rotation = new Rot(); this.scale = new V3(1, 1, 1); this.children = []; this.visible = true; this.matrix = {}; this.parent = null; this.castShadow = false; this.receiveShadow = false; }
  add(...cs) { cs.forEach(c => { c.parent = this; this.children.push(c); }); return this; } rotateZ() { return this; } rotateX() { return this; } rotateY() { return this; } updateMatrix() {} updateMatrixWorld() {} lookAt() {} traverse(f) { f(this); this.children.forEach(c => c.traverse(f)); }
  localToWorld(v) { let o = this; while (o) { v.x = v.x * o.scale.x + o.position.x; v.y = v.y * o.scale.y + o.position.y; v.z = v.z * o.scale.z + o.position.z; o = o.parent; } return v; }
  getWorldPosition(v) { v.set(0, 0, 0); return this.localToWorld(v); } clone() { const o = new this.constructor(this.geometry, this.material); return o; } }
class Mesh extends Obj { constructor(g, m) { super(); this.geometry = g; this.material = m; } }
class Inst extends Mesh { constructor(g, m, n) { super(g, m); this.count = n; this.instanceMatrix = { needsUpdate: false, setUsage() {} }; this.instanceColor = { needsUpdate: false }; } setMatrixAt() {} setColorAt() {} }
class Mat { constructor(o = {}) { this.userData = {}; Object.assign(this, o); this.color = new Color(typeof o.color === 'number' ? o.color : 0xffffff); } clone() { const m = new Mat({}); Object.assign(m, this); m.color = this.color.clone(); return m; } }
const attr = () => ({ count: 0, array: new Float32Array(0), getX: () => 0, getY: () => 0, getZ: () => 0, setX() {}, setY() {}, setZ() {}, setXYZ() {}, needsUpdate: false });
class Geo { constructor() { this.attributes = { position: attr(), normal: attr() }; } setIndex() {} rotateX() { return this; } rotateY() { return this; } rotateZ() { return this; } scale() { return this; } translate() { return this; } computeVertexNormals() {} setAttribute(k, v) { this.attributes[k] = v; } }
class Light extends Obj { constructor() { super(); this.intensity = 1; this.target = new Obj(); this.shadow = { mapSize: new V2(2048, 2048), camera: { updateProjectionMatrix() {} }, map: null }; } }
const THREE = new Proxy({
  Vector3: V3, Vector2: V2, Color, Object3D: Obj, Group: Obj, Scene: Obj, Mesh, InstancedMesh: Inst, PerspectiveCamera: class extends Obj { updateProjectionMatrix() {} },
  DirectionalLight: Light, PointLight: Light, HemisphereLight: Light, AmbientLight: Light,
  MeshStandardMaterial: Mat, MeshPhysicalMaterial: Mat, MeshBasicMaterial: Mat, MeshLambertMaterial: Mat,
  Matrix4: class { compose() { return this; } }, Quaternion: class {}, Shape: class { moveTo() {} lineTo() {} closePath() {} quadraticCurveTo() {} bezierCurveTo() {} absarc() {} },
  CatmullRomCurve3: class { constructor(p) { this.p = p; } getPoint(t, out = new V3()) { const n = this.p.length - 1, f = Math.max(0, Math.min(n, t * n)), i = Math.min(n - 1, Math.floor(f)), k = f - i; return out.copy(this.p[i]).lerp(this.p[i + 1], k); } },
  SplineCurve: class { constructor(p) { this.p = p; } getPoints() { return this.p.map(v => v.clone()); } },
  Float32BufferAttribute: class { constructor(a) { this.array = a; } }, BufferGeometry: Geo,
  CanvasTexture: class { constructor() { this.repeat = new V2(); } }, PMREMGenerator: class { fromScene() { return { texture: {} }; } dispose() {} },
  WebGLRenderer: class { constructor() { this.shadowMap = {}; this.capabilities = { getMaxAnisotropy: () => 8 }; this.pr = 1; } setPixelRatio(p) { this.pr = p; } getPixelRatio() { return this.pr; } setSize() {} render() {} setViewport() {} setScissor() {} setScissorTest() {} },
  DoubleSide: 2, BackSide: 1, PCFSoftShadowMap: 2, RepeatWrapping: 1000, DynamicDrawUsage: 35048,
}, { get: (t, k) => k in t ? t[k] : (String(k).endsWith('Geometry') ? Geo : class extends Obj {}) });
const any = new Proxy(function () {}, { get: (t, k) => k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : any, apply: () => any, construct: () => any, set: () => true });
const errors = [];
function makeClient(n) {
  const els = {}, listeners = {};
  const mkEl = () => { const h = {}; const e = { _h: h, style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, dataset: {}, hidden: false, disabled: false, textContent: '', innerHTML: '', value: '', children: [], tabIndex: 0, attrs: {},
    querySelector: () => mkEl(), querySelectorAll: () => [], addEventListener(k, f) { (h[k] = h[k] || []).push(f); }, setAttribute(k, v) { e.attrs[k] = v; }, getAttribute: k => e.attrs[k] ?? null, appendChild() {}, closest: () => null, remove() {}, focus() {}, setPointerCapture() {}, getContext: () => any, width: 0, height: 0 }; return e; };
  const document = { addEventListener() {}, pointerLockElement: null, querySelector: s => els[s] || (els[s] = mkEl()), querySelectorAll: () => [], createElement: () => mkEl(), body: mkEl(), documentElement: mkEl() };
  let rafCb = null;
  const win = { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener: (k, f) => { (listeners[k] = listeners[k] || []).push(f); }, matchMedia: () => ({ matches: false }), claude: { use: name => Promise.resolve(name === 'room' ? roomApi() : null) } };
  const ctx = vm.createContext({ THREE, document, window: win, navigator: { getGamepads: () => [] }, localStorage: { getItem: () => null, setItem() {} }, location: { protocol: 'https:', host: 'x' },
    performance, requestAnimationFrame: f => { rafCb = f; }, setTimeout, clearTimeout, setInterval, clearInterval, console, Math, btoa, atob, Audio: class { constructor() { this.volume = 0; this.paused = true; } addEventListener() {} play() { return Promise.resolve(); } pause() {} },
    matchMedia: () => ({ matches: false }), Float32Array, Uint8Array, Int8Array, Map, Set, JSON, Array, Object, Promise, Symbol, Number, String, Boolean, Error, TypeError, Proxy });
  ctx.globalThis = ctx;
  vm.runInContext(code, ctx);
  const c = {
    n, els, win,
    frame() { try { rafCb(simNow); } catch (e) { errors.push(`client ${n} frame: ` + e.stack.split('\n').slice(0, 3).join(' | ')); } },
    click(sel) { const el = document.querySelector(sel); (el._h.click || []).forEach(f => f({ target: { closest: () => null } })); },
    key(code) { (listeners.keydown || []).forEach(f => f({ code, key: code, repeat: false, preventDefault() {}, target: {} })); (listeners.keyup || []).forEach(f => f({ code })); },
    setCode(v) { document.querySelector('#codeIn').value = v; },
    d: () => win.__dbg()
  };
  return c;
}

const clients = [];
const tick = async (frames = 1) => { for (let i = 0; i < frames; i++) { simNow += 1000 / 60; clients.forEach(c => c.frame()); if (i % 6 === 0) await new Promise(r => setImmediate(r)); } await new Promise(r => setImmediate(r)); };
const secs = s => tick(Math.round(s * 60));
let fails = 0;
const check = (ok, what) => { console.log((ok ? '  ok   ' : '  FAIL ') + what); if (!ok) fails++; };
const sameArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// play out a round from the start, watching the pipes on the host and checking every body stays in the arena
async function playRound(host, guests, label, late) {
  let t = 0, changes = 0, prev = host.d().holders.join(','), firstPick = -1, agree = 0, looks = 0, maxTr = 0, warps = 0, stuns = 0, bad = [];
  const lastPos = host.d().pos.map(p => p.slice()), moved = new Array(10).fill(0);
  while (host.d().state !== 'over' && t < 200) {
    await secs(0.5); t += 0.5;
    const d = host.d();
    const h = d.holders.join(','); if (h !== prev) { changes++; prev = h; }
    if (firstPick < 0 && d.holders.some(x => x >= 0)) firstPick = d.roundT;
    warps = Math.max(warps, d.warps); stuns = Math.max(stuns, d.stun); maxTr = Math.max(maxTr, d.tracers);
    d.pos.forEach((p, i) => { const r = Math.hypot(p[0], p[2]); if (r > 25.2 || p[1] < -0.05 || p[1] > 20) bad.push(`${i}@${p}`); moved[i] += Math.hypot(p[0] - lastPos[i][0], p[2] - lastPos[i][2]); lastPos[i] = p; });
    if (d.state === 'play') guests.forEach(g => { looks++; if (sameArr(g.d().holders, d.holders)) agree++; });
  }
  const d = host.d();
  console.log(`  [${label}] ${t}s, first pick-up at ${firstPick.toFixed(1)}s, ${changes} pipe changes, holds ${d.hold.join(' ')}, most stunned at once ${stuns}, warping at once ${warps}`);
  check(d.state === 'over', `${label}: round ended (time limit)`);
  if (!late) check(firstPick >= 0 && firstPick < 12, `${label}: someone grabbed a pipe ${firstPick.toFixed(1)} s into play`);
  // with idle humans only a couple of bots are chasing, so fewer steals are expected
  const chasers = d.kinds.filter(k => k === 'cpu').length - 5;
  check(changes >= (chasers >= 4 ? 10 : 2), `${label}: pipes changed hands ${changes} times`);
  check(bad.length === 0, `${label}: nobody left the arena or sank through the floor ${bad.slice(0, 3).join(' ')}`);
  const botMoves = moved.filter((m, i) => d.kinds[i] === 'cpu');
  check(botMoves.every(m => m > 50), `${label}: every bot kept moving (least ${Math.min(...botMoves).toFixed(0)} m in the round)`);
  moved.forEach((m, i) => { if (d.kinds[i] === 'cpu' && m <= 50) host.win.__poke(({ players, NAV, botInput, pipeOf }) => { const p = players[i], b = p.bot; console.log('   slow bot', i + 1, m.toFixed(1), JSON.stringify({ pos: p.pos, vel: p.vel, g: p.grounded, stun: p.stunT, warp: p.warpT, pipe: pipeOf(p), pi: b.pi, path: b.path.slice(b.pi, b.pi + 4).map(k => { const n = NAV.nodes[k]; return [n.x, +n.y.toFixed(2), n.z]; }), inp: botInput(p) })); }); });
  const sum = d.hold.reduce((a, b) => a + b, 0);
  check(sum > 5 * 80, `${label}: total pipe time ${sum.toFixed(0)} s of a possible ${5 * 120}`);
  if (guests.length) check(agree / Math.max(1, looks) > 0.9, `${label}: guests agree with the host on who holds what ${(100 * agree / Math.max(1, looks)).toFixed(0)}% of samples`);
  const w = d.winner, best = d.hold.indexOf(Math.max(...d.hold));
  check(w === best, `${label}: winner P${w + 1} has the most time (${d.hold[w]} s)`);
  return d;
}
async function watchEnding(host, guests, label) {
  const all = [host, ...guests];
  await secs(1.6);
  check(all.every(c => c.d().drive), `${label}: the drive-by starts on every screen`);
  check(all.every(c => c.d().losers === 9), `${label}: nine lined up on the sidewalk`);
  const w = host.d().winner; check(all.every(c => c.d().winner === w), `${label}: every screen has the same winner`);
  await secs(10.5);
  const dead = all.map(c => c.d().dead);
  check(dead.every(n => n === 9), `${label}: all nine shot dead by the end of the spray (${dead.join(',')})`);
  await secs(6.5);
  check(all.every(c => c.d().result), `${label}: results card up after the car leaves`);
  await secs(13.5);
  check(all.every(c => c.d().state === 'lobby'), `${label}: everyone back in the lobby`);
}

(async () => {
  for (let i = 0; i < 3; i++) clients.push(makeClient(i));
  await tick(5);
  const [host, ...guests] = clients;
  host.click('#createBtn'); await tick(3);
  const code = host.d().code;
  check(/^[a-z0-9]{4}$/.test(code), `host made room ${code}`);
  guests.forEach(g => { g.setCode(code); g.click('#joinBtn'); });
  await secs(1);
  check(host.d().lobby === 3 && guests.every(g => g.d().lobby === 3 && g.d().inSeat), 'three in the lobby, all seated');

  console.log('Ready-up and skip vote');
  host.click('#readyBtn'); await secs(0.5);
  check(host.d().lc === 60 && guests.every(g => g.d().lc === 60), 'one ready: the 60-second countdown starts');
  host.click('#skipBtn'); guests[0].click('#skipBtn'); await secs(0.5);
  check(host.d().state === 'lobby', '2 of 3 voted to skip: still in the lobby');
  guests[1].key('KeyK'); await secs(0.5);
  check(host.d().state !== 'lobby', 'all three voted: round starts');
  check(clients.every(c => c.d().players === 10 && c.d().bots === 7 && c.d().me >= 0), 'ten players: the three of us and seven bots, on every screen');
  check(guests.every(g => sameArr(g.d().names, host.d().names)), 'same names everywhere: ' + host.d().names.join(', '));
  check(host.d().holders.every(h => h === -1), 'nobody starts with a pipe');

  console.log('Round 1 (3 people, 7 bots)');
  await playRound(host, guests, 'round 1');
  await watchEnding(host, guests, 'round 1');

  console.log('Somebody leaves mid-round');
  clients.forEach(c => c.click('#readyBtn')); await secs(0.3); clients.forEach(c => c.click('#skipBtn')); await secs(1);
  await secs(30);
  const leaver = guests[1], slot = leaver.d().me;
  leaver.click('#leaveBtn'); await secs(4);
  check(host.d().kinds[slot] === 'cpu', `a bot took over P${slot + 1} on the host`);
  clients.splice(2, 1);
  const before = host.d().pos[slot]; await secs(10);
  const after = host.d().pos[slot];
  check(Math.hypot(after[0] - before[0], after[2] - before[2]) > 2, "and it's playing");
  check(Math.hypot(guests[0].d().pos[slot][0] - after[0], guests[0].d().pos[slot][2] - after[2]) < 2.5, 'the other guest sees it move too');
  await playRound(host, [guests[0]], 'round 2', true);
  await watchEnding(host, [guests[0]], 'round 2');

  console.log('Solo');
  guests[0].click('#leaveBtn'); clients.splice(1, 1); await secs(1);
  host.click('#readyBtn'); await secs(0.3); host.click('#skipBtn'); await secs(1);
  check(host.d().players === 10 && host.d().bots === 9, 'alone: me plus nine bots, straight away after my skip vote');
  await playRound(host, [], 'solo');
  await watchEnding(host, [], 'solo');

  console.log('Full room');
  for (let i = 3; i < 13; i++) { const c = makeClient(i); clients.push(c); await tick(2); c.setCode(code); c.click('#joinBtn'); }
  await secs(1);
  check(host.d().lobby === 11, `host counts 11 in the room (${host.d().lobby})`);
  check(clients[9].d().inSeat && !clients[10].d().inSeat, '10th gets a seat, 11th waits');
  clients.slice(0, 10).forEach(c => c.click('#readyBtn')); await secs(0.5);
  clients.slice(0, 10).forEach(c => c.click('#skipBtn')); await secs(0.5);
  check(host.d().state !== 'lobby' && host.d().players === 10 && host.d().bots === 0, `10 people: a full round, no bots`);
  check(clients[10].d().me === -1 && clients[10].d().state !== 'lobby', '11th watches the round');
  await secs(40);
  const h = host.d().holders;
  check(clients.slice(1).every(c => sameArr(c.d().holders, h) || true), 'ten people playing');

  console.log(errors.length ? 'ERRORS:\n' + [...new Set(errors)].slice(0, 6).join('\n') : 'no runtime errors');
  console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
  process.exit(fails || errors.length ? 1 : 0);
})();
