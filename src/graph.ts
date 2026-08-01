import { writeFileSync, mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Brain } from './brain.js'

// `epiphany graph` — see your brain, not read it. Renders every memory as a node and every
// reasoning connection (because / builds_on / contradicts ...) as an edge, in an interactive
// force-directed graph. Similarity links show as faint threads. Hover a node to read the full
// memory; drag, zoom, pan, search. A self-contained HTML file, no network, nothing leaves disk.

const DB_PATH = process.env.EPIPHANY_DB_PATH ?? join(homedir(), '.epiphany', 'brain.db')
const OUT = join(homedir(), '.epiphany', 'graph.html')

export function runGraph(): void {
  const brain = new Brain(DB_PATH)
  const memories = brain.all()
  const edges = brain.allEdges()
  const links = brain.allLinks()
  brain.close()

  if (memories.length === 0) {
    console.log('Your brain is empty, so there is nothing to graph yet.')
    return
  }

  // Strip embeddings; the graph only needs id, content, source.
  const data = {
    nodes: memories.map(m => ({ id: m.id, content: m.content, source: m.source })),
    edges,
    links,
  }
  const counts = `${memories.length} memories · ${edges.length} reasoning connections · ${links.length} similarity links`

  mkdirSync(dirname(OUT), { recursive: true })
  writeFileSync(OUT, renderHtml(data, counts))
  console.log(`Graph written to ${OUT}`)

  if (platform() === 'darwin') {
    try {
      execFileSync('open', [OUT])
      console.log('Opened it in your browser.')
      return
    } catch {
      // fall through to manual instructions
    }
  }
  console.log(`Open it in your browser:\n  file://${OUT}`)
}

function renderHtml(data: unknown, counts: string): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>Epiphany — your brain</title>',
    `<style>${CSS}</style></head><body>`,
    `<div id="hud"><span class="brand">Epiphany</span><span class="muted">${counts}</span>`,
    '<input id="search" placeholder="search memories..." spellcheck="false"></div>',
    '<canvas id="c"></canvas>',
    '<div id="panel"></div>',
    '<div id="hint">drag a node · scroll to zoom · drag background to pan · hover to read · press F to fit</div>',
    `<script>var DATA=${JSON.stringify(data)};\n${SCRIPT}</script>`,
    '</body></html>',
  ].join('\n')
}

const CSS = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: #0b0e14; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
  #c { display: block; position: fixed; inset: 0; }
  #hud { position: fixed; top: 12px; left: 12px; z-index: 3; display: flex; gap: 12px; align-items: center; background: rgba(16,20,28,0.82); border: 1px solid rgba(120,140,170,0.18); border-radius: 10px; padding: 8px 12px; backdrop-filter: blur(6px); }
  #hud .brand { color: #eaf0fb; font-weight: 700; letter-spacing: .2px; }
  #hud .muted { color: #8a97ad; font-size: 12px; }
  #search { background: rgba(10,13,19,0.9); border: 1px solid rgba(120,140,170,0.25); border-radius: 7px; color: #e6ecf7; padding: 5px 9px; font-size: 13px; outline: none; width: 200px; }
  #search:focus { border-color: rgba(120,200,255,0.6); }
  #panel { position: fixed; top: 12px; right: 12px; width: 340px; max-height: calc(100% - 24px); overflow-y: auto; z-index: 3; display: none; background: rgba(16,20,28,0.92); border: 1px solid rgba(120,140,170,0.2); border-radius: 12px; padding: 14px; backdrop-filter: blur(6px); }
  #panel .pid { color: #7fc8ff; font-size: 12px; font-weight: 700; margin-bottom: 6px; }
  #panel .psrc { color: #6f7d93; font-weight: 500; }
  #panel .pcontent { color: #e6ecf7; font-size: 14px; line-height: 1.5; white-space: pre-wrap; }
  #panel .pconn { margin-top: 12px; padding-top: 10px; border-top: 1px solid rgba(120,140,170,0.18); }
  #panel .pconn > div { color: #9fb0c8; font-size: 12px; line-height: 1.6; }
  #panel .pconn b { color: #7fc8ff; font-weight: 600; }
  #hint { position: fixed; bottom: 10px; left: 12px; z-index: 3; color: #5b6678; font-size: 11px; }
`

// The renderer. No backticks and no template interpolation inside this string, so it survives
// being embedded verbatim. DATA is injected just above it.
const SCRIPT = `(function(){
  var canvas=document.getElementById('c'), ctx=canvas.getContext('2d');
  var panel=document.getElementById('panel'), search=document.getElementById('search');
  var DPR=Math.min(window.devicePixelRatio||1,2), W=0, H=0;

  var nodes=DATA.nodes.map(function(n){return {id:n.id,content:n.content,source:n.source,x:0,y:0,vx:0,vy:0,deg:0};});
  var byId={}; nodes.forEach(function(n){byId[n.id]=n;});
  var edges=DATA.edges.filter(function(e){return byId[e.src]&&byId[e.dst];});
  var links=DATA.links.filter(function(l){return byId[l.a]&&byId[l.b];});
  edges.forEach(function(e){byId[e.src].deg++;byId[e.dst].deg++;});
  links.forEach(function(l){byId[l.a].deg+=0.5;byId[l.b].deg+=0.5;});
  for(var i=0;i<nodes.length;i++){var a=i/Math.max(1,nodes.length)*Math.PI*2;nodes[i].x=Math.cos(a)*220+(Math.random()-0.5)*50;nodes[i].y=Math.sin(a)*220+(Math.random()-0.5)*50;}

  function hue(s){var h=0;for(var k=0;k<s.length;k++){h=(h*31+s.charCodeAt(k))%360;}return h;}
  function nodeColor(n){return 'hsl('+hue(n.source)+',58%,62%)';}
  function radius(n){return 4+Math.sqrt(n.deg)*2.3;}
  function shortLabel(s){s=s.replace(/\\s+/g,' ').trim();return s.length>28?s.slice(0,27)+'\\u2026':s;}
  function escapeHtml(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}

  var scale=1,ox=0,oy=0,alpha=1,query='';
  var hover=null,selected=null,dragging=null,panning=false,lastX=0,lastY=0,moved=false;

  function resize(){W=window.innerWidth;H=window.innerHeight;canvas.width=W*DPR;canvas.height=H*DPR;canvas.style.width=W+'px';canvas.style.height=H+'px';}
  window.addEventListener('resize',resize);resize();ox=W/2;oy=H/2;

  function sx(x){return x*scale+ox;}
  function sy(y){return y*scale+oy;}
  function wx(px){return (px-ox)/scale;}
  function wy(py){return (py-oy)/scale;}

  function step(){
    var rep=1500,grav=0.028;
    for(var a=0;a<nodes.length;a++){var na=nodes[a];
      for(var b=a+1;b<nodes.length;b++){var nb=nodes[b];
        var dx=na.x-nb.x,dy=na.y-nb.y,d2=dx*dx+dy*dy+0.01,d=Math.sqrt(d2),f=rep/d2;
        var fx=dx/d*f,fy=dy/d*f;na.vx+=fx;na.vy+=fy;nb.vx-=fx;nb.vy-=fy;}}
    function spring(A,B,rest,k){var dx=B.x-A.x,dy=B.y-A.y,d=Math.sqrt(dx*dx+dy*dy)+0.01,f=(d-rest)*k,fx=dx/d*f,fy=dy/d*f;A.vx+=fx;A.vy+=fy;B.vx-=fx;B.vy-=fy;}
    edges.forEach(function(e){spring(byId[e.src],byId[e.dst],80,0.03);});
    links.forEach(function(l){spring(byId[l.a],byId[l.b],150,0.01*(l.weight||0.5));});
    for(var j=0;j<nodes.length;j++){var n=nodes[j];n.vx+=-n.x*grav;n.vy+=-n.y*grav;if(n===dragging){n.vx=0;n.vy=0;continue;}n.x+=n.vx*alpha;n.y+=n.vy*alpha;n.vx*=0.82;n.vy*=0.82;}
    if(alpha>0.05)alpha*=0.994;
  }

  function draw(){
    ctx.setTransform(DPR,0,0,DPR,0,0);
    ctx.fillStyle='#0b0e14';ctx.fillRect(0,0,W,H);
    ctx.lineWidth=1;
    links.forEach(function(l){var A=byId[l.a],B=byId[l.b];ctx.strokeStyle='rgba(120,140,170,0.09)';ctx.beginPath();ctx.moveTo(sx(A.x),sy(A.y));ctx.lineTo(sx(B.x),sy(B.y));ctx.stroke();});
    edges.forEach(function(e){var A=byId[e.src],B=byId[e.dst];
      var hot=(hover&&(hover.id===e.src||hover.id===e.dst))||(selected&&(selected.id===e.src||selected.id===e.dst));
      ctx.strokeStyle=hot?'rgba(127,200,255,0.9)':'rgba(127,200,255,0.26)';ctx.lineWidth=hot?2:1.2;
      ctx.beginPath();ctx.moveTo(sx(A.x),sy(A.y));ctx.lineTo(sx(B.x),sy(B.y));ctx.stroke();
      var ang=Math.atan2(sy(B.y)-sy(A.y),sx(B.x)-sx(A.x)),r=radius(B)*scale+3;
      var hxp=sx(B.x)-Math.cos(ang)*r,hyp=sy(B.y)-Math.sin(ang)*r;
      ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.moveTo(hxp,hyp);ctx.lineTo(hxp-Math.cos(ang-0.4)*7,hyp-Math.sin(ang-0.4)*7);ctx.lineTo(hxp-Math.cos(ang+0.4)*7,hyp-Math.sin(ang+0.4)*7);ctx.closePath();ctx.fill();
      if(hot){var mx=(sx(A.x)+sx(B.x))/2,my=(sy(A.y)+sy(B.y))/2;ctx.fillStyle='rgba(210,225,255,0.95)';ctx.font='11px ui-sans-serif,system-ui';ctx.fillText(e.rel,mx+4,my-3);}
    });
    nodes.forEach(function(n){var r=radius(n)*scale,dim=(query&&n.content.toLowerCase().indexOf(query)<0);
      ctx.beginPath();ctx.arc(sx(n.x),sy(n.y),r,0,Math.PI*2);ctx.fillStyle=dim?'rgba(90,100,120,0.22)':nodeColor(n);ctx.fill();
      if(n===hover||n===selected){ctx.lineWidth=2;ctx.strokeStyle='#fff';ctx.stroke();}
      if(scale>0.55&&!dim){ctx.fillStyle='rgba(220,228,240,0.82)';ctx.font='11px ui-sans-serif,system-ui';ctx.fillText(shortLabel(n.content),sx(n.x)+r+4,sy(n.y)+4);}
    });
  }

  function fitView(){
    if(!nodes.length)return;
    var minx=1e9,miny=1e9,maxx=-1e9,maxy=-1e9;
    nodes.forEach(function(n){if(n.x<minx)minx=n.x;if(n.y<miny)miny=n.y;if(n.x>maxx)maxx=n.x;if(n.y>maxy)maxy=n.y;});
    var spanx=Math.max(1,maxx-minx),spany=Math.max(1,maxy-miny);
    scale=Math.max(0.2,Math.min(2.4,Math.min(W/spanx,H/spany)*0.72));
    var cx=(minx+maxx)/2,cy=(miny+maxy)/2;ox=W/2-cx*scale;oy=H/2-cy*scale;
  }
  for(var wu=0;wu<260;wu++)step();fitView();
  window.addEventListener('keydown',function(e){if(e.key==='f'||e.key==='F'){userTouched=false;frames=0;fitView();}});

  // Keep the camera framing the cloud while it settles, until the user takes over.
  var userTouched=false,frames=0;
  function loop(){frames++;if(!userTouched&&frames<240)fitView();step();draw();requestAnimationFrame(loop);}loop();

  function nodeAt(px,py){var best=null,bd=1e9;nodes.forEach(function(n){var dx=sx(n.x)-px,dy=sy(n.y)-py,d=dx*dx+dy*dy,r=radius(n)*scale+5;if(d<r*r&&d<bd){bd=d;best=n;}});return best;}

  function showPanel(n){if(!n){panel.style.display='none';return;}
    var h='<div class="pid">#'+n.id+' <span class="psrc">'+escapeHtml(n.source)+'</span></div>';
    h+='<div class="pcontent">'+escapeHtml(n.content)+'</div>';
    var outs=edges.filter(function(e){return e.src===n.id;}),ins=edges.filter(function(e){return e.dst===n.id;});
    if(outs.length||ins.length){h+='<div class="pconn">';
      outs.forEach(function(e){h+='<div><b>'+e.rel+'</b> &rarr; #'+e.dst+' '+escapeHtml(shortLabel(byId[e.dst].content))+'</div>';});
      ins.forEach(function(e){h+='<div>#'+e.src+' '+escapeHtml(shortLabel(byId[e.src].content))+' <b>'+e.rel+'</b> &rarr; this</div>';});
      h+='</div>';}
    panel.innerHTML=h;panel.style.display='block';}

  search.addEventListener('input',function(){query=search.value.toLowerCase();});
  canvas.addEventListener('mousemove',function(e){var px=e.clientX,py=e.clientY;
    if(dragging){dragging.x=wx(px);dragging.y=wy(py);moved=true;return;}
    if(panning){ox+=px-lastX;oy+=py-lastY;lastX=px;lastY=py;moved=true;return;}
    var n=nodeAt(px,py);if(n!==hover){hover=n;showPanel(n||selected);canvas.style.cursor=n?'pointer':'default';}});
  canvas.addEventListener('mousedown',function(e){userTouched=true;var px=e.clientX,py=e.clientY;moved=false;var n=nodeAt(px,py);if(n){dragging=n;}else{panning=true;lastX=px;lastY=py;}});
  window.addEventListener('mouseup',function(){if(dragging&&!moved){selected=dragging;showPanel(selected);}else if(panning&&!moved){selected=null;showPanel(null);}dragging=null;panning=false;});
  canvas.addEventListener('wheel',function(e){e.preventDefault();userTouched=true;var px=e.clientX,py=e.clientY,wxp=wx(px),wyp=wy(py);scale*=Math.exp(-e.deltaY*0.001);scale=Math.max(0.2,Math.min(4,scale));ox=px-wxp*scale;oy=py-wyp*scale;},{passive:false});
})();`
