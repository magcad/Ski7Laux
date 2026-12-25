// Dessine les images du guide d'installation (docs/installation/), à partir d'une vraie
// capture de l'application en ligne. À relancer si l'écran d'accueil ou les menus changent :
//   node tools/build_guide.cjs "<chemin de msedge.exe ou chrome.exe>"
const { spawn } = require('child_process');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const APP = 'https://magcad.github.io/Ski7Laux/';
const OUT = join(__dirname, '..', 'docs', 'installation');
const ICON = `data:image/png;base64,${readFileSync(join(__dirname, '..', 'icon-180.png')).toString('base64')}`;
const W = 360;

// --- petits dessins
const svg = (body, size = 26, extra = '') => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}>${body}</svg>`;
const share = (s) => svg('<path d="M12 15V3M8 6.5 12 2.7l4 3.8M8 10H5.5v11h13V10H16"/>', s);
const more = (s) => svg('<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></g>', s);
const kebab = (s) => svg('<g fill="currentColor" stroke="none"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></g>', s);
const lines = (s) => svg('<path d="M4 6h16M4 12h16M4 18h10"/>', s);
const plus = (s) => svg('<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><path d="M12 8v8M8 12h8"/>', s);
const phoneIn = (s) => svg('<path d="M17 12v8H7V4h5M17 3v6M14 6.500l3 3 3-3"/>', s);
const compass = (s) => svg('<circle cx="12" cy="12" r="10.500" fill="#1b8df5" stroke="#dfe7ee"/><path d="M17 7l-3.500 6.500-3-3z" fill="#ff4b3e" stroke="none"/><path d="M7 17l3.500-6.500 3 3z" fill="#fff" stroke="none"/>', s);

const ring = (style) => `<i class="ring" style="${style}"></i>`;
const row = (icon, text, on) => `<div class="row${on ? ' on' : ''}"><span>${text}</span>${icon}</div>`;
const home = (dark) => `<div class="home ${dark ? 'dark' : ''}">${Array.from({ length: 11 }, (_, i) => (i === 6
  ? `<div class="app on"><img src="${ICON}"><b>Ski7Laux</b></div>` : '<div class="app"><i></i><u></u></div>')).join('')}</div>`;

const cards = (locate) => ({
  'iphone-1': `<div class="shot"></div><div class="bar bottom ios">${compass(34)}<span class="url on">magcad.github.io</span></div>`,
  'iphone-2': `<div class="pick">
      <p>Vous voyez ce bouton&nbsp;?</p><div class="key blue on">${share(46)}</div><p>Touchez-le.</p>
      <hr><p>Sinon, touchez l’un de ceux-ci</p>
      <div class="keys"><div class="key">${more(36)}</div><em>ou</em><div class="key">${lines(36)}</div></div>
      <p>puis</p><div class="pill">${share(24)} Partager</div></div>`,
  'iphone-3': `<div class="shot dim deep"></div><div class="sheet"><div class="grab"></div>
      ${row(svg('<path d="M9 9h11v11H9zM5 15H4V4h11v1"/>'), 'Copier')}${row(svg('<path d="M6 3h12v18l-6-5-6 5z"/>'), 'Ajouter un signet')}
      ${row(plus(28), 'Sur l’écran d’accueil', true)}${row(svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>'), 'Rechercher dans la page')}</div>
      <div class="swipe">${svg('<path d="M12 20V4M6 10l6-6 6 6"/>', 30)}<span>Glissez le doigt<br>vers le haut</span></div>`,
  'iphone-4': `<div class="form"><header><span>Annuler</span><b class="on">Ajouter</b></header>
      <div class="box"><img src="${ICON}"><div><b>Ski7Laux</b><small>magcad.github.io</small></div></div>
      <div class="box between"><b>Ouvrir comme app web</b><i class="switch"></i></div></div>`,
  'iphone-5': home(false),
  'android-1': `<div class="bar top droid"><span class="url on">magcad.github.io/Ski7Laux</span>${kebab(26)}</div><div class="shot low"></div>`,
  'android-2': `<div class="bar top droid"><span class="url">magcad.github.io/Ski7Laux</span><b class="dot on">${kebab(30)}</b></div><div class="shot low"></div>`,
  'android-3': `<div class="bar top droid"><span class="url">magcad.github.io/Ski7Laux</span>${kebab(26)}</div><div class="shot low dim"></div>
      <div class="menu"><p>Nouvel onglet</p><p>Historique</p><p>Partager…</p><p class="on">${phoneIn(26)} Installer et créer un raccourci</p><p>Paramètres</p></div>`,
  'android-4': `<div class="shot dim"></div><div class="dialog"><h3>Installer l’application</h3>
      <div class="box"><img src="${ICON}"><div><b>Ski7Laux</b><small>magcad.github.io</small></div></div>
      <footer><span>Annuler</span><b class="on">Installer</b></footer></div>`,
  'android-5': home(true),
  position: `<div class="shot end"></div>${ring(`left:${locate.x - 9}px;top:${locate.y - 9}px;width:${locate.w + 18}px;height:${locate.h + 18}px`)}`,
});

const page = (shot, locate, H, shotH) => `<!doctype html><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}body{font:17px/1.35 "Segoe UI",system-ui,sans-serif;background:#fff;color:#111}
.card{position:relative;width:${W}px;height:${H}px;overflow:hidden;background:#e9eef3;border:1px solid #b9c4ce;border-radius:26px;margin:0 0 20px}
.on{outline:5px solid #ff6a00;outline-offset:5px;border-radius:14px}
.ring{position:absolute;border:5px solid #ff6a00;border-radius:20px}
.shot{position:absolute;inset:0;background:url(${shot}) top/100% auto no-repeat}.shot.low{top:64px}.shot.end{background-position:0 -${shotH - H}px}
.dim::after{content:"";position:absolute;inset:0;background:#000a}
.deep::after{background:#000e}
.bar{position:absolute;left:0;right:0;z-index:2;display:flex;align-items:center;gap:14px;padding:0 18px;background:#f4f6f8}
.bottom{bottom:0;height:84px}.top{top:0;height:64px}.url{flex:1;background:#dfe5ea;border-radius:22px;padding:9px 16px;font-size:16px;text-align:center}.url.on{border-radius:22px}
.dot{display:grid;padding:4px;border-radius:50%!important;outline-offset:2px}
.pick{height:100%;background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;font-size:18px}
.pick hr{width:80%;border:0;border-top:1px solid #ccd4db;margin:4px 0}.key{display:grid;place-items:center;width:74px;height:74px;border-radius:20px;background:#eef2f5}.key.blue{color:#007aff}.key.on{margin:6px 0}
.keys{display:flex;align-items:center;gap:16px}.pill{display:flex;gap:10px;align-items:center;background:#eef2f5;border-radius:14px;padding:10px 20px;font-weight:600}
.sheet{position:absolute;left:0;right:0;bottom:0;background:#f2f4f7;border-radius:24px 24px 0 0;padding:12px 18px 26px;z-index:2}.grab{width:44px;height:5px;border-radius:3px;background:#b5bfc8;margin:0 auto 14px}
.row{display:flex;justify-content:space-between;align-items:center;background:#fff;padding:14px 16px;border-radius:12px;margin-bottom:8px}.row.on{margin:14px 0 18px;font-weight:700;border-radius:12px;outline-offset:2px}
.swipe{position:absolute;top:34px;left:0;right:0;z-index:2;display:flex;gap:12px;align-items:center;justify-content:center;color:#fff;font-weight:600}
.form{height:100%;background:#f2f4f7;padding:22px 18px}.form header{display:flex;justify-content:space-between;color:#007aff;font-size:19px;margin-bottom:34px;padding:0 6px}
.box{display:flex;align-items:center;gap:14px;background:#fff;border-radius:16px;padding:14px;margin-bottom:16px}.box img{width:58px;border-radius:13px}.box small{display:block;color:#66727d}.between{justify-content:space-between}
.switch{width:54px;height:32px;border-radius:16px;background:#34c759;position:relative}.switch::after{content:"";position:absolute;right:3px;top:3px;width:26px;height:26px;border-radius:50%;background:#fff}
.menu{position:absolute;z-index:3;top:12px;right:12px;width:310px;background:#fff;border-radius:18px;padding:10px 12px}.menu p{padding:12px 10px}.menu .on{display:flex;gap:10px;align-items:center;font-weight:700;font-size:16px;margin:8px 0;outline-offset:0}
.dialog{position:absolute;z-index:3;left:24px;right:24px;top:80px;background:#fff;border-radius:26px;padding:24px}.dialog h3{margin-bottom:12px}.dialog .box{padding:10px 0}.dialog footer{display:flex;justify-content:flex-end;gap:32px;color:#0b57d0;font-weight:600;padding:8px 10px 6px}
.home{height:100%;padding:40px 22px;display:grid;grid-template-columns:repeat(4,1fr);gap:22px 14px;align-content:start;background:linear-gradient(160deg,#8fc3ee,#dfeaf4 60%,#f8d9c4)}.home.dark{background:linear-gradient(160deg,#24425e,#5f86a5)}
.app{text-align:center;font-size:12px}.app i{display:block;aspect-ratio:1;border-radius:15px;background:#fff7}.app u{display:block;height:7px;border-radius:4px;background:#fff7;margin:8px 10px}.app img{width:100%;border-radius:15px;display:block}.app b{display:block;margin:4px -8px 0}.dark b{color:#fff}
.home.dark .app i,.home.dark .app img{border-radius:50%}
</style>${Object.entries(cards(locate)).map(([id, body]) => `<div class="card" id="${id}">${body}</div>`).join('')}`;

const dir = mkdtempSync(join(tmpdir(), 'guide-'));
const p = spawn(process.argv[2], ['--headless=new', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${dir}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const waiting = new Map();
let id = 0;
let buf = '';
p.stdio[4].on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\0'); i >= 0; i = buf.indexOf('\0')) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    waiting.get(m.id)?.(m);
  }
});
const send = (method, params = {}, sessionId) => new Promise((done, fail) => {
  id += 1;
  waiting.set(id, (m) => (m.error ? fail(new Error(`${method} : ${m.error.message}`)) : done(m.result)));
  p.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
p.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* encore verrouillé : dossier temporaire */ } });
setTimeout(() => { console.error('délai dépassé'); p.kill(); process.exit(1); }, 55000);

(async () => {
  const open = async (url, height) => {
    const { targetId } = await send('Target.createTarget', { url });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride', { width: W, height, deviceScaleFactor: 2, mobile: height < 1000 }, sessionId);
    const run = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
    return { sessionId, run };
  };
  const H = 470;
  const shotH = 700;
  const app = await open(APP, shotH);
  await sleep(10000);
  const at = await app.run('(()=>{const r=document.getElementById("btn-locate").getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}})()');
  const shot = (await send('Page.captureScreenshot', { format: 'png' }, app.sessionId)).data;
  const guide = await open('about:blank', 6000);
  const { frameTree } = await send('Page.getFrameTree', {}, guide.sessionId);
  await send('Page.setDocumentContent', { frameId: frameTree.frame.id, html: page(`data:image/png;base64,${shot}`, { ...at, y: at.y - (shotH - H) }, H, shotH) }, guide.sessionId);
  await sleep(1200);
  const boxes = await guide.run('[...document.querySelectorAll(".card")].map(c=>{const r=c.getBoundingClientRect();return{id:c.id,x:r.x,y:r.y,width:r.width,height:r.height}})');
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, guide.sessionId);
  await guide.run('document.body.style.background="transparent"');
  for (const { id: name, ...box } of boxes) {
    const { data } = await send('Page.captureScreenshot', { format: 'webp', quality: 88, clip: { ...box, scale: 1 }, captureBeyondViewport: true }, guide.sessionId);
    writeFileSync(join(OUT, `${name}.webp`), Buffer.from(data, 'base64'));
  }
  console.log(`${boxes.length} images`);
  await send('Browser.close');
  process.exit(0);
})().catch((e) => { console.error(e); p.kill(); process.exit(1); });
