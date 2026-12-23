const pop=$('#popover'), search=$('#search');
let popAnchor=null, toastTimeout;
function notify(message){
  clearTimeout(toastTimeout);
  $('#toast').textContent=message;
  $('#toast').hidden=false;
  toastTimeout=setTimeout(()=>$('#toast').hidden=true,3000);
}
function closeMenu(){
  pop.hidden=true;pop.innerHTML='';popAnchor=null;
  search.value='';search.setAttribute('aria-expanded','false');
}
function menu(anchor,content,width=255){
  if(anchor!==search)play(true);
  popAnchor=anchor;
  pop.innerHTML=content;pop.hidden=false;
  const rect=(anchor===search?$('.search'):anchor).getBoundingClientRect();
  pop.style.width=Math.min(width,innerWidth-24)+'px';
  pop.style.maxHeight=Math.min(465,innerHeight-28)+'px';
  const w=pop.offsetWidth,h=pop.offsetHeight;
  pop.style.left=Math.max(12,Math.min(rect.left,innerWidth-w-12))+'px';
  const top=rect.bottom+h+18<=innerHeight||rect.top<h+18?rect.bottom+7:rect.top-h-7;
  pop.style.top=Math.max(10,Math.min(innerHeight-h-10,top))+'px';
}
function choice(action,name,val,active=false,glyph=''){
  return btn(action,(glyph?icon(glyph,16):'')+name+'<span class="spacer"></span>'+(active?icon('check',16):''),'menu-item'+(active?' chosen':''),val);
}
function searchMenu(){
  play(true);
  search.setAttribute('aria-expanded','true');
  const query=search.value.trim().toLowerCase();
  const matches=ids.filter(k=>[entities[k].name,entities[k].id,kinds[entities[k].kind].label].some(v=>v.toLowerCase().includes(query)));
  const relations=query?Object.entries(predicates).filter(([k,p])=>[k,p[0],p[1]].some(v=>v.includes(query))):[];
  const options=matches.map(k=>btn('searchResult',tile(k,16)+entities[k].name+`<span class="spacer"></span><small>${entities[k].id}</small>`,'menu-item',k)).join('');
  menu(search, (options?'<div class="cap">Entities</div>'+options:'')+(relations.length?'<div class="cap">Relationships</div>'+relations.map(([k,p])=>choice('searchPred',p[0],k,false,'graph')).join(''):'')+
    (!matches.length&&!relations.length?'<div class="pad muted">No matches. Try a name, ID, or relationship.</div>':''),Math.max(320,$('.search').clientWidth));
  pop.querySelector('.menu-item')?.classList.add('highlight');
  pop.scrollTop=0;
}
search.addEventListener('focus',searchMenu);
search.addEventListener('input',searchMenu);
search.addEventListener('click',()=>{if(pop.hidden)searchMenu();});
search.addEventListener('keydown',e=>{
  const options=$$('#popover .menu-item');
  if(!options.length)return;
  const i=options.findIndex(o=>o.classList.contains('highlight'));
  if(e.key==='Enter'){e.preventDefault();options[Math.max(i,0)].click();search.blur();}
  if(['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault();
    options[i]?.classList.remove('highlight');
    const next=options[(i+(e.key==='ArrowDown'?1:-1)+options.length)%options.length];
    next.classList.add('highlight');next.scrollIntoView({block:'nearest'});
  }
});
function filterMenu(anchor){
  menu(anchor,`<form id="filterForm" class="pad">
    <div class="row"><h3>Entity types</h3><div class="spacer"></div>${btn('clearFilters','Reset','text-btn')}</div>
    ${Object.entries(kinds).map(([k,t])=>`<label class="option"><input name="kind" type="checkbox" value="${k}" ${state.kinds.has(k)?'checked':''}>${dot(k)}${t.label}</label>`).join('')}
    ${field('Relationship',select('predicate','<option value="">All relationships</option>'+predOptions(state.predicate)))}
    <button class="btn primary full" type="submit">Apply filters</button></form>`,266);
  $('#filterForm').onsubmit=e=>{
    e.preventDefault();
    const form=new FormData(e.target);
    resetFilters();state.kinds=new Set(form.getAll('kind'));state.predicate=form.get('predicate');
    closeMenu();renderExplorer();
  };
}
function dateMenu(anchor){
  menu(anchor,`<form id="dateForm" class="pad"><h3>Valid on</h3>
    <p class="muted">When the facts were effective.</p>${dateInput('valid',state.date)}
    <button class="btn primary full">Apply date</button></form>`,260);
  $('#dateForm').onsubmit=e=>{
    e.preventDefault();const date=e.target.elements.valid.value;closeMenu();setDate(date);
  };
}
function revisionMenu(anchor){
  menu(anchor,'<div class="cap">Knowledge revision</div>'+docs.slice().reverse().map(d=>choice('snapshot',`Rev. ${d.rev} <small>${dateText(d.on)}</small>`,d.rev,state.rev===d.rev)).join(''),257);
}
function displayMenu(anchor){
  menu(anchor,`<div class="cap">Graph display</div>${choice('toggle','Entity names','labels',state.labels)}${choice('toggle','Relationship labels','edges',state.edges)}<hr>${choice('fit','Reset layout','',false,'fit')}`);
}
function setExpanded(on){
  document.body.classList.toggle('expanded',on);
  const b=$('#expand');
  b.innerHTML=icon(on?'shrink':'expand');
  b.title=on?'Exit expanded view':'Expand canvas';b.setAttribute('aria-label',b.title);
}
function selectEntity(key){
  if(state.page!=='Explorer'||!slice().keys.includes(key)) resetFilters();
  state.page='Explorer';state.selected=key;state.tab='Overview';
  modal.close();
  if(document.body.classList.contains('expanded'))setExpanded(false);
  render();
}
function gotoPage(value){
  modal.close();play(true);setExpanded(false);
  state.page=value;
  render();$('#page').scrollTop=0;
}
const menus={
  filters:filterMenu,date:dateMenu,revision:revisionMenu,display:displayMenu,
  period:b=>menu(b,'<div class="cap">Timeline scale</div>'+['Year','Quarter','Month'].map(p=>choice('scale',p,p,state.period===p)).join(''),186),
  account:b=>menu(b,`<div class="pad"><h3>Demo workspace</h3><p class="muted">Local sample · Administrator</p></div><hr>${choice('help','Guide and shortcuts','',false,'help')}${choice('home','Reset explorer view','',false,'fit')}`),
  more:b=>menu(b,choice('copy','Copy entity ID','',false,'copy')+choice('path','Find a path from here','',false,'route')+choice('focus','Isolate neighborhood','',false,'target')+choice('tab','See supporting quotes','Evidence',false,'sources'),237),
  mode:b=>menu(b,'<div class="cap">Schema mode</div>'+['Fixed','Seeded','Learned'].map(m=>choice('setMode',m,m,state.mode===m)).join('')+'<hr><div class="pad muted">Fixed quarantines unknown predicates. Seeded and learned keep them for review. Existing records retain their original status.</div>',268)
};
const commands={
  home:()=>{state.period='Year';state.labels=state.edges=true;$('.time').classList.remove('collapsed');openSnapshot(head(),'2026-05-15');},
  nav:gotoPage, help, add:newSource, path:findPathDialog,
  compare:()=>compare(state.page==='Explorer'?state.rev:head()), compareRev:v=>compare(+v),
  example:()=>openSnapshot(originalRevision,'2026-05-15'),
  snapshot:v=>{
    if(state.page!=='Explorer'||modal.open)openSnapshot(+v);
    else{state.rev=+v;renderExplorer();}
  },
  delta:v=>{const [date,rev,key]=v.split('|');openSnapshot(+rev,date,key);},
  select:selectEntity,
  searchResult:v=>{resetFilters();state.pan=[0,0];state.zoom=1;selectEntity(v);},
  searchPred:v=>{resetFilters();state.predicate=v;state.selected=null;state.pan=[0,0];state.zoom=1;renderExplorer();},
  clearFilters:()=>{resetFilters();renderExplorer();},
  kind:v=>{
    state.route=null;state.focus=null;
    if(state.kinds.has(v))state.kinds.delete(v);else state.kinds.add(v);
    renderExplorer();
  },
  focus:()=>{state.route=null;state.focus=state.focus?null:state.selected;fit();renderExplorer();},
  clearRoute:()=>{state.route=null;state.focus=null;fit();renderExplorer();},
  graph:()=>{state.view='graph';renderExplorer();},
  table:()=>{state.view='table';renderExplorer();},
  toggle:v=>{state[v]=!state[v];drawNetwork();},
  expand:()=>setExpanded(!document.body.classList.contains('expanded')),
  plus:()=>zoom(state.zoom+.15),minus:()=>zoom(state.zoom-.15),zoomReset:()=>fit(),fit:()=>fit(true),
  dismiss:()=>{state.selected=null;renderExplorer();},
  close:()=>modal.close(),
  tab:v=>{state.tab=v;renderInspector(slice().links);},
  copy:async()=>{
    const id=entities[state.selected].id;
    try{await navigator.clipboard.writeText(id);notify('Copied '+id);}
    catch{dialog('Entity ID',`<input class="input" id="entityID" readonly value="${id}">`);$('#entityID').select();}
  },
  doc:v=>inspectDoc(+v),fact:v=>inspectFact(facts[+v]),
  atFact:v=>{
    const f=facts[+v],date=state.date>=f.from&&state.date<f.to?state.date:f.from;
    const rev=snapshot(date,state.rev).includes(f)?state.rev:f.rev;
    openSnapshot(rev,date,f.a);
  },
  scale:v=>{state.period=v;$('.time').classList.remove('collapsed');timeline();},
  prev:()=>stepMonth(-1),next:()=>stepMonth(1),play:()=>play(),
  collapse:()=>{
    const hidden=$('.time').classList.toggle('collapsed');
    $('#collapse').title=hidden?'Expand timeline':'Collapse timeline';
    $('#collapse').setAttribute('aria-label',$('#collapse').title);
  },
  approve:v=>review(+v,true),hold:v=>review(+v,false),
  setMode:v=>{state.mode=v;renderPage();notify(v+' mode selected for this demo.');}
};
document.addEventListener('click',e=>{
  if(suppressClick)return;
  const b=e.target.closest('[data-action]');
  if(!b){
    if(!pop.contains(e.target)&&!e.target.closest('.search'))closeMenu();
    return;
  }
  const {action,value}=b.dataset;
  const wasOpen=popAnchor===b;
  closeMenu();
  if(action!=='play')play(true);
  if(menus[action]){if(!wasOpen)menus[action](b);return;}
  commands[action]?.(value);
});
document.addEventListener('keydown',e=>{
  if(modal.open)return;
  if(e.target.matches('.edge')&&['Enter',' '].includes(e.key)){
    e.preventDefault();commands.fact(e.target.dataset.value);return;
  }
  if(e.key==='Escape'){
    if(!pop.hidden){closeMenu();search.blur();}
    else if(document.body.classList.contains('expanded'))setExpanded(false);
    else if(state.page==='Explorer'&&state.selected)commands.dismiss();
    return;
  }
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
    e.preventDefault();gotoPage('Explorer');search.focus();search.select();
  }
});
window.addEventListener('resize',closeMenu);
$$('i[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));
if(matchMedia('(max-width: 900px)').matches)state.selected=null;
if(matchMedia('(max-height: 620px), (max-width: 730px) and (max-height: 710px)').matches)commands.collapse();
render();
