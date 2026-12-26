'use strict';

let deletingJobs=[],batchDeletion=false;
let deletionPending=false,batchPending=false;
const selectedJobIDs=new Set();
const localVideo=$('localVideo'),localDialog=$('localPlayerDialog'),deleteDialog=$('deleteJobDialog');

function stopLocalPlayback() {
 localVideo.pause();localVideo.removeAttribute('src');localVideo.load();localDialog.removeAttribute('data-job-id');
}
function playDownloaded(job) {
 stopLocalPlayback();
 $('localPlayerTitle').textContent=job.title+' / '+job.episode.name;
 $('localPlayerStatus').textContent='正在读取已下载视频…';
 localDialog.dataset.jobId=job.id;
 // long: 队列只播放服务按任务 ID 定位的已下载 MP4，不回到站源，也不把本地路径交给浏览器。
 localVideo.src='/api/jobs/'+encodeURIComponent(job.id)+'/media';
 localDialog.showModal();
 localVideo.play().catch(error=>{if(error.name!=='AbortError'&&localDialog.open&&!localVideo.error)$('localPlayerStatus').textContent='请点击播放器中的播放按钮。';});
}
function openDeleteJob(job) {
 openDeleteJobs([job],false);
}
function renderDeleteTargets() {
 $('deleteJobTitle').textContent=batchDeletion?'删除 '+deletingJobs.length+' 项任务':'删除 '+deletingJobs[0].title+' / '+deletingJobs[0].episode.name;
 $('deleteJobTargets').hidden=!batchDeletion;
 $('deleteJobTargets').replaceChildren(...deletingJobs.map(job=>el('li',job.title+' / '+job.episode.name)));
}
function openDeleteJobs(jobs,batch) {
 if(deletionPending||batchPending||!jobs.length)return;
 // long: 确认框固定本次任务清单，后台刷新和新增任务不会扩大删除范围。
 deletingJobs=[...jobs];batchDeletion=batch;
 renderDeleteTargets();
 $('deleteFiles').checked=false;
 $('deleteJobError').hidden=true;
 $('confirmDeleteJob').disabled=false;
 deleteDialog.showModal();
}
const jobNames = new Intl.Collator('zh-CN', {numeric:true});
function searchedJobs() {
 const query=$('jobSearch').value.trim().toLocaleLowerCase();
 return snapshot.state.jobs.filter(job=>!query||(job.title+' '+job.episode.name).toLocaleLowerCase().includes(query));
}
function matchesStatus(job,filter) {
 return !filter || (filter==='active' ? ['queued','downloading'].includes(job.status) : job.status===filter);
}
function filteredJobs(source=searchedJobs()) {
 const filter=$('jobFilter').value,sort=$('jobSort').value;
 const jobs=source.filter(job=>matchesStatus(job,filter));
 if(sort==='new')return jobs.reverse();
 const direction=sort==='reverse'?-1:1;
 return jobs.sort((a,b)=>jobNames.compare(a.title,b.title)||direction*(a.season-b.season||
  a.episode.number-b.episode.number||jobNames.compare(a.episode.name,b.episode.name)));
}
const quickFilters=[...$('jobQuickFilters').querySelectorAll('button')];
for(const control of quickFilters){
 control.dataset.label=control.textContent;
 control.onclick=()=>{$('jobFilter').value=control.dataset.filter;changeJobFilter();};
}
$('jobSort').onchange=()=>renderJobs();
$('jobView').onchange=()=>renderJobs();
function selectedJobs(action) {
 return snapshot?snapshot.state.jobs.filter(job=>selectedJobIDs.has(job.id)&&(!action||(action==='pause'?['queued','downloading']:['paused','failed','canceled']).includes(job.status))):[];
}
function updateJobSelection() {
 const jobs=snapshot?filteredJobs():[],selected=selectedJobs(),visibleSelected=jobs.filter(job=>selectedJobIDs.has(job.id)).length;
 const busy=deletionPending||batchPending;
 $('jobSearch').disabled=busy;$('jobFilter').disabled=busy;$('cleanupTemporary').disabled=busy;
 for(const control of quickFilters)control.disabled=busy;
 const all=$('selectAllJobs');all.checked=jobs.length>0&&visibleSelected===jobs.length;all.indeterminate=visibleSelected>0&&visibleSelected<jobs.length;all.disabled=busy||!jobs.length;
 const hidden=selected.length-visibleSelected;
 $('jobSelectionCount').textContent=busy?'正在处理任务…':'已选 '+selected.length+' 项'+(hidden?'（'+hidden+' 项不在当前筛选）':'');
 $('clearJobSelection').disabled=busy||!selected.length;
 for(const [id,action,label] of [['batchPauseJobs','pause','批量暂停'],['batchResumeJobs','resume','继续 / 重试']]){
  const count=selectedJobs(action).length;
  $(id).textContent=label+(count?' ('+count+')':'');$(id).disabled=busy||!count;
 }
 $('batchDeleteJobs').disabled=busy||!selected.length;
 for(const input of document.querySelectorAll('.job-choice input')){
  input.checked=selectedJobIDs.has(input.value);input.disabled=busy;input.closest('.task').classList.toggle('task-selected',input.checked);
 }
}
function showBatchResult(results,jobs,label) {
 const failed=results.filter(result=>!result.success),root=$('jobBatchResult');root.replaceChildren();root.hidden=false;
 root.append(el('p',label+'：成功 '+(results.length-failed.length)+' 项'+(failed.length?'，失败 '+failed.length+' 项。失败任务保留选择，可重试。':'。')));
 if(failed.length){
  const names=new Map(jobs.map(job=>[job.id,job.title+' / '+job.episode.name])),list=el('ul');
  for(const result of failed)list.append(el('li',(names.get(result.id)||result.id)+'：'+result.error));
  root.append(list);
 }
}
async function runBatchAction(action) {
 if(batchPending||deletionPending)return;
 const jobs=selectedJobs(action);if(!jobs.length)return;
 batchPending=true;renderJobs();
 try{
  const {results}=await api('jobs/batch',{ids:jobs.map(job=>job.id),action});
  for(const result of results)if(result.success)selectedJobIDs.delete(result.id);
  showBatchResult(results,jobs,action==='pause'?'批量暂停':'继续 / 重试');await refresh();
 }catch(error){notice(error.message,true);}
 finally{batchPending=false;renderJobs();}
}
function formatBytes(bytes) {
 if(!Number.isFinite(bytes)||bytes<=0)return '大小未知';
 const units=['B','KB','MB','GB','TB'];let i=0;
 while(bytes>=1024&&i<units.length-1){bytes/=1024;i++;}
 return bytes.toLocaleString('zh-CN',{maximumFractionDigits:i?1:0})+' '+units[i];
}
function jobSourceName(id) {
 return snapshot?.state?.sources?.find(source=>source.id===id)?.name||id||'未知';
}
function createJobRow(job) {
   const row=el('div',undefined,'task'),main=el('div',undefined,'task-main');
   row.setAttribute('role','listitem');row.dataset.id=job.id;
  const title=el('h3',job.title);title.title=job.title;
  const choice=el('label',undefined,'job-choice'),checkbox=el('input');checkbox.type='checkbox';checkbox.value=job.id;checkbox.setAttribute('aria-label','选择 '+job.title+' / '+job.episode.name);
  checkbox.onchange=()=>{if(checkbox.checked)selectedJobIDs.add(job.id);else selectedJobIDs.delete(job.id);updateJobSelection();};choice.append(checkbox);
   const info=el('div',undefined,'task-info');
   info.append(title,el('p',job.episode.name+' · '+(job.mediaType==='movie'?'电影':'第 '+job.season+' 季')+(job.attempts>1?' · 尝试 '+job.attempts+' 次':''),'task-meta'));
   if(job.sourceId){const line=el('small','下载源：'+jobSourceName(job.sourceId),'task-fallback task-source');line.title=line.textContent;info.append(line);}
   if(job.transferSource)info.append(el('small','补集源：'+job.transferSource,'task-fallback'));
   if(job.triedSources?.length){const names=job.triedSources.map(jobSourceName);const line=el('small','已尝试：'+names.join(' → '),'task-fallback');line.title=names.join(' → ');info.append(line);}
   main.append(choice,info);
  const metrics=el('div',undefined,'task-metrics');
  if(job.status==='downloading'){
   const merging=job.progress>=0.95&&!job.speed;
   const line=el('div',undefined,'task-transfer');
   line.append(el('strong',merging?'合并与校验中':job.speed||'等待响应…'),el('span',Math.round(job.progress*100)+'%'));
   const progress=el('progress');progress.max=1;progress.value=job.progress;progress.setAttribute('aria-label',job.title+' '+job.episode.name+' 下载进度');
   metrics.append(line,progress);
  }else if(job.status==='completed'){
   const size=el('strong',formatBytes(job.sizeBytes),'task-size');size.title=job.output||'已下载文件';metrics.append(size);
   const date=new Date(job.completedAt),valid=Number.isFinite(date.getTime())&&date.getFullYear()>1;
   const completed=el('time',valid?'完成 '+new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(date).replaceAll('/','-'):'完成时间未知','task-completed');
   if(valid){completed.dateTime=job.completedAt;completed.title='MP4 合成完成时间（当前时区）';}
   metrics.append(completed);
   const media=job.embyMedia||{},enabled=snapshot.state.settings.embyEnabled;
   const state=enabled?(media.state==='confirmed'?'Emby 已识别':media.state==='error'?'Emby 入库待处理':'等待 Emby 扫描'):'Emby 自动扫描未启用';
   metrics.append(el('span',state,media.state==='confirmed'&&enabled?'good':'task-wait'));
  }else if(job.status==='queued'&&new Date(job.nextAttempt)>new Date()){
   metrics.append(el('span',new Date(job.nextAttempt).toLocaleTimeString('zh-CN')+' 后重试','task-wait'));
  }
  const actions=el('div',undefined,'actions task-actions');
  const action=(name,cmd)=>actions.append(button(name,async()=>{await api('jobs/'+encodeURIComponent(job.id)+'/'+cmd,{});await refresh();}));
  if(job.status==='completed')actions.append(button('播放',()=>playDownloaded(job)));
  if(['queued','downloading'].includes(job.status))action('暂停','pause');
  if(['paused','failed','canceled'].includes(job.status))action(job.status==='paused'?'继续':'重试','resume');
  if(job.status==='failed'&&job.mediaType!=='movie')action('跨站重试','fallback');
  if(['queued','paused','failed','canceled'].includes(job.status))actions.append(button(job.status==='queued'?'调整线路/季号':'换线路重试',()=>openConfigureJob(job)));
  if(!['completed','canceled'].includes(job.status))action('取消','cancel');
  const remove=iconButton('trash','删除 '+job.title+' / '+job.episode.name,()=>openDeleteJob(job));remove.classList.add('danger-button');actions.append(remove);
  for(const control of actions.children)control.disabled=deletionPending||batchPending;
   const errors=[job.error,job.cleanupError&&'临时清理：'+job.cleanupError,snapshot.state.settings.embyEnabled&&job.embyMedia?.error].filter(Boolean);
   if(errors.length){
    const details=el('details',undefined,'task-error');
    details.append(el('summary',errors[0].split('\n')[0]),el('p',errors.join('\n'),'error-text'));
    metrics.append(details);
   }
   row.append(main,el('span',job.status==='queued'&&job.waitingForSpace?'等待磁盘空间':labels[job.status]||job.status,'badge '+(job.status==='completed'?'good':job.status==='failed'?'bad':'')),metrics,actions);
   return row;
}

function seasonKey(job) {
 return JSON.stringify([job.title,job.year||'',job.season]);
}
function seasonStats(jobs) {
 // 资源站对花絮等也会填入顺序号，不可直接拿 episode.number 推断缺集。
 const numbered=new Map();
 let extras=0,extrasDone=0,failed=0;
 for(const job of jobs){
  const done=job.status==='completed';
  if(job.status==='failed')failed++;
  const name=job.episode.name.trim();
  const match=name.match(/^(?:第\s*)?(\d+)\s*[集话期]?$/)||name.match(/^(?:S\d+E|EP?)(\d+)$/i);
  const n=match?Number(match[1]):0;
  if(n>0&&n<=100000)numbered.set(n,done||numbered.get(n)||false);
  else {extras++;if(done)extrasDone++;}
 }
 const numbers=[...numbered.keys()].sort((a,b)=>a-b);
 const last=numbers[numbers.length-1]||0;
 let start=numbers[0]||1,done=extrasDone;
 const total=last-start+1+extras,ranges=[];
 // 只遍历已知集号，即使区间很大也无需逐集枚举。
 function gap(end){if(end>=start)ranges.push(start===end?String(start):start+'–'+end);}
 for(const n of numbers){
  if(!numbered.get(n))continue;
  gap(n-1);start=n+1;done++;
 }
 gap(last);
 if(extras>extrasDone)ranges.push('非标准 '+(extras-extrasDone)+' 项');
 return {done,total,missing:total-done,ranges,failed};
}

// 保留未变化的行，避免轮询打断键盘操作、错误展开和文本选择。
const jobRows=new Map();
const seasonViews=new Map();
function syncQueueChildren(parent,children) {
 let cursor=parent.firstElementChild;
 for(const child of children){
  if(cursor!==child)parent.insertBefore(child,cursor);
  cursor=child.nextElementSibling;
 }
 while(cursor){const next=cursor.nextElementSibling;cursor.remove();cursor=next;}
}
function seasonView(job) {
 const item=el('div'),details=el('details',undefined,'queue-season'),summary=el('summary');
 const title=job.title+(job.year?' ('+job.year+')':'')+' · 第 '+job.season+' 季';
 const count=el('span','','queue-count'),missing=el('span','','queue-missing'),scope=el('span','','queue-scope');
 const list=el('div');list.setAttribute('role','list');list.setAttribute('aria-label',title);
 item.setAttribute('role','listitem');details.open=true;
 summary.append(el('strong',title),count,missing,scope);details.append(summary,list);item.append(details);
 return {item,count,missing,scope,list};
}
function renderQueue(root,all,jobs) {
 const grouped=$('jobView').value==='group';
 const seasons=new Map(),visible=new Map(),items=[];
 for(const job of all){
  if(job.mediaType==='movie')continue;
  const key=seasonKey(job);
  if(!seasons.has(key))seasons.set(key,[]);
  seasons.get(key).push(job);
 }
 for(const key of seasonViews.keys())if(!seasons.has(key))seasonViews.delete(key);
 for(const job of jobs){
  const row=jobRows.get(job.id).row;
  if(!grouped||job.mediaType==='movie'){items.push(row);continue;}
  const key=seasonKey(job);
  if(!visible.has(key)){
   if(!seasonViews.has(key))seasonViews.set(key,seasonView(job));
   visible.set(key,[]);items.push(seasonViews.get(key).item);
  }
  visible.get(key).push(row);
 }
 for(const [key,rows] of visible){
  const group=seasons.get(key),view=seasonViews.get(key);
  const {done,total,missing,ranges,failed}=seasonStats(group);
  view.count.textContent='已完成 '+done+'/'+total;
  view.missing.textContent=missing?'缺 '+missing+' 集（'+ranges.slice(0,6).join('、')+(ranges.length>6?'…':'')+'）':'';
  view.missing.title=ranges.join('、');
  view.scope.textContent=[failed?'失败 '+failed+' 项':'',rows.length!==group.length?'筛选命中 '+rows.length+' 项':''].filter(Boolean).join(' · ');
  syncQueueChildren(view.list,rows);
 }
 $('queueHint').hidden=!visible.size;
 syncQueueChildren(root,items);
}
function renderJobs() {
 if(!snapshot)return;
 const root=$('jobList'),all=snapshot.state.jobs,source=searchedJobs(),jobs=filteredJobs(source);
 const existing=new Set(all.map(job=>job.id)),visible=new Set(jobs.map(job=>job.id));
 for(const id of selectedJobIDs)if(!existing.has(id))selectedJobIDs.delete(id);
 for(const control of quickFilters){
  const filter=control.dataset.filter;
  control.textContent=control.dataset.label+' '+source.filter(job=>matchesStatus(job,filter)).length;
  control.setAttribute('aria-pressed',String(filter===$('jobFilter').value));
 }
 $('jobSummary').textContent=jobs.length+' / '+all.length+' 项';
 for(const [id,{row}] of jobRows)if(!visible.has(id)){row.remove();jobRows.delete(id);}
 for(const job of jobs){
  const previous=jobRows.get(job.id);
  const key=JSON.stringify([job.updatedAt,job.title,job.episode.name,job.season,job.mediaType,job.status,job.progress,job.speed,job.attempts,job.error,job.cleanupError,job.waitingForSpace,job.sizeBytes,job.completedAt,job.output,job.embyMedia?.state,job.embyMedia?.error,snapshot.state.settings.embyEnabled,job.nextAttempt,new Date(job.nextAttempt)>new Date(),job.sourceId,jobSourceName(job.sourceId),job.transferSource,job.triedSources?.join(','),batchPending,deletionPending]);
  let row=previous?.row;
  if(previous?.key!==key){
   row=createJobRow(job);
   if(previous){
    const old=previous.row,focused=old.querySelector('input:focus');
    if(old.querySelector('details[open]')&&row.querySelector('details'))row.querySelector('details').open=true;
    old.replaceWith(row);
    if(focused)row.querySelector('input').focus({preventScroll:true});
   }
   jobRows.set(job.id,{key,row});
  }
 }
 renderQueue(root,all,jobs);
 if(!jobs.length)empty(root,all.length?'没有符合筛选条件的任务':'还没有任务，搜索剧集后选择分集下载');
 updateJobSelection();
}
function changeJobFilter() {
 // long: 手动切换筛选清空选择，避免用户批量删除上一筛选中已隐藏的任务。
 selectedJobIDs.clear();$('jobBatchResult').hidden=true;renderJobs();
}
$('jobFilter').onchange=changeJobFilter;
$('jobSearch').oninput=changeJobFilter;
$('selectAllJobs').onchange=()=>{for(const job of filteredJobs()){if($('selectAllJobs').checked)selectedJobIDs.add(job.id);else selectedJobIDs.delete(job.id);}updateJobSelection();};
$('clearJobSelection').onclick=()=>{selectedJobIDs.clear();updateJobSelection();};
$('batchPauseJobs').onclick=()=>runBatchAction('pause');
$('batchResumeJobs').onclick=()=>runBatchAction('resume');
$('batchDeleteJobs').onclick=()=>openDeleteJobs(selectedJobs(),true);
let configuringJob,configureVideo,configureSequence=0,configurationPending=false;
function renderConfigureEpisodes(){
 const line=configureVideo.lines.find(line=>line.id===$('configureLine').value);
 const episodes=line?.episodes||[];
 $('configureEpisode').replaceChildren(...episodes.map(ep=>{const option=el('option',ep.name);option.value=ep.key;return option;}));
 // long: 标签不同的线路不能自动认定为同一集，保留空选择让用户核对；稳定集名相同时才预选。
 $('configureEpisode').value=episodes.some(ep=>ep.key===configuringJob.episode.key)?configuringJob.episode.key:'';
}
async function openConfigureJob(job){
 const sequence=++configureSequence;
 const video=await api('detail?'+new URLSearchParams({sourceId:job.sourceId,id:job.videoId}));
 if(sequence!==configureSequence)return;
 configuringJob=job;configureVideo=video;
 $('configureJobTitle').textContent=job.status==='queued'?'调整线路和季号':'换线路重试';
 $('configureJobOriginal').textContent=job.title+' / '+job.episode.name+' · 原第 '+job.season+' 季';
 $('configureSeason').value=job.season;
 $('configureLine').replaceChildren(...video.lines.map(line=>{const option=el('option',line.name);option.value=line.id;return option;}));
 $('configureLine').value=video.lines.some(line=>line.id===job.lineId)?job.lineId:video.lines[0]?.id||'';
 renderConfigureEpisodes();$('configureJobError').hidden=true;
 $('saveConfigureJob').textContent=job.status==='queued'?'保存调整':'保存并重试';
 $('configureJobDialog').showModal();
}
$('configureLine').onchange=renderConfigureEpisodes;
$('cancelConfigureJob').onclick=()=>{if(!configurationPending)$('configureJobDialog').close();};
$('configureJobDialog').addEventListener('cancel',event=>{if(configurationPending)event.preventDefault();});
$('saveConfigureJob').onclick=()=>act($('saveConfigureJob'),async()=>{
 const season=Number($('configureSeason').value);
 $('configureJobError').hidden=true;configurationPending=true;
 try{
  if(!Number.isInteger(season)||season<1||season>999)throw new Error('季号必须为 1–999 的整数');
  if(!$('configureEpisode').value)throw new Error('请选择新线路中对应的分集');
  await api('jobs/'+encodeURIComponent(configuringJob.id)+'/reconfigure',{lineId:$('configureLine').value,episodeKey:$('configureEpisode').value,season,retry:configuringJob.status!=='queued',expectedUpdatedAt:configuringJob.updatedAt});
  $('configureJobDialog').close();await refresh();notice('任务线路和季号已更新');
 }catch(error){$('configureJobError').textContent=error.message;$('configureJobError').hidden=false;}
 finally{configurationPending=false;}
});
$('cleanupTemporary').onclick=()=>act($('cleanupTemporary'),async()=>{
 if(!window.confirm('清理已完成任务的临时分片？程序会先校验正式 MP4，保留视频、NFO、海报和任务记录。'))return;
 await api('jobs/cleanup',{});notice('临时清理已安排，校验及清理将在后台执行。');
});
$('closeLocalPlayer').onclick=()=>localDialog.close();
localDialog.addEventListener('close',stopLocalPlayback);
window.addEventListener('pagehide',stopLocalPlayback);
localVideo.addEventListener('playing',()=>{$('localPlayerStatus').textContent='正在播放已下载视频';});
localVideo.addEventListener('waiting',()=>{if(localDialog.open)$('localPlayerStatus').textContent='正在读取视频…';});
localVideo.addEventListener('error',()=>{if(localDialog.open)$('localPlayerStatus').textContent='文件不存在、无法读取或浏览器不支持其编码。';});
localVideo.addEventListener('ended',()=>{$('localPlayerStatus').textContent='播放结束';});
$('cancelDeleteJob').onclick=()=>deleteDialog.close();
deleteDialog.addEventListener('cancel',event=>{if(deletionPending)event.preventDefault();});
$('confirmDeleteJob').onclick=()=>act($('confirmDeleteJob'),async()=>{
 if(!deletingJobs.length||deletionPending)return;
 const jobs=[...deletingJobs],removeFiles=$('deleteFiles').checked;
 deletionPending=true;$('cancelDeleteJob').disabled=true;$('deleteFiles').disabled=true;
 $('deleteJobError').hidden=true;$('confirmDeleteJob').textContent='正在删除…';renderJobs();
 if(jobs.some(job=>localDialog.dataset.jobId===job.id))localDialog.close();
 try {
  const action=removeFiles?'remove-files':'remove';
  const {results}=batchDeletion?await api('jobs/batch',{ids:jobs.map(job=>job.id),action}):await api('jobs/'+encodeURIComponent(jobs[0].id)+'/'+action,{}).then(()=>({results:[{id:jobs[0].id,success:true}]}));
  for(const result of results)if(result.success)selectedJobIDs.delete(result.id);
  const failed=results.filter(result=>!result.success),succeeded=results.length-failed.length;
  if(batchDeletion)showBatchResult(results,jobs,removeFiles?'删除任务及文件':'删除任务（保留文件）');
  if(failed.length){
   const errors=new Map(failed.map(result=>[result.id,result.error]));deletingJobs=jobs.filter(job=>errors.has(job.id));renderDeleteTargets();
   $('deleteJobError').textContent='已删除 '+succeeded+' 项，失败 '+failed.length+' 项。可重试剩余任务。\n'+deletingJobs.map(job=>job.title+' / '+job.episode.name+'：'+errors.get(job.id)).join('\n');$('deleteJobError').hidden=false;
  }else{deleteDialog.close();notice('已删除 '+succeeded+' 项任务，'+(removeFiles?'文件已清理':'文件已保留'));}
  await refresh();
 }catch(error){$('deleteJobError').textContent=error.message;$('deleteJobError').hidden=false;await refresh();}
 finally{deletionPending=false;$('cancelDeleteJob').disabled=false;$('deleteFiles').disabled=false;$('confirmDeleteJob').textContent='确认删除';renderJobs();}
});
