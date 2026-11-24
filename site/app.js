/* The presented frame owns the overlay, readout and chart cursor. The scrubber is only an intent until pixels arrive. */
(() => {
  'use strict';
  const M = globalThis.Alpine, $ = (id) => document.getElementById(id), ctx = $('film').getContext('2d');
  const scene = $('scene'), film = $('film'), slider = $('scrub');
  let run, assets = null, mode = 'expanded', desired, presented, playing = false, ended = false;
  let epoch = 0, generation = 0, pending = false, busy = false, startClock = 0, startUs = 0, timer = 0, raf = 0;
  const cache = new Map();
  const txt = (id, value) => { $(id).textContent = value; };
  const pad = (n) => String(n).padStart(4, '0');
  const seconds = (t) => (t / M.US).toFixed(2);
  const phase = (text) => { if ($('phase').textContent !== text) txt('phase', text); };
  const decoding = (message='', failed=false) => {
    txt('decodeStatus',message);$('sceneState').hidden=!message;$('retry').hidden=!failed;
    $('sceneState').dataset.state=failed?'error':'loading';
  };

  function polygon(points, fill) {
    ctx.beginPath(); points.forEach(([x,y], i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y)); ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  }

  function fictionalScene(tUs) {
    const s = tUs / M.US, w = film.width, h = film.height;
    const pan = Math.sin(s * .52) * 32;
    const sky = ctx.createLinearGradient(0, 0, 0, h * .58);
    sky.addColorStop(0, '#15374e'); sky.addColorStop(1, '#9cc8d8'); ctx.fillStyle = sky; ctx.fillRect(0,0,w,h);
    const ridges = [[-160,280],[38,176],[134,223],[312,78],[462,203],[568,141],[699,214],[823,85],[1020,227],[1174,132],[1450,288]];
    polygon([...ridges.map(([x,y])=>[x+pan,y]),[w,380],[0,380]], '#658ba1');
    polygon([[-100,353],[193+pan,244],[311+pan,78],[367+pan,133],[338+pan,147],[449+pan,259],[610+pan,296],[820+pan,85],[916+pan,173],[889+pan,172],[1010+pan,302],[1300,274],[w,430],[0,440]], '#c4e0ea');
    polygon([[0,298],[213,267],[471,310],[700,284],[919,306],[w,246],[w,h],[0,h]], '#b7d8e7');
    const snow = ctx.createLinearGradient(0,268,0,h); snow.addColorStop(0,'#ddeef2'); snow.addColorStop(1,'#eff7f8');
    polygon([[0,345],[240,295],[568+pan,304],[673+pan,298],[918,331],[w,308],[w,h],[0,h]],snow);
    polygon([[0,339],[438,303],[559,315],[268,399],[0,474]], '#9cbecf');
    polygon([[759,309],[w,304],[w,622],[1104,554],[923,418]], '#acd0e0');
    const van = 606 + pan;
    // Snow lines and gate perspective move with the simulated camera; no image blur.
    ctx.lineWidth = 1.2;
    for (let i=0; i<22; i++) {
      const d = ((i * .063 + s * .115) % 1), y = 300 + d*d*430, spread = d * 550;
      ctx.strokeStyle = `rgba(81,135,162,${.08 + .18*d})`; ctx.beginPath();
      ctx.moveTo(van-spread,y); ctx.quadraticCurveTo(van,y+18*d,van+spread,y-9*d);ctx.stroke();
    }
    for (const side of [-1,1]) {
      ctx.strokeStyle='#71a8be';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(van+side*30,303);
      ctx.quadraticCurveTo(van+side*140,470,van+side*485,720);ctx.stroke();
    }
    for(let i=0;i<8;i++){
      const d=(i/8+s*.11)%1, side=i%2?1:-1, x=van+side*(55+410*d*d), y=304+380*d*d, pole=6+80*d;
      ctx.strokeStyle='#395f77';ctx.lineWidth=1+2*d;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+2,y-pole);ctx.stroke();
      polygon([[x+2,y-pole],[x+pole*.64,y-pole*.86],[x+pole*.64,y-pole*.55],[x+2,y-pole*.65]],run.discipline==='DH'?'#db765a':(side<0?'#b84155':'#308fc4'));
    }
    const shade=ctx.createLinearGradient(0,0,0,h);shade.addColorStop(0,'rgba(6,21,34,.26)');shade.addColorStop(.6,'rgba(6,21,34,0)');shade.addColorStop(1,'rgba(6,21,34,.39)');ctx.fillStyle=shade;ctx.fillRect(0,0,w,h);
    const p = M.trackAt(run,tUs);
    if(!p) return;
    ctx.save();ctx.translate(p.x*w,p.y*h);ctx.rotate(.46*Math.sin(s*(run.discipline==='SG'?1.36:.87)));
    ctx.fillStyle='#6f9eb158';ctx.beginPath();ctx.ellipse(11,15,42,7,.06,0,Math.PI*2);ctx.fill();
    ctx.lineCap='round';ctx.strokeStyle='#18364b';ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(-37,11);ctx.lineTo(35,19);ctx.moveTo(-29,20);ctx.lineTo(40,28);ctx.stroke();
    ctx.strokeStyle='#29475f';ctx.lineWidth=6;ctx.beginPath();ctx.moveTo(-4,-17);ctx.lineTo(11,-6);ctx.lineTo(4,14);ctx.moveTo(-6,-14);ctx.lineTo(-13,7);ctx.lineTo(-5,19);ctx.stroke();
    ctx.strokeStyle='#d25949';ctx.lineWidth=15;ctx.beginPath();ctx.moveTo(-3,-15);ctx.lineTo(5,-33);ctx.stroke();
    ctx.strokeStyle='#a72d37';ctx.lineWidth=5;ctx.beginPath();ctx.moveTo(1,-30);ctx.lineTo(17,-19);ctx.lineTo(23,-8);ctx.stroke();
    ctx.strokeStyle='#345769';ctx.lineWidth=1.6;ctx.beginPath();ctx.moveTo(23,-8);ctx.lineTo(40,16);ctx.moveTo(-11,-23);ctx.lineTo(-41,-2);ctx.stroke();
    ctx.fillStyle='#e4f4ff';ctx.beginPath();ctx.ellipse(9,-39,8,6,-.25,0,Math.PI*2);ctx.fill();ctx.fillStyle='#244355';ctx.fillRect(12,-41,6,4);ctx.restore();
  }

  function overlay(frame) {
    const {tUs} = frame, w = film.width, h = film.height, p = M.trackAt(run,tUs);
    if (!p) return;
    const scale=Math.max(.55,w/1280), x=p.x*w, y=p.y*h;
    ctx.save();
    ctx.strokeStyle='#12374e';ctx.lineWidth=4*scale;ctx.beginPath();
    let continued=false;
    for(let i=12;i>=0;i--){const q=M.trackAt(run,tUs-i*42_000);if(!q||q.shot!==p.shot){continued=false;continue;}if(continued)ctx.lineTo(q.x*w,q.y*h);else ctx.moveTo(q.x*w,q.y*h);continued=true;}
    ctx.stroke();ctx.strokeStyle='#8aeaff';ctx.lineWidth=1.6*scale;ctx.stroke();
    const r=28*scale;
    ctx.strokeStyle='#12374e';ctx.lineWidth=4*scale;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.stroke();
    ctx.strokeStyle='#89e9ff';ctx.lineWidth=1.6*scale;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.stroke();
    const side=x>w*.68?-1:1;
    ctx.beginPath();ctx.moveTo(x+side*r,y);ctx.lineTo(x+side*53*scale,y-42*scale);ctx.lineTo(x+side*132*scale,y-42*scale);ctx.stroke();
    const text=run.demo?'Simulated subject':p.origin==='interpolated'?'Interpolated point':'Subject mark';
    ctx.font=`${13*scale}px Consolas,monospace`;ctx.textAlign=side<0?'right':'left';
    ctx.lineWidth=4*scale;ctx.strokeStyle='#092034';ctx.strokeText(text,x+side*56*scale,y-48*scale);ctx.fillStyle='#e4f4ff';ctx.fillText(text,x+side*56*scale,y-48*scale);
    ctx.restore();
  }

  function readout(frame) {
    const t=frame.tUs, p=M.trackAt(run,t), sp=M.speedAt(run,t), d=M.deltaAt(run,t);
    txt('origin',run.demo?(frame.between?'Simulated in-between':'Simulated source tick'):(frame.between?'Synthesized pixels':'Original decoded frame'));
    txt('frame',`Frame ${pad(frame.index)}${run.demo && frame.expanded ? ' / 240 grid' : ''}`);
    txt('speed',sp ? `${run.demo?'':'≈'}${sp.kmh.toFixed(0)}` : '-');
    txt('elapsed',seconds(t)); txt('delta',d?M.signed(d.us/M.US):'-');
    txt('deltaUnit',d ? (d.us>0?'s lost':d.us<0?'s gained':'s even') : 's');
    $('delta').className=d?.us<0?'gain':d?.us>0?'loss':'';
    txt('track',p ? `${p.origin}${p.confidence==null?'':` · score ${p.confidence.toFixed(2)}`}` : 'Gap / no point evidence');
    txt('speedEvidence',sp ? `${sp.origin}${sp.uncertaintyKmh==null?(run.demo?'':' · uncertainty unquantified'):` ± ${sp.uncertaintyKmh} km/h`}${run.demo?'':` · ${sp.evidence}`}` : 'No calibrated or visible speed evidence');
    txt('timeEvidence',d ? (run.demo?`Simulated · ${d.origin}`:`${d.origin} · ${d.boundUs==null?'uncertainty unquantified':`± ${seconds(d.boundUs)} s timing bound`} · ${d.evidence}`) : 'Clip timestamp only; no matched comparison');
    $('cursor')?.setAttribute('x1',String(plotX(t)));$('cursor')?.setAttribute('x2',String(plotX(t)));
    film.dataset.frame=String(frame.index);film.dataset.timestampUs=String(t);
  }

  function paint(frame, bitmap) {
    if (run.demo) fictionalScene(frame.tUs);
    else ctx.drawImage(bitmap,0,0,film.width,film.height);
    overlay(frame); presented=frame; readout(frame);decoding();
    if (!playing && frame.index===desired.index) phase(ended?'Inspect the run':(frame.index===0?'Ready to play':'Inspect the run'));
    scene.dataset.annotate=String(!run.demo && !frame.between && !playing && desired.index===frame.index);
  }

  function pump() {
    if (run.demo || pending || busy || !desired || (desired.index===presented?.index && desired.expanded===presented.expanded)) return;
    const f=desired, owner=generation, intent=epoch, file=M.frameFile(run,f);
    const b=cache.get(file);
    if(b){paint(f,b);return;}
    pending=true;
    createImageBitmap(assets.get(file)).then((bitmap)=>{
      if(owner!==generation){bitmap.close();return;}
      if(bitmap.width!==run.width||bitmap.height!==run.height){bitmap.close();throw new Error('Frame geometry disagrees with the manifest.');}
      cache.set(file,bitmap);
      if(cache.size>12){const oldest=cache.keys().next().value;cache.get(oldest).close();cache.delete(oldest);}
      if(intent===epoch || (playing && f.expanded===desired.expanded))paint(f,bitmap);
    }).catch(()=>{if(owner===generation&&intent===epoch){busy=true;stop();phase('Selected frame could not be decoded');decoding('This frame could not be opened. Retry it, choose another frame or reopen the bundle.',true);}}).finally(()=>{pending=false;pump();});
  }

  function request(index, {scrubbing=false}={}) {
    const f=M.select(run,mode,index);
    if(desired?.index===f.index && desired?.expanded===f.expanded && presented && !busy)return;
    busy=false; epoch++;desired=f;
    slider.max=String(f.end);slider.value=String(f.index);
    slider.setAttribute('aria-valuetext',`Frame ${f.index}, ${seconds(f.tUs)} seconds`);
    $('scrubWrap').style.setProperty('--position',`${100*f.tUs/run.durationUs}%`);
    txt('range',`${seconds(f.tUs)} / ${seconds(run.durationUs)} s`);
    $('back').disabled=f.index===0;$('next').disabled=f.index===f.end;
    if(scrubbing){$('scrubWrap').dataset.scrubbing='true';clearTimeout(timer);timer=setTimeout(()=>{$('scrubWrap').dataset.scrubbing='false';},155);}
    if(run.demo)paint(f);else{if(!playing && f.index!==presented?.index){phase('Decoding selected frame...');decoding('Opening selected frame...');}pump();}
  }

  const plotX = (t) => 95 + 665*t/run.durationUs;
  function linePath(items, project){let prev=false;return items.map((p)=>{if(!p){prev=false;return '';}const q=`${prev?'L':'M'}${plotX(p.t).toFixed(2)} ${project(p.v).toFixed(2)}`;prev=true;return q;}).join(' ');}
  function chart() {
    const times=Array.from({length:181},(_,i)=>Math.round(run.durationUs*i/180));
    const speeds=times.map(t=>{const p=M.speedAt(run,t);return p?{t,v:p.kmh}:null;});
    const deltas=times.map(t=>{const p=M.deltaAt(run,t);return p?{t,v:p.us/M.US}:null;});
    const sv=speeds.filter(Boolean).map(p=>p.v), dv=deltas.filter(Boolean).map(p=>Math.abs(p.v));
    const lo=sv.length?Math.min(...sv)-4:0, hi=sv.length?Math.max(...sv)+4:140, max=Math.max(.2,...dv);
    const sy=v=>60-40*(v-lo)/(hi-lo), dy=v=>112-28*v/max;
    const ds=[];
    deltas.forEach((p,i)=>{
      const q=deltas[i+1];if(!p||!q)return;
      const area=(a,b)=>{ds.push(`<path class="${a.v+b.v>0?'loss':'gain'}-area" d="M${plotX(a.t)} 112L${plotX(a.t)} ${dy(a.v)}L${plotX(b.t)} ${dy(b.v)}L${plotX(b.t)} 112Z"/>`);};
      if(p.v*q.v<0){const z={v:0,t:p.t+(q.t-p.t)*Math.abs(p.v)/(Math.abs(p.v)+Math.abs(q.v))};area(p,z);area(z,q);}else area(p,q);
    });
    const marks=run.landmarks.map(p=>`<path class="grid" d="M${plotX(p.tUs)} 12V137"/>`).join('');
    $('chart').innerHTML=`<title>Clip elapsed time, speed and time difference to the reference</title><path class="grid" d="M95 62H760M95 112H760M95 138H760"/>${marks}<text x="6" y="23">Speed</text><text x="6" y="39">km/h</text><text x="6" y="92">Time delta</text><text x="6" y="110">Gain / loss</text>${ds.join('')}<path class="speed-line" d="${linePath(speeds,sy)}"/><path class="delta-line" d="${linePath(deltas,dy)}"/>${sv.length?'':'<text x="109" y="42">No speed evidence</text>'}${dv.length?'':'<text x="109" y="104">No matched reference</text>'}<line id="cursor" class="cursor" x1="95" x2="95" y1="11" y2="139"/><text x="95" y="152">0 s</text><text x="760" y="152" text-anchor="end">${seconds(run.durationUs)} s</text>`;
  }

  function notes() {
    txt('runTitle',run.title);
    txt('stageTitle',run.title);txt('reviewMode',run.demo?'Simulation / frame inspection':'Local clip / frame inspection');
    txt('provenanceTitle',run.demo?'Interactive simulation':'Your local clip');
    txt('provenanceNote',run.demo?'The scenes and measurements are fictional. No athlete data is shown.':'Original frames are authoritative. Expanded frames, if supplied, are labeled separately.');
    txt('clipLength',run.demo?'15-second examples':`${seconds(run.durationUs)}-second clip`);
    txt('footProvenance',run.demo?'Coaching prototype / simulated examples':'Coaching prototype / local clip review');
    txt('sourceNote',run.demo?'Simulated footage and values for testing the interface.':`${run.discipline==='DH'?'Downhill':'Super-G'} review · ${run.width} × ${run.height}.${run.credit?` ${run.credit}`:''}${run.expanded?` Expanded render: ${run.expanded.method}.`:''}`);
    txt('reference',run.demo?'Simulated reference line':(run.landmarks.length>=2?'Reference from matched video landmarks':'Add equivalent landmarks from available footage.'));
    const rows=M.sections(run);
    $('sections').replaceChildren(...rows.map(r=>{
      const b=document.createElement('button'), title=document.createElement('span'), n=document.createElement('span');
      b.className='section-row';title.textContent=r.label;n.className=`mono ${r.changeUs>0?'loss':'gain'}`;n.textContent=`${M.signed(r.changeUs/M.US)} s`;b.append(title,n);
      b.onclick=()=>{stop();request(M.atTime(run,mode,run.frames[r.frame].tUs).index,{scrubbing:true});};return b;
    }));
    const loss=rows.filter(r=>r.changeUs>0).sort((a,b)=>b.changeUs-a.changeUs)[0];
    const gain=rows.filter(r=>r.changeUs<0).sort((a,b)=>a.changeUs-b.changeUs)[0];
    txt('summary',rows.length?`${run.demo?'Simulation. ':''}${gain?`Most time gained: ${gain.label} (${seconds(-gain.changeUs)} s). `:''}${loss?`Most time lost: ${loss.label} (${seconds(loss.changeUs)} s).`:''}${!gain&&!loss?'Matched sections were even.':''}`:'A comparison needs two or more visible shared landmarks with reference times. No opponent telemetry is required.');
  }

  function stop(){playing=false;cancelAnimationFrame(raf);txt('play',ended?'↺ Replay sequence':'▶ Play sequence');}
  function animation(now){
    if(!playing)return;
    const t=startUs+Math.max(0,now-startClock)*1000*Number($('rate').value);
    if(t>=run.durationUs){ended=true;stop();request(M.select(run,mode,Infinity).end);phase(presented?.index===desired.index?'Inspect the run':'Decoding final frame...');return;}
    request(M.atTime(run,mode,t).index);raf=requestAnimationFrame(animation);
  }
  function play(){
    if(playing){stop();phase('Inspect the run');return;}
    if(ended||desired.index===desired.end)request(0);
    ended=false;playing=true;startUs=desired.tUs;startClock=performance.now();txt('play','Ⅱ Pause');phase('Playing');raf=requestAnimationFrame(animation);
  }
  function install(next, files=null){
    stop();ended=false;generation++;epoch++;busy=false;decoding();
    for(const b of cache.values())b.close();cache.clear();run=next;assets=files;desired=null;presented=null;
    mode=run.demo?'expanded':'original';film.width=run.width;film.height=run.height;scene.style.aspectRatio=`${run.width}/${run.height}`;
    $('mode').replaceChildren(...(run.demo?[['expanded','240-grid preview'],['original','60-grid preview']]:[['original','Original frames'],...(run.expanded?[['expanded','Expanded frames']]:[])]).map(([v,t])=>new Option(t,v)));
    $('mode').value=mode;$('dh').setAttribute('aria-pressed',String(run.discipline==='DH'&&run.demo));$('sg').setAttribute('aria-pressed',String(run.discipline==='SG'&&run.demo));
    $('annotate').hidden=run.demo;$('gapExample').hidden=!run.demo;$('shot').value='';chart();notes();request(0);
  }
  function step(delta){stop();ended=false;request(desired.index+delta,{scrubbing:true});}
  $('play').onclick=play;$('back').onclick=()=>step(-1);$('next').onclick=()=>step(1);
  slider.oninput=()=>{stop();ended=false;request(Number(slider.value),{scrubbing:true});};
  $('mode').onchange=()=>{stop();ended=false;const t=desired.tUs;mode=$('mode').value;desired=null;presented=null;request(M.atTime(run,mode,t).index);};
  $('rate').onchange=()=>{if(playing){startUs=desired.tUs;startClock=performance.now();}};
  for(const id of ['dh','sg'])$(id).onclick=()=>{importToken++;install(M.fixture(id.toUpperCase()));txt('loadStatus','Your selected files are read locally. They are not uploaded.');$('loadStatus').dataset.state='ready';};
  $('gapExample').onclick=()=>{stop();ended=false;request(M.atTime(run,mode,7_250_000).index,{scrubbing:true});phase('Tracking gap / no point evidence');};
  $('retry').onclick=()=>{busy=false;decoding('Opening selected frame...');phase('Decoding selected frame...');pump();};
  addEventListener('keydown',(e)=>{if(e.altKey||e.ctrlKey||e.metaKey||(e.target instanceof Element && e.target.closest('input,button,select,textarea,summary')))return;if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}else if(e.code==='Space'){e.preventDefault();play();}});

  let importToken=0;
  $('bundle').onchange=async()=>{
    const files=[...$('bundle').files], token=++importToken;
    $('bundle').value='';if(!files.length)return;
    txt('loadStatus','Reading frame bundle...');$('loadStatus').dataset.state='loading';
    try{
      const doc=files.filter(f=>f.name==='frames.json');
      if(doc.length!==1||doc[0].size>3*1024*1024)throw new Error('Choose a folder with exactly one small frames.json.');
      const root=doc[0].webkitRelativePath.replace(/frames\.json$/,'');
      const map=new Map(files.filter(f=>f.webkitRelativePath.startsWith(root)).map(f=>[f.webkitRelativePath.slice(root.length),f]));
      const data=JSON.parse(await doc[0].text()), next=M.validate(data);
      if(next.demo)throw new Error('Use the discipline buttons for simulations.');
      const required=[...next.frames.map(f=>f.file),...(next.expanded?.frames.map((_,i)=>M.frameFile(next,M.select(next,'expanded',i)))??[])];
      if(required.some(file=>!map.has(file)||map.get(file).size>20*1024*1024))throw new Error('A required frame is missing or too large.');
      if(token!==importToken)return;
      install(next,map);txt('loadStatus',`${next.frames.length} original frames indexed locally.`);$('loadStatus').dataset.state='ready';
    }catch(e){if(token===importToken){txt('loadStatus',e instanceof SyntaxError?'That manifest is not valid JSON. Choose the frame bundle folder again.':String(e.message).slice(0,160));$('loadStatus').dataset.state='error';}}
  };

  function edit(mutator){
    if(run.demo||playing||!presented||presented.between||desired.index!==presented.index){txt('loadStatus','Pause on a decoded original frame first.');return;}
    try{
      const raw={...run,observations:[...run.observations],matches:[...run.matches]};
      mutator(raw,presented.source);run=M.validate(raw);notes();chart();paint(presented,cache.get(M.frameFile(run,presented)));
      txt('loadStatus','Annotation updated. Save to keep it.');
    }catch(e){txt('loadStatus',String(e.message).slice(0,160));}
  }
  function mark(x,y,visible){edit((raw,i)=>{
    const shot=$('shot').value.trim();if(!shot)throw new Error('Name the shot before annotating. Use a new label after a cut.');
    const old=raw.observations.find(p=>p.frame===i);
    raw.observations=raw.observations.filter(p=>p.frame!==i);
    raw.observations.push({frame:i,shot,x,y,visible,origin:'manual',...(old?.speed?{speed:old.speed}:{})});
  });}
  film.onclick=(e)=>{if(run.demo)return;const b=film.getBoundingClientRect();mark((e.clientX-b.left)/b.width,(e.clientY-b.top)/b.height,true);};
  $('gap').onclick=()=>mark(null,null,false);
  $('match').onclick=()=>edit((raw,i)=>{
    const label=$('landmark').value.trim(), evidence=$('matchEvidence').value.trim();
    if(!$('refSeconds').value || !label || !evidence)throw new Error('Enter a landmark, a reference time from footage and its evidence.');
    raw.matches=raw.matches.filter(p=>p.frame!==i);
    const u=$('matchUncertainty').value;
    raw.matches.push({frame:i,label,evidence,refUs:Math.round(Number($('refSeconds').value)*M.US),...(u?{uncertaintyUs:Math.round(Number(u)*M.US)}:{})});raw.matches.sort((a,b)=>a.frame-b.frame);
  });
  $('save').onclick=()=>{
    if(run.demo)return;
    const {points,landmarks,durationUs,demo,...clean}=run;
    const url=URL.createObjectURL(new Blob([JSON.stringify(clean,null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='frames.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    txt('loadStatus','Saved a manifest. Keep it with the matching frame files.');
  };

  install(M.fixture('DH'));
})();
