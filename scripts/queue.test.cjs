// node --test scripts/queue.test.cjs — no browser or dependencies required.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

class NodeStub {
 constructor(tag,text,cls){
  Object.assign(this,{tag,textContent:text,className:cls,value:'',dataset:{},children:[],classList:{add(){}}});
 }
 setAttribute(k,v){this[k]=v;}
 addEventListener(){}
 querySelectorAll(){return [];}
 querySelector(){return null;}
 get firstElementChild(){return this.children[0];}
 get nextElementSibling(){return this.parent?.children[this.parent.children.indexOf(this)+1];}
 remove(){if(this.parent)this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}
 insertBefore(child,next){
  child.remove();child.parent=this;
  this.children.splice(next?this.children.indexOf(next):this.children.length,0,child);
 }
 append(...nodes){for(const n of nodes)this.insertBefore(n);}
 replaceWith(n){this.parent.insertBefore(n,this);this.remove();}
}
function queue(jobs,sources=[]){
 const controls={},calls=[];
 const $=id=>controls[id]??=new NodeStub();
 const el=(...args)=>new NodeStub(...args);
 const button=(text,onclick)=>Object.assign(el('button',text),{onclick});
 $('jobView').value='group';$('jobSort').value='episode';
 const context=vm.createContext({$,el,button,iconButton:button,labels:{},empty(){},
  window:el(),document:el(),snapshot:{state:{jobs,settings:{},sources}},
  api:(url,body)=>calls.push([url,JSON.stringify(body)]),refresh:()=>calls.push('refresh')});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../internal/hub/web/jobs.js'),'utf8'),context);
 context.renderJobs();return {...context,calls};
}
const ep=(n,status='completed',name=`第${n}集`)=>({id:String(n),title:'测试剧',season:1,episode:{number:n,name},status});

test('172 集：筛选显示 9 项失败，保留全季统计、折叠状态及批量选择',()=>{
 const jobs=Array.from({length:172},(_,i)=>ep(i+1,i<163?'completed':'failed'));
 const {$,renderJobs,selectedJobs}=queue(jobs);
 const details=$('jobList').firstElementChild.firstElementChild;
 const [,count,gaps,scope]=details.firstElementChild.children;
 assert.equal(count.textContent,'已完成 163/172');assert.match(gaps.textContent,/缺 9 集（164–172）/);
 details.open=false;$('jobFilter').value='failed';$('jobFilter').onchange();
 assert.equal(count.textContent,'已完成 163/172');assert.match(scope.textContent,/筛选命中 9 项/);
 $('selectAllJobs').checked=true;$('selectAllJobs').onchange();assert.equal(selectedJobs('resume').length,9);
 jobs[163].status='completed';renderJobs();assert.equal(count.textContent,'已完成 164/172');
 assert.equal(selectedJobs('resume').length,8);assert.equal(details.open,false);
 $('jobView').value='list';$('jobView').onchange();assert.equal($('jobList').children.length,8);
 $('jobView').value='group';$('jobView').onchange();assert.equal($('jobList').firstElementChild.firstElementChild,details);
});
test('中间缺号、重复集号、非标准集和不从 1 开始的季',()=>{
 const {seasonStats}=queue([]);
 const stats=seasonStats([ep(10),ep(13,'failed','S01E13'),ep(13),ep(14,'paused'),ep(99,'completed','花絮'),ep(100,'failed','预告')]);
 assert.equal(stats.done,3);assert.equal(stats.total,7);assert.equal(stats.missing,4);
 assert.equal(stats.ranges.join(','),'11–12,14,非标准 1 项');
 assert.equal(seasonStats([ep(1,'completed','番外'),ep(9,'failed','彩蛋')]).total,2);
});
test('不同季分开，电影单列，切换列表与排序后只对失败剧集发跨站请求',async()=>{
 const jobs=[ep(1),{...ep(2),season:2},{...ep(3,'failed'),mediaType:'movie'},{...ep(4,'failed'),id:'a/b'}];
 const {$,calls}=queue(jobs),root=$('jobList');assert.equal(root.children.length,3);
 $('jobView').value='list';$('jobView').onchange();$('jobSort').value='reverse';$('jobSort').onchange();
 assert.equal(root.children.map(r=>r.dataset.id).join(','),'2,a/b,3,1');
 const buttons=root.children.flatMap(row=>row.children[3].children).filter(b=>b.textContent==='跨站重试');
 assert.equal(buttons.length,1);await buttons[0].onclick();
 assert.deepEqual(calls,[['jobs/a%2Fb/fallback','{}'],'refresh']);
});
test('每条任务显示下载源，补集任务同时显示补集源',()=>{
 const jobs=[{...ep(1),sourceId:'a'},{...ep(2),sourceId:'a',transferSource:'B资源',triedSources:['b']}];
 const {$,renderJobs}=queue(jobs,[{id:'a',name:'A资源'},{id:'b',name:'B资源'}]);
 $('jobView').value='list';$('jobView').onchange();
 const rows=$('jobList').children,texts=row=>[row.textContent,...row.children.flatMap(texts)].filter(Boolean).join(' | ');
 assert.match(texts(rows[0]),/下载源：A资源/);assert.doesNotMatch(texts(rows[0]),/补集源：/);
 assert.match(texts(rows[1]),/下载源：A资源/);assert.match(texts(rows[1]),/补集源：B资源/);assert.match(texts(rows[1]),/已尝试：B资源/);
});
