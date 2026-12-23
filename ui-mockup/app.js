'use strict';
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const ids = Object.keys(entities);
const state = {
  page:'Explorer', view:'graph', selected:'machine', tab:'Overview', date:'2026-05-15',
  rev:head(), kinds:new Set(Object.keys(kinds)), predicate:'', route:null, focus:null,
  zoom:1, pan:[0,0], positions:{}, labels:true, edges:true, period:'Year', mode:'Seeded'
};
const day = 86400000;
const iso = ms => new Date(ms).toISOString().slice(0,10);
const offset = (date,n) => iso(Date.parse(date)+n*day);
const dateText = (date,year=true) => new Date(date).toLocaleDateString('en-US',{
  month:'short',day:'numeric',year:year?'numeric':undefined,timeZone:'UTC'
});
const spanText = (from,to) => dateText(from,false)+' – '+dateText(offset(to,-1));
const esc = value => String(value).replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const cssKind = kind => `--color:${kinds[kind].color};--ink-fg:${kinds[kind].ink};--tile:${kinds[kind].bg}`;
const tile = (key,size=18) => `<span class="tile" style="${cssKind(entities[key].kind)}">${icon(entities[key].kind,size)}</span>`;
const dot = kind => `<span class="dot" style="${cssKind(kind)}"></span>`;
const pill = kind => `<span class="tag" style="${cssKind(kind)}">${kinds[kind].label}</span>`;
const btn = (action,body,cls='btn',val='') => `<button type="button" class="${cls}" data-action="${action}" data-value="${esc(val)}">${body}</button>`;
const ib = (action,glyph,title) => `<button class="icon-btn" type="button" data-action="${action}" aria-label="${title}" title="${title}">${icon(glyph)}</button>`;
const recordName = f => `${entities[f.a].name} ${predicates[f.predicate][0]} ${entities[f.b].name}`;
const selected = key => key===state.selected;
const connected = (key,f) => f.a===key || f.b===key;
const opposite = (key,f) => f.a===key? f.b:f.a;
const rel = (key,f) => predicates[f.predicate][f.a===key?0:1];
const entityOptions = key => ids.map(k=>`<option value="${k}" ${k===key?'selected':''}>${entities[k].name}</option>`).join('');
const predOptions = key => Object.entries(predicates).map(([k,v])=>`<option value="${k}" ${k===key?'selected':''}>${v[0]}</option>`).join('');
const revOptions = r => docs.slice().reverse().map(d=>`<option value="${d.rev}" ${r===d.rev?'selected':''}>Rev. ${d.rev} · ${dateText(d.on)}</option>`).join('');
const pending = () => proposals.filter(p=>!p.resolved).length;
const filterCount = () => Object.keys(kinds).length-state.kinds.size + Number(!!state.predicate);
function filtered(){
  const inType = k=>state.kinds.has(entities[k].kind);
  const links = snapshot(state.date,state.rev).filter(f=>inType(f.a) && inType(f.b) && (!state.predicate||f.predicate===state.predicate));
  const keys = ids.filter(k=>inType(k) && (!state.predicate || links.some(f=>connected(k,f))));
  return {links,keys};
}
function resetFilters(){
  state.kinds=new Set(Object.keys(kinds)); state.predicate=''; state.route=null; state.focus=null;
}
function slice(){
  const {links,keys}=filtered();
  if(state.focus){
    const local=links.filter(f=>connected(state.focus,f));
    return {keys:keys.filter(k=>k===state.focus||local.some(f=>connected(k,f))),links:local};
  }
  if(!state.route) return {links,keys};
  const route=findRoute(links,...state.route);
  if(!route) return {keys:[],links:[]};
  return {keys:route.keys,links:route.links};
}
// Follow either direction, retaining the original arrow and citation for every step.
function findRoute(links,start,end){
  const queue=[{keys:[start],links:[]}], seen=new Set([start]);
  for(const path of queue){
    const last=path.keys.at(-1);
    if(last===end) return path;
    for(const f of links.filter(f=>connected(last,f))){
      const k=opposite(last,f);
      if(seen.has(k)) continue;
      seen.add(k);
      queue.push({keys:[...path.keys,k],links:[...path.links,f]});
    }
  }
}
function renderNav(){
  $('#nav').innerHTML = ['Explorer','Sources','Schema','Review','History'].map((page,i)=>
    `<button data-action="nav" data-value="${page}" ${page===state.page?'aria-current="page"':''}>
    ${icon(['graph','sources','schema','review','history'][i])}${page}${i===3&&pending()?`<span class="badge">${pending()}</span>`:''}</button>`).join('');
  document.title=state.page+' · kg-next';
}
function render(){
  renderNav();
  const other=state.page!=='Explorer';
  $('#explorer').hidden=other;
  $('#page').hidden=!other;
  if(other) {renderPage(); return;}
  renderExplorer();
}
function renderExplorer(){
  const s=state, {keys,links}=slice();
  if(!keys.includes(s.selected)) s.selected=null;
  $('#valid').innerHTML=icon('calendar')+'<span class="muted">Valid on</span>'+dateText(s.date)+icon('down',14);
  $('#known').innerHTML=icon('history')+'<span class="muted">Known at</span> Rev. '+s.rev+icon('down',14);
  $('#valid').setAttribute('aria-label','Valid on '+dateText(s.date));
  $('#known').setAttribute('aria-label','Known at revision '+s.rev);
  $('#filters').classList.toggle('is-active',!!filterCount());
  $('#filters span').textContent='Filters'+(filterCount()?` (${filterCount()})`:'');
  $('#findPath').classList.toggle('is-active',!!s.route);
  $('#counts').innerHTML=`${keys.length} ${keys.length===1?'entity':'entities'} <b>•</b> ${links.length} relationship${links.length===1?'':'s'}`;
  $('.switch [data-action=graph]').classList.toggle('active',s.view==='graph');
  $('.switch [data-action=table]').classList.toggle('active',s.view==='table');
  $('#canvas').classList.toggle('list',s.view==='table');
  $('#legend').innerHTML=Object.entries(kinds).map(([kind,info])=>`<button data-action="kind" data-value="${kind}" aria-pressed="${s.kinds.has(kind)}" class="legend-item ${s.kinds.has(kind)?'':'off'}">${dot(kind)}${info.label}</button>`).join('');
  $('#routeBanner').hidden=!s.route&&!s.focus;
  if(s.focus) $('#routeBanner').innerHTML=icon('target',16)+'Neighbors'+ib('clearRoute','close','Clear neighborhood');
  if(s.route) $('#routeBanner').innerHTML=icon('route',16)+(links.length?links.length+' step'+(links.length>1?'s':''):'No path')+ib('clearRoute','close','Clear path');
  $('#counts').hidden=!!(s.route||s.focus);
  const noResults=(!keys.length || (!links.length && s.view==='table'));
  $('#empty').hidden=!noResults;
  if(noResults) $('#empty').innerHTML=`<strong>${s.route?'No path in this snapshot':'No matching '+(s.view==='table'?'relationships':'entities')}</strong>${btn('clearFilters','Clear filters and path','text-btn')}`;
  renderInspector(links);
  timeline();
  $('#tableView').hidden=s.view!=='table';
  if(s.view==='table') $('#tableView').innerHTML=factTable(links);
  else drawNetwork();
}

function nodeLink(k){
  return btn('select',tile(k,16)+entities[k].name,'node-info',k);
}
function factTable(links){
  return `<table><thead><tr><th>Subject</th><th>Relationship</th><th>Object</th><th>Source</th></tr></thead><tbody>${links.map(f=>
    `<tr class="${connected(state.selected,f)?'tinted':''}"><td>${nodeLink(f.a)}</td><td>${btn('fact',predicates[f.predicate][0]+icon('arrow',14),'text-btn',f.id)}</td><td>${nodeLink(f.b)}</td><td>${btn('doc',esc(source(f.rev).ref),'text-btn',f.rev)}</td></tr>`).join('')}</tbody></table>`;
}
function transform(){
  const [x,y]=state.pan;
  $('#world').style.transform=`translate(${x}px,${y}px) scale(${state.zoom})`;
  $('#zoom').textContent=Math.round(state.zoom*100)+'%';
  $('[data-action=minus]').disabled=state.zoom<=.45;
  $('[data-action=plus]').disabled=state.zoom>=2.3;
}
function zoom(n){
  state.zoom=Math.max(.45,Math.min(2.3,Math.round(n*100)/100));
  transform();
}
function fit(reset=false){
  state.pan=[0,0]; state.zoom=1;
  if(reset) state.positions={};
  drawNetwork();
}
let layout={};
function drawNetwork(){
  if(state.page!=='Explorer'||state.view!=='graph') return;
  const w=$('#scene').clientWidth, h=$('#scene').clientHeight;
  if(!w||!h)return;
  const {links,keys}=slice(), narrow=w<630;
  const scale=Math.min(1.25,Math.max(.7,Math.min((w+130)/1100,(h+100)/700)));
  const top=Math.min(94,h*.175), bottom=narrow?Math.min(105,h*.225):Math.min(98,h*.205);
  const margin=Math.min(58,w*.09), innerW=w-margin*2, innerH=h-top-bottom;
  const font=Math.max(narrow?11:12,Math.min(15,Math.round(13*scale)));
  const edgeFont=Math.max(10.8,Math.min(13,11.5*scale));
  $('#world').style.setProperty('--label',font+'px');
  $('#world').style.setProperty('--edge-size',edgeFont+'px');
  layout={};
  for(const [i,k] of keys.entries()){
    const e=entities[k];
    const d=Math.round((selected(k)?74:k==='machine'?59:['organization','site'].includes(e.kind)?54:48)*scale);
    let x=margin+e.x*innerW, y=top+e.y*innerH;
    if(narrow && !state.route) {
      const positions={atlas:[.1,.07],north:[.52,0],nova:[.91,.1],liam:[.05,.31],birch:[.23,.52],machine:[.51,.38],maya:[.86,.45],south:[.06,.78],motor:[.34,.96],sensor:[.63,.74],control:[.88,.95]};
      const p=positions[k];
      x=margin+p[0]*innerW; y=top+p[1]*innerH;
    }
    if(state.route){
      const step=i/Math.max(1,keys.length-1);
      x=narrow?w*(.5+Math.sin(i*2)*.2):w*(.15+step*.7);
      y=narrow?top+innerH*step:h*(.5+Math.sin(i*2.5)*.09);
    }
    if(state.positions[k]) [x,y]=state.positions[k];
    layout[k]={x,y,r:d/2};
  }
  $('#nodes').innerHTML=keys.map(k=>{
    const e=entities[k], p=layout[k];
    return `<button class="node ${selected(k)?'selected':''}" data-action="select" data-value="${k}" aria-label="${e.name}" aria-pressed="${selected(k)}" style="left:${p.x}px;top:${p.y}px;--d:${2*p.r}px;${cssKind(e.kind)}">
      ${icon(e.kind,26)}${state.labels?`<span class="label">${e.name}</span>`:''}</button>`;
  }).join('');
  // Work in graph coordinates so the label layout stays stable during zoom.
  const occupied=[];
  for(const node of $$('#nodes .node')){
    const k=node.dataset.value, {x,y,r}=layout[k], pad=selected(k)?10:4;
    occupied.push({x,y,w:r+pad,h:r+pad});
    const label=node.querySelector('.label');
    if(label)occupied.push({x,y:y+r+label.offsetHeight/2+(selected(k)?14:7),w:label.offsetWidth/2,h:label.offsetHeight/2});
  }
  $('#links').innerHTML=links.map(f=>drawEdge(f,scale,narrow,edgeFont,occupied)).join('');
  transform();
}
function drawEdge(f,scale,narrow,fs,occupied){
  const p=layout[f.a], q=layout[f.b], key=state.selected;
  const dx=q.x-p.x,dy=q.y-p.y, len=Math.hypot(dx,dy)||1;
  const bend=state.route?0:f.curve*scale;
  const cx=(p.x+q.x)/2-dy/len*bend*2, cy=(p.y+q.y)/2+dx/len*bend*2;
  const start=Math.atan2(cy-p.y,cx-p.x), end=Math.atan2(q.y-cy,q.x-cx);
  const ax=p.x+Math.cos(start)*(p.r+(selected(f.a)?7:3)), ay=p.y+Math.sin(start)*(p.r+(selected(f.a)?7:3));
  const bx=q.x-Math.cos(end)*(q.r+(selected(f.b)?10:6)), by=q.y-Math.sin(end)*(q.r+(selected(f.b)?10:6));
  const path=`M${ax},${ay} Q${cx},${cy} ${bx},${by}`;
  const label=predicates[f.predicate][0], width=label.length*fs*.53+11;
  let show=false,x,y;
  if(state.edges && (!narrow || !!state.route)){
    const bias=dy>65?.57:dy<-65?.43:.5;
    for(const delta of [0,.05,-.05,.1,-.1,.15,-.15,.2,-.2]){
      const t=bias+delta;
      const mid=(a,c,b)=>(1-t)**2*a+2*(1-t)*t*c+t*t*b;
      x=mid(ax,cx,bx);y=mid(ay,cy,by);
      if(occupied.some(b=>Math.abs(x-b.x)<b.w+width/2 && Math.abs(y-b.y)<b.h+9))continue;
      occupied.push({x,y,w:width/2,h:9});show=true;break;
    }
  }
  return `<g class="edge ${connected(key,f)?'related':''} ${state.route?'in-path':''}" data-action="fact" data-value="${f.id}" role="button" tabindex="0" aria-label="${recordName(f)}">
    <title>${recordName(f)}</title><path class="line" d="${path}"/>
    <path d="${path}" stroke="transparent" fill="none" stroke-width="15"/>
    <path transform="translate(${bx},${by}) rotate(${end*180/Math.PI})" d="M0 0 -8 -3.7 -7 0 -8 3.7Z" fill="currentColor"/>
    ${show?`<g transform="translate(${x},${y})"><rect x="${-width/2}" y="-9" width="${width}" height="18"/><text text-anchor="middle" dy=".35em">${label}</text></g>`:''}</g>`;
}
let drag=null, suppressClick=false;
$('#scene').addEventListener('pointerdown',e=>{
  if(e.button!==0) return;
  const key=e.target.closest('.node')?.dataset.value;
  drag={start:[e.clientX,e.clientY],base:key?[layout[key].x,layout[key].y]:state.pan,key};
});
window.addEventListener('pointermove',e=>{
  if(!drag)return;
  const dx=e.clientX-drag.start[0],dy=e.clientY-drag.start[1];
  if(!drag.moved && Math.hypot(dx,dy)<5)return;
  drag.moved=true;
  $('#scene').classList.add('dragging');
  if(drag.key){
    state.positions[drag.key]=[drag.base[0]+dx/state.zoom,drag.base[1]+dy/state.zoom];
    drawNetwork();
  }else{
    state.pan=[drag.base[0]+dx,drag.base[1]+dy];transform();
  }
});
function endDrag(){
  if(drag?.moved){suppressClick=true; setTimeout(()=>suppressClick=false,10);}
  drag=null; $('#scene').classList.remove('dragging');
}
window.addEventListener('pointerup',endDrag);
window.addEventListener('pointercancel',endDrag);
$('#scene').addEventListener('wheel',e=>{
  e.preventDefault();zoom(state.zoom-(e.deltaY>0?.1:-.1));
},{passive:false});
new ResizeObserver(drawNetwork).observe($('#scene'));
