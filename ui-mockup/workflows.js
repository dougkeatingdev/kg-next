const modal=$('#modal');
function dialog(title,body,wide=false){
  play(true);
  closeMenu();
  modal.classList.toggle('wide',wide);
  modal.innerHTML=`<div class="dialog-head row"><h2 id="dialogTitle">${title}</h2><span class="spacer"></span>${ib('close','close','Close dialog')}</div>
    <div class="dialog-content">${body}</div>`;
  if(!modal.open)modal.showModal();
  modal.scrollTop=0;
}
modal.addEventListener('click',e=>{
  if(e.target!==modal)return;
  const b=modal.getBoundingClientRect();
  if(e.clientX<b.left || e.clientY<b.top || e.clientX>b.right || e.clientY>b.bottom)modal.close();
});
const actions = content => `<div class="actions">${content}</div>`;
const submit = text=>actions(btn('close','Cancel')+`<button class="btn primary" type="submit">${text}</button>`);
const field = (label,html) => `<label class="field"><span>${label}</span>${html}</label>`;
const select = (name,opts) => `<select class="input" name="${name}">${opts}</select>`;
const dateInput = (name,value) => `<input class="input" type="date" name="${name}" value="${value}" min="2026-01-01" max="2026-12-31" required>`;
const pair = (a,b) => `<div class="pair">${a}${b}</div>`;
const factLabel = f => `<div class="fact-label">${nodeLink(f.a)}<span>${predicates[f.predicate][0]} ${icon('arrow',15)}</span>${nodeLink(f.b)}</div>`;
function inspectFact(f){
  const d=source(f.rev);
  const parts=boundaries().slice(0,-1).map((start,i)=>[start,boundaries()[i+1]]).filter(([start])=>snapshot(start,state.rev).includes(f));
  const periods=[];
  for(const [start,end] of parts){
    if(periods.at(-1)?.[1]===start)periods.at(-1)[1]=end;
    else periods.push([start,end]);
  }
  dialog('Relationship evidence',`${factLabel(f)}
    <dl><dt>Recorded</dt><dd>Rev. ${d.rev} · ${dateText(d.on)}</dd>
    <dt>Source period</dt><dd>${spanText(f.from,f.to)}</dd>
    <dt>Effective at rev. ${state.rev}</dt><dd>${periods.map(p=>spanText(...p)).join('<br>')||'Not in this revision'}</dd></dl>
    <div class="note"><div class="row">${icon('sources',16)}<strong>${esc(d.title)}</strong></div><blockquote>“${esc(f.quote)}”</blockquote>
    <small>${esc(d.family)} · ${esc(d.ref)}</small></div>
    ${actions(btn('doc','Open source','btn',d.rev)+btn('atFact','Show in graph','btn primary',f.id))}`,true);
}
function inspectDoc(rev){
  const d=source(rev);
  const list=facts.filter(f=>f.rev===rev);
  dialog(esc(d.title),`<div class="muted">${esc(d.ref)} · ${esc(d.family)} · Rev. ${d.rev} · ${dateText(d.on)}</div>
    <h3 class="subhead">Cited passages</h3>${list.map(f=>btn('fact',`<span class="row">${recordName(f)}<span class="spacer"></span>${icon('right',15)}</span><p>“${esc(f.quote)}”</p><small>${spanText(f.from,f.to)}</small>`,'card-link',f.id)).join('')}
    ${proposals.filter(p=>p.rev===rev).map(p=>`<div class="note"><small>${p.resolved||'Pending review'}</small><p>“${p.quote}”</p></div>`).join('')}
    ${actions(btn('nav','All sources','btn','Sources')+btn('snapshot','Explore revision','btn primary',rev))}`,true);
}
function compare(after=state.rev){
  if(after===docs[0].rev)after++;
  const before=after-1;
  dialog('Compare revisions',`<p class="muted">See which facts changed for each effective period in 2026.</p>
    ${pair(field('Before',select('before',revOptions(before))),field('After',select('after',revOptions(after))))}
    <div id="changes"></div>`,true);
  $$('#modal select').forEach(el=>el.addEventListener('change',renderDiff));
  renderDiff();
}
function renderDiff(){
  const a=+$('#modal [name=before]').value, b=+$('#modal [name=after]').value;
  const changes=differences(a,b);
  $('#changes').innerHTML=`<h3 class="subhead">${changes.length} changed period${changes.length===1?'':'s'}</h3>`+changes.map(c=>{
    const f=c.next||c.old;
    const version = fact=>fact?`<strong>${entities[fact.b].name}</strong><p>“${esc(fact.quote)}”</p>${btn('doc',esc(source(fact.rev).title),'text-btn',fact.rev)}`:'<span class="muted">No recorded value</span>';
    return `<section class="change"><div class="row"><h3>${entities[f.a].name} · ${predicates[f.predicate][0]}</h3><span class="spacer"></span><small>${spanText(c.from,c.to)}</small></div>
      ${pair(`<div><small>REV. ${a}</small>${version(c.old)}</div>`,`<div><small>REV. ${b}</small>${version(c.next)}</div>`)}
      ${btn('delta','Explore this period '+icon('arrow',15),'text-btn',[c.from,b,f.a].join('|'))}</section>`;
  }).join('');
}
function findPathDialog(){
  const start=state.selected||'machine';
  dialog('Find a path',`<form id="pathForm">
    <p class="muted">Trace the shortest connection in either direction on ${dateText(state.date)}, using revision ${state.rev} and the current filters.</p>
    ${pair(field('From',select('a',entityOptions(start))),field('To',select('b',entityOptions(start==='north'?'machine':'north'))))}
    <div id="pathPreview"></div>${submit('Show path')}</form>`);
  const form=$('#pathForm');
  if(start==='machine')form.elements.b.value='atlas';
  function preview(){
    const a=form.elements.a.value,b=form.elements.b.value;
    const {keys,links}=filtered();
    const path=keys.includes(a)&&a!==b&&findRoute(links,a,b);
    form.querySelector('button[type=submit]').disabled=!path;
    $('#pathPreview').innerHTML=path?
      `<div class="note"><strong>${path.links.length} step${path.links.length!==1?'s':''}</strong>
      ${path.links.map((f,i)=>`<p>${entities[path.keys[i]].name} <span class="muted">${rel(path.keys[i],f)}</span> ${entities[path.keys[i+1]].name}</p>`).join('')}</div>`:
      `<div class="note">${a===b?'Choose two different entities.':'No connection in this snapshot. Try clearing filters or switching revisions.'}</div>`;
  }
  form.onchange=preview;preview();
  form.onsubmit=e=>{
    e.preventDefault();
    state.route=[form.elements.a.value,form.elements.b.value];state.focus=null;
    state.selected=null;state.view='graph';modal.close();fit(true);renderExplorer();
  };
}
function newSource(){
  const start=state.selected||'machine';
  dialog('Add source',`<form id="newSource">
    <p class="muted">Link one passage to a relationship in this browser session. The later record takes precedence during the selected period.</p>
    ${field('Source title','<input class="input" name="title" required maxlength="80" placeholder="e.g. Equipment transfer record">')}
    ${field('Source passage','<textarea class="input" name="passage" required maxlength="1000" placeholder="Paste the exact supporting text here."></textarea>')}
    <div class="triple">${field('Subject',select('a',entityOptions(start)))}${field('Relationship',select('pred',predOptions('owner')))}${field('Object',select('b',entityOptions(start==='atlas'?'birch':'atlas')))}</div>
    ${pair(field('Valid from',dateInput('start',state.date)),field('Through',dateInput('end','2026-12-31')))}
    <div id="formError" role="alert"></div>${submit('Publish to demo')}</form>`,true);
  $('#newSource').onsubmit=e=>{
    e.preventDefault();
    const data=Object.fromEntries(new FormData(e.target)),fail=msg=>$('#formError').textContent=msg;
    if(!data.title.trim()||!data.passage.trim())return fail('Enter a title and a passage with visible text.');
    if(data.a===data.b)return fail('Choose two different entities.');
    if(data.end<data.start)return fail('The end date must be on or after the start date.');
    const rev=head()+1;
    docs.push({rev,title:data.title.trim(),family:'Manual entry',ref:'DEMO-'+rev,on:'2026-12-23'});
    record(data.a,data.pred,data.b,rev,data.passage.trim(),15,data.start,offset(data.end,1));
    openSnapshot(rev,data.start,data.a);
    notify('Source published at revision '+rev+' in this session.');
  };
}
function openSnapshot(rev,date=state.date,key='machine'){
  resetFilters();state.rev=rev;state.date=date;state.page='Explorer';state.view='graph';
  state.selected=key;state.tab='Overview';state.positions={};state.pan=[0,0];state.zoom=1;
  modal.close();render();
}
function renderPage(){
  const title=state.page;
  const subtitles={
    Sources:'Inspect the passages behind each recorded relationship.',
    Schema:'Manage the vocabulary used to interpret incoming claims.',
    Review:'Inspect proposed relationships and incompatible values before publication.',
    History:'Explore each recorded snapshot or compare it with the prior revision.'
  };
  let content='', action='';
  if(title==='Sources'||title==='History'){
    const history=title==='History';
    if(history)action=btn('compare',icon('compare')+'Compare revisions','btn');
    content=`<div class="paper"><table><thead><tr><th>${history?'Revision':'Source'}</th><th>${history?'Publication':'Family'}</th><th>Recorded</th><th>${history?'Changes':'Revision'}</th><th></th></tr></thead><tbody>${docs.slice().reverse().map(d=>{
      const link=btn('doc',icon('sources',17)+esc(d.title),'doc-link',d.rev);
      const num=btn('snapshot','Rev. '+d.rev,'text-btn',d.rev);
      return `<tr><td>${history?num:link}</td><td>${history?link:esc(d.family)}</td><td>${dateText(d.on)}</td><td>${history?facts.filter(f=>f.rev===d.rev).length+' records':num}</td>
        <td>${history&&d.rev>docs[0].rev?btn('compareRev','Compare','text-btn',d.rev):btn('doc','Inspect '+icon('right',15),'text-btn',d.rev)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
  }else if(title==='Schema'){
    action=btn('mode','Mode · '+state.mode+icon('down',15),'btn');
    content=`<div class="paper"><table><thead><tr><th>Predicate</th><th>Relationship</th><th>Inverse label</th><th>Type</th><th>Cardinality</th></tr></thead><tbody>
      ${Object.entries(predicates).map(([key,p])=>`<tr><td><code>${key}</code></td><td>${p[0]}</td><td>${p[1]}</td><td>Entity</td><td>${p[2]==='one'?'One':'Set'}</td></tr>`).join('')}</tbody></table></div>`;
  }else{
    content=proposals.map((p,i)=>`<section class="paper review-card">
      <div class="row"><span class="badge ${p.resolved?'':'lavender'}">${p.resolved||(p.b?'Provisional':'Quarantined')}</span><small>Rev. ${p.rev}</small><div class="spacer"></div>${btn('doc',esc(source(p.rev).title),'text-btn',p.rev)}</div>
      <h2>${entities[p.a].name} <code>${p.predicate}</code> ${p.b?entities[p.b].name:p.value}</h2>
      <blockquote>“${p.quote}”</blockquote>
      <div class="row"><span class="muted">${p.reason}</span><span class="spacer"></span>
      ${p.resolved?'':btn('hold',p.b?'Keep on hold':'Acknowledge','btn',i)+(p.b?btn('approve','Approve and replay','btn primary',i):'')}</div></section>`).join('');
  }
  $('#page').innerHTML=`<div class="content"><div class="page-heading row"><div><h1>${title}</h1><p class="muted">${subtitles[title]}</p></div><div class="spacer"></div>${action}</div>${content}</div>`;
}
function review(i,approve){
  const p=proposals[i];
  if(p.resolved)return;
  if(approve){
    const rev=head()+1;
    predicates[p.predicate]=[p.label,p.inverse,'set'];
    docs.push({rev,title:'Review of '+source(p.rev).ref,family:'Replay',ref:'REV-'+rev,on:'2026-12-23'});
    record(p.a,p.predicate,p.b,rev,p.quote,20);
    p.resolved='Replayed at rev. '+rev;state.rev=rev;
    notify('Predicate added and observation replayed at revision '+rev+'.');
  }else{
    p.resolved=p.b?'On hold':'Acknowledged';
    notify('Observation retained in the review history.');
  }
  render();
}
function help(){
  dialog('Explore the asset graph',`<div class="help">
    <p>These sample records stay in this tab. Reload to reset changes.</p>
    <h3>Follow a correction</h3>
    <p>Set <strong>Valid on</strong> to May 15. Switch <strong>Known at</strong> between revisions 71 and 72. The amendment transfers the machine to Birch only for April through June. Compare revisions to see both source passages.</p>
    <h3>Inspect the graph</h3>
    <p>Select a node for its properties. Select an arrow for evidence. Drag to move nodes or pan, and scroll to zoom. The legend toggles entity types. Use Fit to restore the layout.</p>
    <div class="row"><kbd>Ctrl K</kbd> Search <kbd>Esc</kbd> Close panel or exit expanded view</div>
    ${actions(btn('close','Close')+btn('example','Open the example','btn primary'))}</div>`);
}
