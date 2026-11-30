/* Does the living brain actually work? Point it at the served page.
 *
 *     node verify.mjs http://localhost:8080/ [--vault <path>] [--exclude private]
 *
 * Drives real input events through the Chrome DevTools Protocol, because
 * `el.dispatchEvent(new MouseEvent(...))` bypasses hit-testing, pointer capture
 * and event retargeting -- exactly the machinery that breaks.
 *
 * Every check here failed on a real build at least once. The comments say how,
 * so you can tell a check that matters from a check that is decoration.
 *
 * Requires node 18+ (global fetch and WebSocket) and Chrome.
 */
import { spawn } from 'child_process';
import { mkdtempSync, rmSync, existsSync, readdirSync, statSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative, sep } from 'path';

const URL_ = process.argv[2];
if (!URL_) { console.error('usage: node verify.mjs <url> [--vault <path>] [--exclude <dir>]'); process.exit(2); }
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const VAULT = arg('--vault');
const EXCLUDE = (arg('--exclude') || 'private,personal').split(',').filter(Boolean);
const CDP = +(arg('--port') || 9422);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium',
].find((p) => { try { return existsSync(p); } catch { return false; } });
if (!CHROME) { console.error('no Chrome found'); process.exit(2); }

const profile = mkdtempSync(join(tmpdir(), 'lb-verify-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=' + CDP, '--user-data-dir=' + profile,
  /* Without this, Chrome (M111+) rejects the debugger socket because every
   * Node and Python client sends an Origin header. The failure surfaces as
   * "connection refused" or "no page target" -- nothing about the real cause,
   * and a retry loop will swallow it for minutes. */
  '--remote-allow-origins=*',
  '--no-first-run', '--allow-file-access-from-files', '--window-size=1500,1150',
], { stdio: 'ignore' });

for (let i = 0; i < 100; i++) {
  try { if ((await fetch(`http://127.0.0.1:${CDP}/json/version`)).ok) break; } catch {}
  await sleep(200);
}
const tab = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let msgId = 0; const pending = new Map(); const errs = []; const failedReqs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    errs.push((d.exception?.description || d.text || '').split('\n')[0]);
  }
  if (m.method === 'Runtime.consoleAPICalled' && /error|warning/.test(m.params.type))
    errs.push(m.params.type + ': ' + (m.params.args?.[0]?.value ?? ''));
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400)
    failedReqs.push(m.params.response.status + ' ' + m.params.response.url);
  const s = m.id && pending.get(m.id);
  if (s) { pending.delete(m.id); m.error ? s.rej(new Error(JSON.stringify(m.error))) : s.res(m.result); }
};
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => {
  const id = ++msgId; ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
};
const ev = async (x) => (await send('Runtime.evaluate',
  { expression: x, awaitPromise: true, returnByValue: true }))?.result?.value;

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
await send('Emulation.setDeviceMetricsOverride',
  { width: 1400, height: 1050, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url: URL_ });
await sleep(4500);

const rows = [];
const check = (label, ok, detail) => {
  rows.push({ label, ok });
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${label.padEnd(44)} ${detail ?? ''}`);
};
const mouse = (type, x, y, clickCount) => send('Input.dispatchMouseEvent', {
  type, x, y, button: 'left',
  buttons: type === 'mouseReleased' ? 0 : 1,
  clickCount: (type === 'mousePressed' || type === 'mouseReleased') ? (clickCount || 1) : 0,
});

/* Sampling a canvas. `getContext('webgl2', {preserveDrawingBuffer:true})` on a
 * canvas that already HAS a context returns the existing one and silently
 * ignores the attribute -- so readPixels gives all zeros, which reads as "this
 * layer draws nothing" on a perfectly good build. Copying through drawImage
 * inside a rAF is the reliable route from outside the app. */
const sample = async (sel) => await ev(`new Promise(r=>{requestAnimationFrame(()=>{
  const s=document.querySelector(${JSON.stringify(sel)}); if(!s){r(null);return;}
  const c=document.createElement('canvas'); c.width=s.width; c.height=s.height;
  const g=c.getContext('2d'); g.drawImage(s,0,0);
  const d=g.getImageData(0,0,c.width,c.height).data; let n=0,sig=0;
  for(let i=0;i<d.length;i+=4){const v=d[i]+d[i+1]+d[i+2];
    if(v>24){n++;sig=(sig+i*31+v)%2147483647;}}
  r([n,sig]);});})`);

const bodies = async () => await ev(`[...document.querySelectorAll('.nd,[data-id]')].map(e=>{
  const t=e.querySelector('.hit')||e, r=t.getBoundingClientRect();
  return {id:e.dataset.id, x:r.x+r.width/2, y:r.y+r.height/2, w:r.width, h:r.height};
}).filter(b=>b.w>0)`);
const onScreen = (b) => b.x > 90 && b.y > 90 && b.x < 1310 && b.y < 960;

console.log(`\n  ${URL_}\n`);

// 1 ── the layer stack
const canv = await ev("[...document.querySelectorAll('canvas')].map(c=>c.id||'(anon)').join(' ')");
const nCanv = (canv || '').split(' ').filter(Boolean).length;
const hasSvg = await ev("!!document.querySelector('svg')");
check('1 · layer stack present', nCanv >= 2 && hasSvg, `${nCanv} canvases + svg — ${canv}`);

// 2 ── the wire layer actually draws
const wire = await sample('canvas');
check('2 · wire/dendrite layer draws', wire && wire[0] > 3000, `${wire?.[0] ?? 'n/a'} lit samples`);

// 3 ── labels. A tier system puts tier-2 labels in the DOM at opacity 0, so
//      counting groups cannot fail. Count VISIBLE text as well.
const bs = await bodies();
const lettered = await ev(`[...document.querySelectorAll('.nd,[data-id]')]
  .filter(e=>{const t=e.querySelector('text,.label');
    return t && getComputedStyle(t).opacity!=='0' && (t.textContent||'').trim().length;}).length`);
check('3 · bodies present, and lettered', bs.length >= 5 && lettered >= 3,
      `${bs.length} bodies, ${lettered} with a visible label`);

// 4 ── traffic animates. Sample the RESTING view over many frames: traffic is
//      sparse by design and stands down during gestures, so two frames can
//      legitimately be empty on a correct build.
const tSel = nCanv >= 3 ? 'canvas:nth-of-type(3)' : 'canvas:last-of-type';
const shots = [];
for (let i = 0; i < 12; i++) { shots.push(await sample(tSel)); await sleep(150); }
const peak = Math.max(...shots.map((s) => s?.[0] ?? 0));
const distinct = new Set(shots.map((s) => s?.[1] ?? 0)).size;
check('4 · traffic animates', peak > 0 && distinct > 2,
      `peak ${peak} lit over 12 frames, ${distinct} distinct signatures`);

// 5/6 ── drag with tension, and the spring home
const grab = bs.filter(onScreen).sort((a, b) => b.w * b.h - a.w * a.h)[0];
if (!grab) check('5 · a body follows the cursor', false, 'no body on screen to grab');
else {
  const at = async () => (await bodies()).find((b) => b.id === grab.id);
  const before = await at();
  await mouse('mousePressed', grab.x, grab.y); await sleep(90);
  await mouse('mouseMoved', grab.x + 14, grab.y + 9); await sleep(70);
  await mouse('mouseMoved', grab.x + 100, grab.y + 64); await sleep(240);
  const during = await at();
  await mouse('mouseReleased', grab.x + 100, grab.y + 64);
  const moved = Math.hypot(during.x - before.x, during.y - before.y);
  check('5 · a body follows the cursor', moved > 55, `${moved.toFixed(0)}px of ~119`);
  await sleep(3000);
  const after = await at();
  const home = Math.hypot(after.x - before.x, after.y - before.y);
  check('6 · and springs back on release', home < Math.max(moved * 0.45, 14),
        `${home.toFixed(0)}px from home`);
}

// 7 ── the wheel zooms, and EVERY layer follows. A ReferenceError thrown in a
//      wheel handler aborts the rest of it, so the canvases zoom and the SVG
//      does not -- the page looks merely odd rather than broken.
const camBefore = await ev("document.querySelector('#cam,.cam,g[id=cam]')?.getAttribute('transform')||''");
const wireBefore = (await sample('canvas'))?.[1];
for (let i = 0; i < 10; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 520, deltaX: 0, deltaY: -120 });
  await sleep(45);
}
await sleep(700);
const camAfter = await ev("document.querySelector('#cam,.cam,g[id=cam]')?.getAttribute('transform')||''");
const wireAfter = (await sample('canvas'))?.[1];
check('7 · wheel zooms, svg and canvas together',
      camBefore !== camAfter && camAfter.length > 0 && wireBefore !== wireAfter,
      `svg ${camBefore === camAfter ? 'STATIC' : 'moved'}, weft ${wireBefore === wireAfter ? 'STATIC' : 'moved'}`);
for (let i = 0; i < 14; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 700, y: 520, deltaX: 0, deltaY: 120 });
  await sleep(40);
}
await sleep(1400);

// 8 ── depth. Both open paths fire for one gesture; without an id+time latch
//      they cancel and depth appears not to exist, with no error anywhere.
const bs2 = await bodies();
const open = bs2.filter(onScreen).sort((a, b) => b.w * b.h - a.w * a.h)[0];
await mouse('mousePressed', open.x, open.y, 1); await mouse('mouseReleased', open.x, open.y, 1);
await sleep(70);
await mouse('mousePressed', open.x, open.y, 2); await mouse('mouseReleased', open.x, open.y, 2);
await sleep(4200);
const after = await bodies();
const centred = after.find((b) => b.id === open.id);
const dc = centred ? Math.hypot(centred.x - 700, centred.y - 525) : 1e9;
check('8 · double-click opens, body takes centre', dc < 140, `${dc.toFixed(0)}px from centre`);

const ring = after.filter((b) => b.id !== open.id && onScreen(b))
  .map((b) => Math.hypot(b.x - (centred?.x ?? 700), b.y - (centred?.y ?? 525)))
  .sort((a, b) => a - b).slice(0, 8);
const mean = ring.reduce((a, b) => a + b, 0) / Math.max(ring.length, 1);
const spread = ring.length ? Math.max(...ring) - Math.min(...ring) : 1e9;
check('9 · its links form a ring around it', ring.length >= 3 && spread < mean * 0.85,
      `${ring.length} members, spread ${spread.toFixed(0)} vs 0.85·mean ${(mean * 0.85).toFixed(0)}`);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(1600);

// 10 ── the exclusion. The most consequential thing to get wrong, and the one
//       most likely to be checked by nobody. Test full relative PATHS, never
//       basenames: vaults reuse filenames across directories, so a basename
//       test yields confident false positives.
if (VAULT && existsSync(VAULT)) {
  const served = await ev(`(async()=>{
    let t=document.documentElement.outerHTML;
    for (const s of document.querySelectorAll('script[src]'))
      { try { t += await (await fetch(s.src)).text(); } catch {} }
    for (const u of performance.getEntriesByType('resource').map(r=>r.name))
      if (/\\.(json|js|txt)$/.test(u)) { try { t += await (await fetch(u)).text(); } catch {} }
    return t; })()`);
  const walk = (d, out = []) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p, out); else out.push(p);
    }
    return out;
  };
  const bad = [];
  for (const dir of EXCLUDE) {
    const full = join(VAULT, dir);
    if (!existsSync(full)) continue;
    for (const p of walk(full)) {
      const rel = relative(VAULT, p).split(sep).join('/');
      if (served.includes(rel)) bad.push(rel);
    }
  }
  const named = EXCLUDE.filter((d) => new RegExp(`["'\`/]${d}/`).test(served));
  check('10 · excluded directories never reach the page', bad.length === 0,
        bad.length ? bad.slice(0, 3).join(', ') : `0 excluded paths in any served byte${named.length ? ` (dir named in chrome: ${named})` : ''}`);
} else {
  console.log('  skip  10 · exclusion audit                        pass --vault to enable');
}

// 11 ── no errors, including during a gesture
check('11 · no console errors or exceptions', errs.length === 0, errs.slice(0, 2).join(' | ') || 'clean');
check('12 · no failed network requests', failedReqs.length === 0,
      failedReqs.slice(0, 2).join(' | ') || 'clean (ship a favicon or /favicon.ico 404s here)');

const bad = rows.filter((r) => !r.ok);
console.log('');
console.log(bad.length
  ? `  ${bad.length} of ${rows.length} checks FAILED: ${bad.map((r) => r.label.split(' ')[0]).join(', ')}`
  : `  all ${rows.length} checks pass — it is a living brain`);
chrome.kill(); await sleep(300);
try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(bad.length ? 1 : 0);
