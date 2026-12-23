// A self-contained 2026 asset register. Coordinates are relative to the layout's usable area.
const kinds = {
  equipment:    {label: 'Equipment',    color: '#7955ed', ink: '#7043dc', bg: '#f0ebff'},
  organization: {label: 'Organization', color: '#4285ee', ink: '#266bd8', bg: '#eaf2ff'},
  site:         {label: 'Site',         color: '#16b297', ink: '#078b77', bg: '#def8f1'},
  person:       {label: 'Person',       color: '#ed7393', ink: '#cc486e', bg: '#ffedf2'},
  component:    {label: 'Component',    color: '#f4a139', ink: '#cc7713', bg: '#fff1dc'}
};
const entities = {
  machine: {name:'Machine M-104', id:'EQ-104', kind:'equipment', x:.485, y:.48,
    props:{Status:'Active', Model:'CNC-5000', 'Serial number':'SN-88420-A', Commissioned:'Jan 1, 2026'}},
  atlas: {name:'Atlas Corp', id:'ORG-012', kind:'organization', x:.267, y:.104,
    props:{Status:'Active', Industry:'Manufacturing', Headquarters:'Detroit, MI'}},
  north: {name:'North Plant', id:'SITE-007', kind:'site', x:.55, y:.044,
    props:{Status:'Active', Type:'Assembly plant', Location:'Chicago, IL'}},
  nova: {name:'Nova Systems', id:'ORG-021', kind:'organization', x:.855, y:.126,
    props:{Status:'Active', Industry:'Automation', Headquarters:'Madison, WI'}},
  liam: {name:'Liam Carter', id:'P-041', kind:'person', x:.052, y:.345,
    props:{Role:'Plant manager', Department:'Operations', Region:'Midwest'}},
  birch: {name:'Birch Industries', id:'ORG-018', kind:'organization', x:.212, y:.532,
    props:{Status:'Active', Industry:'Industrial equipment', Headquarters:'Cleveland, OH'}},
  maya: {name:'Maya Chen', id:'P-038', kind:'person', x:.761, y:.457,
    props:{Role:'Field engineer', Department:'Maintenance', Region:'Midwest'}},
  south: {name:'South Plant', id:'SITE-011', kind:'site', x:.071, y:.871,
    props:{Status:'Active', Type:'Parts plant', Location:'Indianapolis, IN'}},
  motor: {name:'Motor MX-2', id:'CMP-082', kind:'component', x:.343, y:.934,
    props:{Status:'Active', Type:'Servo motor', 'Rated power':'7.5 kW'}},
  sensor: {name:'Sensor S-12', id:'CMP-093', kind:'component', x:.624, y:.89,
    props:{Status:'Active', Type:'Temperature probe', Accuracy:'±0.2 °C'}},
  control: {name:'Controller C-8', id:'EQ-208', kind:'equipment', x:.932, y:.793,
    props:{Status:'Active', Model:'NX-800', 'Serial number':'SN-16782-C'}}
};
const docs = [
  {rev:66, title:'Facility directory', family:'Site registry', ref:'FD-26', on:'2026-01-03'},
  {rev:67, title:'Operations roster', family:'Personnel', ref:'OR-26', on:'2026-01-06'},
  {rev:68, title:'Machine specifications', family:'Engineering', ref:'MS-104', on:'2026-01-09'},
  {rev:69, title:'Maintenance agreement', family:'Contracts', ref:'MA-88', on:'2026-02-11'},
  {rev:70, title:'Plant equipment inventory', family:'Operations', ref:'PE-07', on:'2026-03-02'},
  {rev:71, title:'Asset ownership register', family:'Asset register', ref:'AR-01', on:'2026-03-25'},
  {rev:72, title:'Q2 ownership amendment', family:'Asset register', ref:'AR-02', on:'2026-06-18'}
];
const predicates = {
  owner: ['owned by','owns','one'],
  location: ['located at','houses','one'],
  maintainer: ['maintained by','maintains','set'],
  component: ['contains','part of','set'],
  operator: ['operates','operated by','set'],
  employer: ['works for','employs','one'],
  manager: ['manages','managed by','set'],
  supplier: ['supplies','supplied by','set'],
  origin: ['made at','produces','one'],
  signal: ['feeds','receives from','set']
};
// Dates are ISO calendar days. Every end boundary is exclusive, including the end of a correction.
const startYear = '2026-01-01', endYear = '2027-01-01';
const facts = [];
function record(a, predicate, b, rev, quote, curve=0, from=startYear, to=endYear) {
  facts.push({id:facts.length, a, predicate, b, rev, quote, curve, from, to});
}
record('machine','owner','atlas',71,'Atlas Corp holds title to Machine M-104 for the 2026 calendar year.',9);
record('machine','owner','birch',72,'From April 1 through June 30, 2026, ownership of Machine M-104 transfers to Birch Industries.',-6,'2026-04-01','2026-07-01');
record('machine','location','north',70,'Machine M-104 is installed at North Plant on assembly line 4.',-10);
record('machine','maintainer','maya',69,'Maya Chen is the assigned maintenance engineer for Machine M-104.',7);
record('machine','component','motor',68,'The drive assembly of Machine M-104 contains Motor MX-2.',10);
record('machine','component','sensor',68,'Sensor S-12 is mounted inside the enclosure of Machine M-104.',-8);
record('atlas','operator','north',66,'Atlas Corp operates North Plant in Chicago, Illinois.',-13);
record('birch','operator','south',66,'South Plant is operated by Birch Industries.',9);
record('liam','employer','atlas',67,'Liam Carter is an employee of Atlas Corp.',-8);
record('liam','manager','south',67,'Liam Carter oversees operations at South Plant.',24);
record('motor','origin','south',68,'Motor MX-2 was manufactured at South Plant.',-8);
record('maya','employer','nova',67,'Maya Chen is a field engineer with Nova Systems.',-8);
record('nova','supplier','north',69,'Nova Systems supplies automation hardware to North Plant.',12);
record('sensor','signal','control',70,'Sensor S-12 feeds temperature readings to Controller C-8.',12);
record('control','maintainer','maya',69,'Maya Chen is responsible for servicing Controller C-8.',12);
const proposals = [
  {a:'control', b:'north', predicate:'tested_at', label:'tested at', inverse:'test site for', reason:'Unknown predicate', quote:'Controller C-8 was tested at North Plant.', rev:70},
  {a:'motor', b:'nova', predicate:'certifier', label:'certified by', inverse:'certifies', reason:'Unknown predicate', quote:'Nova Systems certified Motor MX-2 for continuous operation.', rev:68},
  {a:'machine', predicate:'owner', value:'Atlas', reason:'Expected an entity reference', quote:'The owner code for Machine M-104 is “Atlas”.', rev:71}
];
const originalRevision = docs.at(-1).rev;
function source(rev){ return docs.find(d => d.rev === rev); }
function head(){ return docs.at(-1).rev; }
function slot(f){
  const single = predicates[f.predicate][2] === 'one';
  return [f.a,f.predicate,single ? '' : f.b].join('/');
}
// Demo publications are replacements within a single scope and authority level.
// A later revision replaces only the overlap, leaving both original fragments visible.
function snapshot(date, revision) {
  const current = new Map();
  for(const f of facts) {
    if(f.rev > revision || date < f.from || date >= f.to) continue;
    if(!current.has(slot(f)) || current.get(slot(f)).rev < f.rev) current.set(slot(f), f);
  }
  return [...current.values()];
}
function boundaries() {
  return [...new Set(facts.flatMap(f => [f.from, f.to]))].sort();
}
function differences(before, after) {
  const points = boundaries(), changes = [];
  for(let i=0; i<points.length-1; i++) {
    const from=points[i], to=points[i+1];
    const a = new Map(snapshot(from,before).map(f=>[slot(f),f]));
    const b = new Map(snapshot(from,after).map(f=>[slot(f),f]));
    for(const key of new Set([...a.keys(), ...b.keys()])) {
      const old=a.get(key), next=b.get(key);
      if(old === next) continue;
      const last=changes.find(c=>c.old===old && c.next===next && c.to===from);
      if(last) last.to=to;
      else changes.push({from,to,old,next});
    }
  }
  return changes;
}
