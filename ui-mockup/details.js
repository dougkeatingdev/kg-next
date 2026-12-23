function citation(f,withFact=false){
  const doc=source(f.rev);
  return btn('fact',`<span class="row">${icon('sources',16)}${esc(doc.title)}<span class="spacer"></span>${icon('right',14)}</span>
    <p>${withFact?recordName(f):'“'+esc(f.quote)+'”'}</p><small>Rev. ${doc.rev} · ${dateText(doc.on)}</small>`,'card-link',f.id);
}
function renderInspector(links){
  const key=state.selected, el=$('#inspector');
  el.hidden=!key;
  if(!key){ el.innerHTML=''; return;}
  const e=entities[key], connectedFacts=links.filter(f=>connected(key,f));
  const tabs=['Overview','Evidence','History'];
  const info = Object.entries(e.props).map(([name,v])=>{
    const value=name==='Status'?`<span class="status"><span class="dot"></span>${v}</span>`:
      name==='Serial number'?`<span class="mono">${v}</span>`:v;
    return `<dt>${name}</dt><dd>${value}</dd>`;
  }).join('');
  const rows=connectedFacts.map(f=>{
    const k=opposite(key,f);
    return btn('select',tile(k)+`<span class="name">${entities[k].name}</span><span class="predicate">${rel(key,f)}</span>`+icon('right',15),'conn',k);
  }).join('');
  const evidence=[...connectedFacts].sort((a,b)=>b.rev-a.rev);
  const zero='<p class="muted small">No relationships in this view.</p>';
  let body;
  if(state.tab==='Overview'){
    body=`<section class="block"><div class="section-heading"><h3>Properties</h3></div><dl>${info}</dl></section>
      <section class="block conn-list"><div class="section-heading"><h3>Relationships</h3><span class="badge">${connectedFacts.length}</span><div class="spacer"></div>${ib('focus','target','Show only this neighborhood')}</div>${rows||zero}</section>
      ${evidence.length?`<section class="block"><div class="section-heading"><h3>Latest evidence</h3><span class="spacer"></span>${btn('tab','View all','text-btn','Evidence')}</div>${citation(evidence[0])}</section>`:''}`;
  }else if(state.tab==='Evidence'){
    body=`<section class="block"><div class="section-heading"><h3>Supporting quotes</h3><span class="badge">${evidence.length}</span></div>${evidence.map(f=>citation(f)).join('')||zero}</section>`;
  }else{
    body=`<section class="block"><div class="section-heading"><h3>Recorded through rev. ${state.rev}</h3></div>${facts.filter(f=>connected(key,f)&&f.rev<=state.rev).sort((a,b)=>b.rev-a.rev).map(f=>
      `<div class="history-item"><strong>Rev. ${f.rev}</strong> <small>· ${dateText(source(f.rev).on)}</small><p>${recordName(f)}</p><small>${spanText(f.from,f.to)}</small><br>${btn('fact','Inspect evidence','text-btn',f.id)}</div>`).join('')||zero}</section>`;
  }
  el.innerHTML=`<div class="row ins-title"><h3>Entity details</h3><div class="spacer"></div>${ib('more','more','Entity actions')}${ib('dismiss','close','Close details')}</div>
    <div class="identity">${tile(key,28)}<div><h2>${e.name}</h2><div class="row">${pill(e.kind)} <span class="mono">${e.id}</span>${ib('copy','copy','Copy entity ID')}</div></div></div>
    <div class="tabs">${tabs.map(t=>btn('tab',t,t===state.tab?'active':'',t)).join('')}</div>
    <div class="ins-body">${body}</div>`;
}
let timer=null, rangeStart=startYear,rangeEnd=endYear;
const monthDate = (m,d=1) => iso(Date.UTC(2026,m,d));
function timeline(){
  const d=new Date(state.date), month=d.getUTCMonth();
  const months={Year:12,Quarter:3,Month:1}[state.period], start=Math.floor(month/months)*months;
  rangeStart=monthDate(start);rangeEnd=monthDate(start+months);
  const count=(Date.parse(rangeEnd)-Date.parse(rangeStart))/day;
  const value=(Date.parse(state.date)-Date.parse(rangeStart))/day;
  const scrub=$('#scrub');
  scrub.max=count-1; scrub.value=value; scrub.setAttribute('aria-valuetext',dateText(state.date));
  const percentage=value/(count-1);
  $('.track').style.setProperty('--position',percentage*100+'%');
  const flag=$('#dateFlag');
  flag.textContent=dateText(state.date);
  positionFlag();
  const ticks=[];
  for(let i=0;i<count;i++){
    const date=offset(rangeStart,i);
    const n=Number(date.slice(-2)), m=Number(date.slice(5,7))-1;
    const major=months===1?(n-1)%5===0 && n<30:n===1;
    if(!major && (months===12?(n-1)%5 || n>26:months===3?(n-1)%2:0))continue;
    const label=months===1?String(n):new Date(date).toLocaleString('en-US',{month:months===12?'short':'long',timeZone:'UTC'});
    ticks.push(`<div class="tick ${major?'major':''} ${i<=value?'past':''} ${months===1?n===d.getUTCDate()?'current':'':month===m?'current':''}" style="left:${100*i/(count-1)}%">${major?`<span>${label}</span>`:''}</div>`);
  }
  $('#ruler').innerHTML=ticks.join('');
  $('#period').innerHTML=({Year:'2026',Quarter:'Q'+(start/3+1)+' · 2026',Month:d.toLocaleString('en-US',{month:'long',timeZone:'UTC'})+' 2026'})[state.period]+icon('down',14);
  $('[data-action=prev]').disabled=month===0;
  $('[data-action=next]').disabled=month===11;
}
function positionFlag(){
  const width=$('.track').clientWidth, left=width*$('#scrub').value/$('#scrub').max;
  $('#dateFlag').classList.toggle('near-control',left<260||width-left<210);
}
new ResizeObserver(positionFlag).observe($('.track'));
function setDate(d){
  if(d<startYear||d>=endYear||!Number.isFinite(Date.parse(d))) return;
  state.date=d;
  renderExplorer();
}
function stepMonth(step){
  const date=new Date(state.date), m=date.getUTCMonth()+step;
  const last=new Date(monthDate(m+1,0)).getUTCDate();
  setDate(monthDate(m,Math.min(last,date.getUTCDate())));
}
function play(stop=false){
  if(timer){clearInterval(timer);timer=null;}
  else if(!stop){
    if(state.date==='2026-12-31')setDate(startYear);
    timer=setInterval(()=>{
      const next=offset(state.date,state.period==='Month'?1:7);
      if(next>='2026-12-31'){setDate('2026-12-31');play(true);}
      else setDate(next);
    },550);
  }
  const button=$('#play');
  button.innerHTML=icon(timer?'pause':'play',14);
  button.title=timer?'Pause timeline':'Play timeline';
  button.setAttribute('aria-label',button.title);
}
$('#scrub').addEventListener('input',e=>{play(true); setDate(offset(rangeStart,+e.target.value));});
