#!/usr/bin/env node
/* The avatars of the collection, drawn as small figures made of stacked slices
(like the vehicles on the map) and written side by side into one picture:

  node tools/make_avatars.js          # writes data/avatars.webp

A headless Edge or Chrome does the drawing; set BROWSER=/path/to/chrome if it
isn't found. The order is that of SKINS in index.html. After a change, raise the
?v= in index.html (AVATARS) so phones fetch the new picture. No npm deps. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const BROWSER = process.env.BROWSER || ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => fs.existsSync(p));
if (!BROWSER) { console.error('no Chromium found: set BROWSER'); process.exit(1); }
const NAMES = ['pigeon', 'pumpkin', 'student', 'conductor', 'inspector', 'krampus', 'tower', 'golden'];
const W = 44, H = 56, FEET = 50, PX = 6;             // one cell in drawing units, where the feet stand, pixels per unit
const mix = (h, t, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(h.slice(i, i + 2), 16) * (1 - k) + parseInt(t.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
let gid = 0;
function figure(name) {
  const P=[],add=(z0,z1,f)=>P.push([z0,z1,f]),both=f=>[...f(-1),...f(1)];
  const E=(x,y,rx,ry,c)=>({x,y,rx,ry:ry??rx,c}),R=(x,y,w,d,c,o=0)=>({x,y,w,d,c,o});
  const ball=(z,cz,rz,r)=>r*Math.sqrt(Math.max(0,1-((z-cz)/rz)**2));
  const onHead=(x,r)=>Math.sqrt(Math.max(0,r*r-x*x));
  const person=o=>{
    add(0,2.4,()=>both(s=>[E(s*3,1.2,2.7,3.6,o.shoe||'#2b2d31')]));add(2.2,9,()=>both(s=>[E(s*2.8,0,2.3,2.3,o.leg)]));
    add(8,20.5,(z,t)=>[E(0,0,5.6-t*1.1,4-t*.5,o.coat)]);
    add(10,19,(z,t)=>both(s=>[E(s*(6.6-t*1.5),.3,1.8,1.9,o.arm||o.coat)]));add(8,10.4,()=>both(s=>[E(s*6.6,.4,1.6,1.6,o.skin)]));
    add(19.500,34.5,z=>[E(0,0,ball(z,27,7.5,8),null,o.skin)]);
    if(o.hair)add(21,35.2,z=>{const r=ball(z,27.4,7.9,8.5);return [E(0,z>30?-.2-(35-z)*.12:-2.1,r,null,o.hair)]});
    if(o.fringe)add(30.3,34.6,z=>{const r=ball(z,27.4,7.9,8.5);return [E(0,.2,r,null,o.hair)]});
    if(o.shades)add(25.2,28.4,z=>{const r=ball(z,27,7.5,8);return Array.from({length:23},(_,i)=>{const x=-6.6+i*.6;return E(x,onHead(x,r)+.05,.6,.4,Math.abs(x)<.5&&z<27.4?o.skin:'#17191c')})});
    else add(25,28,z=>{const r=ball(z,27,7.5,8);return both(s=>[E(s*2.9,onHead(2.9,r),.95,.5,o.eye||'#1d1f22')])});
    add(22.500,23.3,z=>{const r=ball(z,27,7.5,8);return [-1,0,1].map(x=>E(x*.9,onHead(x,r),.7,.4,o.mouth||'#8b4238'))});
    if(o.tash)add(23.6,24.8,z=>{const r=ball(z,27,7.5,8);return [-2,-1,0,1,2].map(x=>E(x*1.1,onHead(x*1.1,r)+.3,.9,.6,o.tash))});
    if(o.cap){add(30.4,31.3,()=>[E(0,4.3,6.3,6.4,o.peak)]);add(30.6,33.4,()=>[E(0,0,8.3,null,o.band||o.cap)]);add(33.4,36.2,(z,t)=>[E(0,.4,9.4-t*1.2,null,o.cap)]);add(31.6,34.6,()=>[E(0,8.9,1.4,.6,'#f0c23c')])}
    if(o.btn)add(11,18.6,z=>(z%2.6)<1?[E(0,4.1-(z-8)*.04,.7,.4,o.btn)]:[]);
  };
  const sk='#f0c39c';
  const F={
    pigeon(){add(0,1,()=>both(s=>[E(s*2.2,1.6,1.9,2.4,'#d9736b')]));add(.8,5.5,()=>both(s=>[E(s*2.2,.4,.7,.7,'#d9736b')]));
      add(4,20.500,z=>[E(0,-.6,ball(z,12.2,8.3,7.4),ball(z,12.2,8.3,8.6),'#a3abb5')]);
      add(7,17.5,(z,t)=>both(s=>[E(s*6,-1.6,2.3*Math.sin(Math.PI*(.12+t*.8)),6.6*Math.sin(Math.PI*(.12+t*.8)),z>9.5&&z<11||z>12.6&&z<14?'#3e454e':'#7d8792')]));
      add(16,24.5,(z,t)=>[E(0,2.2+t*1.2,5.4-t*.9,null,t<.45?'#7c62a8':'#3c9480')]);
      add(22.5,32.6,z=>[E(0,3.6,ball(z,27.4,5.3,5.5),null,'#7f8a97')]);
      add(25,27.4,(z,t)=>[E(0,9.4-t*.6,1.3-t*.3,2.6-t*.8,'#efb04a')]);
      add(27.2,30,z=>both(s=>[E(s*3.3,3.6+onHead(3.3,ball(z,27.4,5.3,5.5)),1.25,.6,'#f08a35')]));add(27.8,29.4,z=>both(s=>[E(s*3.3,4+onHead(3.3,ball(z,27.4,5.3,5.5)),.7,.5,'#17191c')]));},
    pumpkin(){add(0,2.4,()=>both(s=>[E(s*3.6,1.6,2.7,3.6,'#3d5a2c')]));add(2,5,()=>both(s=>[E(s*3.4,0,1.6,1.6,'#4c7034')]));
      add(4,23,z=>{const r=ball(z,13.5,9.7,12);return Array.from({length:9},(_,i)=>{const a=Math.PI/2+(i*2*Math.PI)/9;return E(Math.cos(a)*r*.52,Math.sin(a)*r*.52,r*.46,null,i%2?'#e27c1e':'#f09a35')}).concat(E(0,0,r*.6,null,'#e27c1e'))});
      add(21.500,28,(z,t)=>[E(t*t*2.4,0,1.9-t*.6,null,'#4c7034')]);
      add(14,17.6,z=>{const r=ball(z,13.5,9.7,12)*.97;return both(s=>[E(s*3.8,onHead(3.8,r),1.25,.6,'#2a1a0e')])});add(9.5,10.7,z=>[-2,-1,0,1,2].map(x=>E(x*1.1,onHead(x,ball(z,13.5,9.7,12)*.98),.9,.5,'#2a1a0e')));},
    student(){add(10,22,(z,t)=>[E(0,-4.8,6.6-t*.8,3.6,'#ef7d3c')]);person({leg:'#35507c',shoe:'#f3f3f0',coat:'#2f9c8f',skin:sk,hair:'#6b4326',fringe:1});add(11,19.5,(z,t)=>both(s=>[E(s*3.1,3-t*.6,1,.8,'#ef7d3c')]));},
    conductor(){person({leg:'#27324a',coat:'#30456f',skin:sk,hair:'#4b3222',cap:'#30456f',band:'#b8262c',peak:'#17191c',btn:'#f0c23c'})},
    inspector(){person({leg:'#3a3c41',coat:'#f2c21d',arm:'#4a4d53',skin:'#d9a077',hair:'#26211e',fringe:1,shades:1,tash:'#26211e'});add(8,14.5,()=>[R(6.8,3.2,4.4,1.3,'#e9eaec')]);add(9,13.5,()=>[R(6.8,4,3.2,.4,'#2b7de0')]);},
    krampus(){person({leg:'#3c2a20',shoe:'#1f1713',coat:'#4a3428',arm:'#4a3428',skin:'#a2382b',hair:'#33241b',fringe:1,eye:'#ffd23e',mouth:'#2a0d0a'});
      add(17.5,23,(z,t)=>[E(0,8.4-(1-t)*.6,1.7,.6,'#e23b3b')]);
      add(31,44,(z,t)=>both(s=>[E(s*(4.4+Math.sin(t*2.6)*3.4),-.5-t*1.5,2.1*(1-t*.8),null,z%2.2<.7?'#a58f6a':'#d8c7a0')]));add(12,13.6,()=>[E(0,0,5.7,4.2,'#8b1f1f')]);add(10.4,13,()=>[E(0,4.2,1.5,1.1,'#f0c23c')]);},
    tower(){add(0,2.4,()=>both(s=>[E(s*3.6,2,2.8,3.8,'#2b2d31')]));
      const box=(z0,z1,w,c,sd)=>add(z0,z1,(z,t)=>{const k=typeof w=='function'?w(t):w;return [R(0,0,k,k,c),R(k/2-.2,0,.45,k,sd,9)]});
      box(2,22,13.5,'#f1e7d3','#cdbfa4');box(21.500,25,18,'#7a5540','#5c3e2d');box(25,29.5,14,'#f1e7d3','#cdbfa4');box(29.5,45,t=>19*(1-t)**.85+1.2,'#9c4c39','#793828');add(44,48.5,()=>[E(0,0,.7,null,'#f0c23c')]);
      add(6.6,18.6,z=>{const c=Math.sqrt(36-(z-12.6)**2)||0,o=[R(0,6.8,2*c,.3,'#5c3e2d',9)],i=Math.sqrt(Math.max(0,26-(z-12.6)**2));if(i)o.push(R(0,6.95,2*i,.3,'#ffffff',10));
        if(z>12.6&&z<16.8)o.push(R(0,7.1,.9,.3,'#c08a1e',11));if(z>12.2&&z<14.6)o.push(R((z-12.2)*1.15,7.1,1.1,.3,'#c08a1e',11));return o});
      add(26,28.6,()=>both(s=>[R(s*3,7.1,1.7,.3,'#1d1f22',11)]));},
    golden(){person({leg:'#b98a1a',shoe:'#8f6a10',coat:'#e3b22c',skin:'#f6d368',hair:'#c79a20',cap:'#e3b22c',band:'#b98a1a',peak:'#8f6a10',btn:'#fff3c2',eye:'#6d4f08',mouth:'#8f6a10'})}
  };
  F[name]();
  const top = Math.max(...P.map(p => p[1])), dz = .3, V = .82, Q = .52, GR = {};
  let o = '', defs = '';
  const paint = c => {
    if (!GR[c]) { GR[c] = 'g' + gid++; defs += `<linearGradient id="${GR[c]}"><stop offset="0" stop-color="${mix(c, '#ffffff', .2)}"/><stop offset=".45" stop-color="${c}"/><stop offset="1" stop-color="${mix(c, '#000000', .26)}"/></linearGradient>`; }
    return `url(#${GR[c]})`;
  };
  for (let z = 0; z <= top; z += dz) {
    const s = [];
    for (const [a, b, f] of P) if (z >= a && z <= b) s.push(...f(z, (z - a) / (b - a)));
    s.sort((p, q) => (p.o || 0) - (q.o || 0) || p.y - q.y);
    o += `<g transform="translate(0,${(-z * V).toFixed(2)}) scale(1,${Q}) rotate(20)">` + s.map(e => e.w != null
      ? `<rect x="${e.x - e.w / 2}" y="${e.y - e.d / 2}" width="${e.w}" height="${e.d}" fill="${e.c}"/>`
      : `<ellipse cx="${e.x}" cy="${e.y}" rx="${Math.max(0, e.rx)}" ry="${Math.max(0, e.ry)}" fill="${e.rx < 1.5 ? e.c : paint(e.c)}"/>`).join('') + '</g>';
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W * PX}" height="${H * PX}" viewBox="${-W / 2} ${-FEET} ${W} ${H}"><defs>${defs}</defs>${o}</svg>`;
}
const page = `<body><script>
const L = ${JSON.stringify(NAMES.map(figure))}, w = ${W * PX}, h = ${H * PX}, c = document.createElement('canvas'), x = c.getContext('2d');
c.width = w * L.length; c.height = h;
Promise.all(L.map((s, i) => new Promise(ok => { const m = new Image(); m.onload = () => {
  const a = document.createElement('canvas'), y = a.getContext('2d'), r = ${PX * .95}; a.width = w; a.height = h;
  for (let k = 0; k < 24; k++) y.drawImage(m, Math.cos(k * Math.PI / 12) * r, Math.sin(k * Math.PI / 12) * r);
  y.globalCompositeOperation = 'source-in'; y.fillStyle = '#fff'; y.fillRect(0, 0, w, h);      // the white rim of a sticker
  y.globalCompositeOperation = 'source-over'; y.drawImage(m, 0, 0);
  x.shadowColor = 'rgba(20,18,12,.4)'; x.shadowBlur = 9; x.shadowOffsetY = 5; x.drawImage(a, i * w, 0); ok(); };
  m.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s); }))).then(() => { document.body.textContent = 'PIC' + c.toDataURL('image/webp', .9).split(',')[1] + 'END'; });
</script></body>`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkav-')), f = path.join(dir, 'a.html');
fs.writeFileSync(f, page);
const r = spawnSync(BROWSER, ['--headless=new', '--disable-gpu', '--user-data-dir=' + path.join(dir, 'p'), '--virtual-time-budget=20000', '--dump-dom', 'file:///' + f.split(path.sep).join('/')], { maxBuffer: 5e7, encoding: 'utf8' });
const m = /PIC([A-Za-z0-9+/=]+)END/.exec(r.stdout || '');
if (!m) { console.error('no picture came back'); process.exit(1); }
const out = path.join(__dirname, '..', 'data', 'avatars.webp');
fs.writeFileSync(out, Buffer.from(m[1], 'base64'));
console.log(out, fs.statSync(out).size + ' bytes, ' + NAMES.length + ' figures of ' + W * PX + ' x ' + H * PX);
