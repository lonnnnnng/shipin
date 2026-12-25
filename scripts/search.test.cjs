// node --test scripts/search.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

class Element {
 constructor(){this.dataset={};this.children=[];this.classList={toggle(){}};}
 append(...items){for(const item of items){item.parent=this;this.children.push(item);}}
 replaceChildren(...items){this.children=[];this.append(...items);}
 replaceWith(item){this.parent.children[this.parent.children.indexOf(this)]=item;item.parent=this.parent;}
 get firstElementChild(){return this.children[0];}
 addEventListener(event,fn){this[event]=fn;}
 setAttribute(){} removeAttribute(){} pause(){} load(){}
 showModal(){this.open=true;}
 querySelectorAll(selector){return this.children.flatMap(child=>[
  ...(selector==='.'+child.className?[child]:[]),...child.querySelectorAll(selector)
 ]);}
}
function ui(fetch){
 const controls={},storage={};
 const $=id=>['settingsForm','refreshSources','checkSources','detailMediaType','detailMediaTypeHint'].includes(id)?null:controls[id]??=new Element();
 const document=Object.assign(new Element(),{body:new Element(),createElement:()=>new Element(),getElementById:$});
 const sessionStorage={getItem:k=>storage[k],setItem:(k,v)=>storage[k]=v};
 const context=vm.createContext({fetch,TextDecoder,URLSearchParams,sessionStorage,document,window:new Element()});
 const run=code=>vm.runInContext(code,context);
 for(const name of ['app.js','detail.js'])run(readFileSync(path.join(__dirname,'../internal/hub/web',name),'utf8'));
 return {$,storage,run,context};
}
const video=(id,sourceId='a')=>({id:String(id),sourceId,sourceName:sourceId,title:'剧 '+id,lines:[{url:'not-cached'}]});
test('流式同名聚合、选源、分页缓存及会话投影',async()=>{
 const calls=[];
 const {$,run,storage}=ui(url=>{
  const page=Number(new URL(url,'http://localhost').searchParams.get('page'));calls.push(page);
  const events=[
   {sourceId:'a',sourceName:'a',pageCount:2,videos:Array.from({length:25},(_,i)=>video(i+25*(page-1)))},
   {sourceId:'b',sourceName:'b',pageCount:2,videos:[{...video(0,'b'),title:'剧０'},video(0,'b')]},
   {sourceId:'c',sourceName:'c',error:'超时'},
   {done:true,total:3,pages:{a:2,b:2}}
  ];
  return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''));
 });
 await run("lastSearch={q:'剧',sourceId:''}; search()");
 assert.equal($('results').children.length,20);assert.match($('searchErrors').textContent,/c/);
 const card=$('results').firstElementChild,picker=card.children[2];
 assert.equal(picker.children.length,2);picker.value='1';picker.onchange();
 run('openDetail=v=>globalThis.choice=v.sourceId');await card.firstElementChild.click();assert.equal(run('choice'),'b');
 await run('page=2;search()');assert.equal($('results').firstElementChild.children[1].textContent,'剧 20');
 await run('page=3;search()');assert.equal($('results').children.length,10);assert.equal($('nextPage').disabled,true);
 await run('page=1;search()');assert.deepEqual(calls,[1,2]);assert.equal($('results').firstElementChild.children[2].value,'1');
 run('saveViewState()');assert.doesNotMatch(storage['shipin:view2:search'],/not-cached/);
 run("searchCache=JSON.parse(sessionStorage.getItem('shipin:view2:search')).searchCache;restoreSearchView()");
 assert.equal($('results').firstElementChild.children[2].value,'1');
});
test('详情读取独立状态，只匹配同源、影片、季、集名身份；切季不重建分集',async()=>{
 const calls=[],job={sourceId:'a',videoId:'5',season:1,episode:{key:'one'},status:'failed'};
 const jobs=[job,{...job,season:2,status:'queued'},{...job,sourceId:'b',status:'completed'},{...job,videoId:'6',status:'completed'}];
 const {$,context}=ui(url=>{
  calls.push(url);
  return Response.json(url==='/api/state'?{state:{jobs}}:{...video(5),lines:[{id:'l',episodes:[{key:'one',name:'第1集'}]}]});
 });
 await context.openDetail(video(5));assert.deepEqual(calls,['/api/detail?sourceId=a&id=5','/api/state']);
 const badge=$('episodes').querySelectorAll('.episode-state')[0];assert.equal(badge.textContent,'下载失败');
 $('detailSeason').value='2';$('detailSeason').oninput();assert.equal(badge.textContent,'等待下载');
 $('detailSeason').value='3';$('detailSeason').oninput();assert.equal(badge.textContent,'');
 assert.equal(context.selection().mediaType,'auto');
});
