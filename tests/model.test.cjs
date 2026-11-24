const assert=require('node:assert/strict');
const test=require('node:test');
const M=require('../site/model.js');

const base=()=>({version:1,kind:'source',title:'Local clip',discipline:'DH',width:477,height:268,
  frames:[0,41_667,83_333,147_000,441_000].map((tUs,i)=>({tUs,file:`frames/${String(i).padStart(6,'0')}.webp`}))});
const point=(frame,x,shot='a')=>({frame,x,y:.4,shot,origin:'manual',visible:true});

test('a 240-grid tick chooses the same timestamp as its coincident 60-grid source tick',()=>{
  const r=M.fixture('DH');
  assert.equal(M.select(r,'expanded',4).tUs,M.select(r,'original',1).tUs);
  assert.equal(M.atTime(r,'expanded',16_667).index,4);
  assert.equal(M.select(r,'expanded',3).between,true);
  assert.equal(M.select(r,'expanded',Infinity).tUs,15_000_000);
});

test('irregular originals stay on their own timestamps; expanded images never replace a coincident original',()=>{
  const r=M.validate({...base(),expanded:{method:'Test variant',frames:[{tUs:0},{tUs:4167,file:'expanded/000001.webp'},{tUs:41667},{tUs:441000}]}});
  assert.equal(M.atTime(r,'original',146999).index,2);
  assert.equal(M.frameFile(r,M.select(r,'expanded',1)),'expanded/000001.webp');
  assert.equal(M.frameFile(r,M.select(r,'expanded',2)),'frames/000001.webp');
  assert.equal(M.select(r,'expanded',Infinity).tUs,441000);
});

test('rejects timestamps out of order, unbound synthetic files, and non-evidence speed values',()=>{
  const b=base();b.frames[2].tUs=b.frames[1].tUs;
  assert.throws(()=>M.validate(b),/timestamp/);
  assert.throws(()=>M.validate({...base(),expanded:{method:'X',frames:[{tUs:0},{tUs:4000,file:'https://example.com/frame.webp'},{tUs:441000}]}}),/in-between/);
  assert.throws(()=>M.validate({...base(),observations:[{...point(0,.2),speed:{kmh:100,origin:'calibrated'}}]}),/evidence/);
});

test('an in-between point requires a bracket, the same shot, and no gap or long occlusion',()=>{
  const r=M.validate({...base(),observations:[point(0,.1),point(1,.3),{...point(2,.4),visible:false},point(3,.5,'b'),point(4,.8,'b')]});
  assert.ok(Math.abs(M.trackAt(r,20833).x-.2)<.00001);
  assert.equal(M.trackAt(r,20833).origin,'interpolated');
  assert.equal(M.trackAt(r,60000),null);
  assert.equal(M.trackAt(r,125000),null);
  assert.equal(M.trackAt(r,300000),null);
  assert.equal(M.speedAt(r,0),null);
});

test('match deltas compare elapsed time from common landmarks and never extrapolate',()=>{
  const r=M.validate({...base(),matches:[{frame:1,refUs:400_000,label:'Gate A',evidence:'Visible crossing'},{frame:3,refUs:520_000,label:'Gate B',evidence:'Visible crossing'}]});
  assert.equal(M.deltaAt(r,0),null);
  assert.equal(M.deltaAt(r,41_667).us,0);
  assert.equal(M.deltaAt(r,147_000).us,-14_667);
  assert.equal(M.deltaAt(r,441_000),null);
  assert.deepEqual(M.sections(r),[{label:'Gate A to Gate B',frame:3,changeUs:-14_667}]);
});
