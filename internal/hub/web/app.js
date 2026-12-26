'use strict';
// long: 资源站文字始终通过 textContent 渲染，避免片名或简介中的 HTML 在管理台执行。
const $ = id => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
// long: 每个菜单是独立 HTML；只初始化当前页面的控件，避免缺失其他页面节点时中断轮询。
let snapshot, detail, page = 1, lastSearch, currentPage = document.body.dataset.page || 'search', settingsLoaded = false, refreshing = false, connectionLost = false;
let collectionMode = 'home', homeTypeID = '', homeSourceID = '', homeInitialized = false, homeRequestSeq = 0, searchRequestSeq = 0, sourceSelectionInitialized = false, previousDefaultID = '';
let checkingSources = false;
let homeClasses = [];
const collectionPageSize = 20;
let homeCache, searchCache;
const labels = {queued:'等待下载',downloading:'下载中',paused:'已暂停',canceled:'已取消',failed:'下载失败',completed:'已下载'};
function notice(message, error = false) { $('notice').textContent = message; $('notice').className = error ? 'notice error' : 'notice'; $('notice').hidden = false; }
async function api(path, body) {
 const headers = {};
 const options = {headers};
 if (body !== undefined) { options.method = 'POST'; headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body); }
 const response = await fetch('/api/' + path, options);
 const result = await response.json();
 if (!response.ok) throw new Error(result.error || '操作失败，请稍后重试');
 return result;
}
async function act(button, task) {button.disabled = true; try {await task();} catch(e) {notice(e.message, true);} finally {button.disabled = false;}}
function button(text, action) { const b = el('button',text); b.type = 'button'; b.addEventListener('click', () => act(b, action)); return b; }
function icon(name) {
 const paths = {
  refresh:'M20 7v5h-5 M4 17v-5h5 M6 8a7 7 0 0 1 12-2l2 3 M18 16a7 7 0 0 1-12 2l-2-3',
  check:'m5 12 4 4L19 6', cross:'m6 6 12 12M18 6 6 18', help:'M9 8a3 3 0 0 1 6 0c0 2-3 2-3 5M12 17h.01',
  star:'m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z',
  power:'M12 3v8M6.3 5.7a8 8 0 1 0 11.4 0', clock:'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  play:'m9 5 11 7-11 7Z', pause:'M8 5v14M16 5v14', trash:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  scan:'M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5m4-9 3 3 6-6'
 };
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(key,value);
 const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[name]||paths.help);svg.append(path);return svg;
}
function setButtonIcon(node, name, label) {node.replaceChildren(icon(name));node.classList.add('icon-button');node.title=label;node.setAttribute('aria-label',label);}
function iconButton(name, label, action) {const node=button('',action);setButtonIcon(node,name,label);return node;}
function navigate(path, message) { if (message) sessionStorage.setItem('shipinNotice', message); saveViewState(); window.location.href = path; }
const flash = sessionStorage.getItem('shipinNotice');
if (flash) { sessionStorage.removeItem('shipinNotice'); notice(flash); }
function empty(target,text) { target.replaceChildren(el('div',text,'empty')); }
function updateSources() {const select = $('searchSource'), selected = select.value, defaultID = snapshot.state.sources.find(s => s.enabled && s.default)?.id || ''; select.replaceChildren(new Option('全部已启用资源站','')); snapshot.state.sources.filter(s => s.enabled).forEach(s => select.add(new Option(s.name,s.id))); if (!sourceSelectionInitialized || selected === previousDefaultID || (selected && !snapshot.state.sources.some(s => s.enabled && s.id === selected))) select.value = defaultID; else select.value = selected; sourceSelectionInitialized = true; previousDefaultID = defaultID; return defaultID;}
async function refresh() {
 if (refreshing) return;
 refreshing = true;
 try {
  const catalog=currentPage==='search'||currentPage==='sources';
  snapshot = await api(catalog?'state?view=catalog':'state');
  // long: 页首不再占位展示正常连接；断线恢复后只撤掉本次断线提示。
  if (connectionLost) {$('notice').hidden=true;connectionLost=false;}
  $('queueCount').textContent=(snapshot.activeJobs??snapshot.state.jobs.filter(j=>['queued','downloading'].includes(j.status)).length)||'';
  if(catalog)saveCatalog();
  const defaultID=currentPage==='search'?updateSources():'';
  if (currentPage==='settings'&&!settingsLoaded) loadSettings();
  render();
  if (currentPage==='search'&&collectionMode==='home') {
   if(defaultID!==homeSourceID){homeTypeID='';page=1;homeInitialized=false;}
   if(!homeInitialized)loadHome();
  }
 } catch(e) {connectionLost=true;notice('服务连接失败：'+e.message,true);}
 finally {refreshing=false;}
}
function render() {if (!snapshot) return; if(currentPage === 'jobs') renderJobs(); if(currentPage === 'follows') renderFollows(); if(currentPage === 'sources') renderSources(); if(currentPage !== 'settings') return; const st=snapshot.state; $('embyStatus').textContent = (snapshot.embyKeySet ? 'API Key 已保存。' : '尚未保存 API Key。') + (st.emby.error || (st.emby.pending ? '等待媒体库扫描。' : st.emby.lastRequest.startsWith('0001') ? '尚未发起扫描。' : '上次请求扫描：' + new Date(st.emby.lastRequest).toLocaleString())); $('toolStatus').textContent = Object.entries(snapshot.tools).map(([k,v]) => ({ffmpeg:'FFmpeg',ffprobe:'FFprobe'}[k])+ (v ? ' 可用' : ' 未找到')).join('；');}
function setSettingsEnabled(enabled) {const form=$('settingsForm'); if(form) for(const field of form.elements) field.disabled=!enabled;}
// long: 首次读取服务状态前禁用设置表单，避免加载完成后覆盖用户尚未保存的输入。
if ($('settingsForm')) setSettingsEnabled(false);
let fallbackSelection = [];
function fallbackDisplaySelection() {
 const sources = snapshot?.state?.sources || [];
 return $('fallbackAuto')?.checked ? sources.filter(s => s.enabled).map(s => s.id) : fallbackSelection;
}
function renderFallbackSources() {
 const root = $('fallbackSourceList'); if (!root) return;
 const sources = snapshot?.state?.sources || [], auto = $('fallbackAuto').checked;
 const selected = fallbackDisplaySelection();
 const ordered = [...selected.map(id => sources.find(s => s.id === id)).filter(Boolean), ...sources.filter(s => !selected.includes(s.id))];
 root.replaceChildren();
 if (!ordered.length) { root.append(el('p','暂无资源站，请先到“资源站”刷新清单。','field-hint')); return; }
 ordered.forEach(src => {
  const row = el('div',undefined,'fallback-source-row');
  const label = el('label',undefined,'check');
  const box = el('input'); box.type = 'checkbox'; box.value = src.id; box.checked = selected.includes(src.id); box.disabled = auto || !src.enabled;
  box.onchange = () => { if (box.checked) { if (!fallbackSelection.includes(src.id)) fallbackSelection.push(src.id); } else fallbackSelection = fallbackSelection.filter(id => id !== src.id); renderFallbackSources(); };
  label.append(box, el('span',src.name));
  const meta = el('span',src.enabled ? '' : '已停用','fallback-source-meta');
  const index = selected.indexOf(src.id);
  const order = el('span',index >= 0 ? '#' + (index + 1) : '—','fallback-order');
  const up = el('button','↑'); up.type = 'button'; up.disabled = auto || index <= 0; up.setAttribute('aria-label','上移 '+src.name);
  up.onclick = () => moveFallback(src.id,-1);
  const down = el('button','↓'); down.type = 'button'; down.disabled = auto || index < 0 || index >= selected.length - 1; down.setAttribute('aria-label','下移 '+src.name);
  down.onclick = () => moveFallback(src.id,1);
  row.append(label,meta,order,up,down); root.append(row);
 });
}
function moveFallback(id,delta) {
 const i = fallbackSelection.indexOf(id), j = i + delta;
 if (i < 0 || j < 0 || j >= fallbackSelection.length) return;
 [fallbackSelection[i],fallbackSelection[j]] = [fallbackSelection[j],fallbackSelection[i]];
 renderFallbackSources();
}
function initFallbackSettings() {
 const cfg = snapshot.state.settings, sources = snapshot.state.sources || [];
 const configured = Array.isArray(cfg.fallbackSources) ? cfg.fallbackSources : null;
 $('fallbackAuto').checked = configured === null;
 fallbackSelection = configured === null ? sources.filter(s => s.enabled).map(s => s.id) : [...configured];
 renderFallbackSources();
}
function loadSettings() {const form = $('settingsForm'), cfg = snapshot.state.settings; for (const [key,value] of Object.entries(cfg)) {const field = form.elements.namedItem(key); if (!field) continue; if(field.type === 'checkbox') field.checked = value; else field.value = value;} form.elements.embyKey.value = ''; settingsLoaded = true; setSettingsEnabled(true); initFallbackSettings();}
if ($('fallbackAuto')) $('fallbackAuto').onchange = () => { if (!$('fallbackAuto').checked && !fallbackSelection.length) fallbackSelection = snapshot.state.sources.filter(s => s.enabled).map(s => s.id); renderFallbackSources(); };
if ($('settingsForm')) $('settingsForm').onsubmit = e => {e.preventDefault(); const form=e.target; act(form.querySelector('button.primary'),async() => {const cfg={...snapshot.state.settings}; for(const key of Object.keys(cfg)){const n=form.elements.namedItem(key); if(n) cfg[key]=n.type==='checkbox'?n.checked:n.type==='number'?Number(n.value):n.value;} cfg.embyKey=form.elements.embyKey.value; cfg.fallbackSources=$('fallbackAuto').checked?null:fallbackSelection.filter(id=>snapshot.state.sources.some(s=>s.id===id)); await api('settings',{settings:cfg,clearEmbyKey:form.elements.clearEmbyKey.checked}); form.elements.embyKey.value=''; form.elements.clearEmbyKey.checked=false; settingsLoaded=false; await refresh(); notice('设置已保存');});};
if ($('searchForm')) $('searchForm').onsubmit = e => {e.preventDefault(); collectionMode = 'search'; page = 1; lastSearch={q:$('keyword').value.trim(),sourceId:$('searchSource').value}; searchCache = null; search();};
function renderPoster(v) {
 if(v.variants?.length>1){
  const card=el('div',undefined,'search-group'),picker=el('select');
  picker.setAttribute('aria-label','选择《'+v.title+'》的资源站');
  v.variants.forEach((item,i)=>{
   const option=el('option',[item.sourceName,item.year,item.remarks].filter(Boolean).join(' · '));
   option.value=String(i);picker.append(option);
  });
  const chosen=v.selected||0;
  picker.value=String(chosen);
  card.append(renderPoster(v.variants[chosen]),el('small',v.variants.length+' 个版本 · 选择站源'),picker);
  picker.onchange=()=>{v.selected=Number(picker.value);card.firstElementChild.replaceWith(renderPoster(v.variants[v.selected]));};
  return card;
 }
 const n=button('',() => openDetail(v)); n.className='poster';
 const art=el('div',undefined,'poster-art');
 const placeholder=el('span',undefined,'poster-placeholder');
 // long: 卡片标题和图片已有可读名称，占位图只负责视觉提示，避免读屏重复朗读“暂无海报”。
 placeholder.setAttribute('aria-hidden','true');
 placeholder.append(el('span','▣','poster-placeholder-mark'),el('span','暂无海报'));
 art.append(placeholder);
 if (/^https?:\/\//i.test(v.poster)){const img=el('img');img.src=v.poster;img.alt=v.title+'海报';img.loading='lazy';img.referrerPolicy='no-referrer';img.onerror=()=>img.remove();art.append(img);}
 n.append(art,el('h3',v.title),el('p',v.sourceName+(v.year?' / '+v.year:'')),el('span',v.remarks,'remarks'));
 return n;
}
function showCollection(videos, emptyText) {const root = $('results'); root.replaceChildren(); if (!videos.length) empty(root, emptyText); else videos.forEach(v => root.append(renderPoster(v)));}
// long: 资源站自行决定远端每页条数；把完整响应缓存后再切成本地 20 条页，翻页时不会丢掉多出的影片。
async function fillCollectionPage(cache, requestedPage, fetchPage) {
 while (cache.hasMore && cache.videos.length < requestedPage * collectionPageSize) {
  const remotePage = cache.remotePage + 1;
  const result = await fetchPage(remotePage);
  cache.remotePage = remotePage;
  cache.videos.push(...result.videos);
  cache.hasMore = result.hasMore;
  if (result.classes) cache.classes = result.classes;
  if (result.sourceName) cache.sourceName = result.sourceName;
  if (result.errors) Object.assign(cache.errors, result.errors);
 }
 return cache.videos.slice((requestedPage - 1) * collectionPageSize, requestedPage * collectionPageSize);
}
function updateCollectionPagination(cache, requestedPage, visibleCount) {
 $('pagination').hidden = !visibleCount && requestedPage === 1;
 $('pageNumber').textContent = '第 ' + requestedPage + ' 页';
 $('previousPage').disabled = requestedPage <= 1;
 $('nextPage').disabled = !cache.hasMore && cache.videos.length <= requestedPage * collectionPageSize;
}
function renderHomeCategories() {const root=$('homeCategories'); root.replaceChildren(); if(collectionMode !== 'home' || !homeClasses.length) {root.hidden=true;return;} root.hidden=false; const add=(name,id)=>{const b=button(name,async()=>{homeTypeID=id;page=1;await loadHome();});b.className='category-chip'+(homeTypeID===id?' selected':'');root.append(b);};add('全部','');homeClasses.forEach(c=>{if(c.type_id && c.type_name) add(c.type_name,String(c.type_id));});}
const CATALOG_KEY='shipin:catalog:2', HOME_KEY='shipin:home:2';
const freshFor=5*60*1000, retainFor=24*60*60*1000;
function readCache(key,fallback) {
 try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}
}
function writeCache(key,data) {
 try{localStorage.setItem(key,JSON.stringify(data));}catch{/* 私密浏览或空间不足时仍可在线使用 */}
}
function saveCatalog(){
 const sources=snapshot.state.sources.map(({id,name,api,enabled,default:chosen,checkStatus,latencyMs})=>{
  let host='';try{host=new URL(api).origin;}catch{}
  return {id,name,api:host,enabled,default:chosen,checkStatus,latencyMs};
 });
 const data={state:{sources},activeJobs:Number($('queueCount').textContent)||0,fallbackSources:snapshot.fallbackSources??null};
 const old=readCache(CATALOG_KEY,null);
 if(!old||Date.now()-old.time>freshFor||JSON.stringify(data)!==JSON.stringify(old.data))writeCache(CATALOG_KEY,{time:Date.now(),data});
}
// 详情始终重新获取，持久缓存只保存列表字段，不保存线路和播放地址。
function posterFields({id,title,sourceId,sourceName,poster,year,remarks,variants,selected}){
 const item={id,title,sourceId,sourceName,poster,year,remarks};
 if(variants){item.variants=variants.map(posterFields);item.selected=selected;}
 return item;
}
function homeEntries(){
 const entries=readCache(HOME_KEY,[]);
 return Array.isArray(entries)?entries.filter(c=>c&&Date.now()-c.time<retainFor&&Array.isArray(c.videos)&&Array.isArray(c.classes)):[];
}
function displayHome(cache,number,type){
 const videos=cache.videos.slice((number-1)*collectionPageSize,number*collectionPageSize);
 homeClasses=cache.classes;renderHomeCategories();
 $('resultsTitle').textContent=type?'分类片库':'默认站源片库';
 $('searchSummary').textContent=cache.sourceName+' · 第 '+number+' 页';
 showCollection(videos,type?'该站源未返回此分类的影片，可尝试具体类型':'该站源暂时没有影片');
 updateCollectionPagination(cache,number,videos.length);
}
async function loadHome(force=false) {
 if (!snapshot) return;
 const request=++homeRequestSeq, requestedPage=page, requestedType=homeTypeID;
 const defaultID=snapshot.state.sources.find(s=>s.enabled && s.default)?.id || '';
 homeSourceID=defaultID;homeInitialized=true;collectionMode='home';
 $('goHome').hidden=true;$('reloadHome').hidden=false;$('searchErrors').textContent='';
 $('resultsTitle').textContent='默认站源片库';
 $('searchSummary').textContent=defaultID?'正在读取 '+snapshot.state.sources.find(s=>s.id===defaultID).name+'…':'没有可用的默认站源';
 $('pagination').hidden=true;
 if (!defaultID) {homeCache=null;homeClasses=[];renderHomeCategories();const root=$('results');empty(root,'请先到资源站页面刷新清单并运行一键检测');root.querySelector('.empty').append(button('管理资源站',()=>navigate('/sources.html')));return;}
 const key=defaultID+'\u0000'+requestedType;
  const old=homeCache?.key===key?homeCache:homeEntries().find(c=>c.key===key);
  const ready=old&&(old.videos.length>=requestedPage*collectionPageSize||!old.hasMore);
  if(ready){
   homeCache=old;displayHome(old,requestedPage,requestedType);
   if(!force&&Date.now()-old.time<freshFor)return;
   $('searchSummary').textContent+=' · 正在后台更新';
  }
  const cache=old&&!force&&!ready?{...old,videos:[...old.videos]}:{key,videos:[],remotePage:0,hasMore:true,classes:[],sourceName:''};
  try {
   await fillCollectionPage(cache,requestedPage,async remotePage=>{
    const result=await api('home?'+new URLSearchParams({page:remotePage,typeId:requestedType}));
    if(result.source.id!==defaultID)throw new Error('默认站源已变化');
    return {videos:result.videos.map(posterFields),hasMore:result.hasMore,classes:remotePage===1?result.classes||[]:null,sourceName:result.source.name};
   });
   if(collectionMode!=='home'||request!==homeRequestSeq)return;
   homeCache=cache;cache.time=Date.now();
   if(cache.videos.length<=400)writeCache(HOME_KEY,[cache,...homeEntries().filter(c=>c.key!==key)].slice(0,6));
   displayHome(cache,requestedPage,requestedType);
  } catch(e) {
   if(collectionMode!=='home'||request!==homeRequestSeq)return;
   if(ready){$('searchSummary').textContent=old.sourceName+' · 更新失败，显示缓存';return;}
   const root=$('results');empty(root,'首页加载失败：'+e.message);root.querySelector('.empty').append(button('重试',()=>loadHome(true)));$('searchSummary').textContent='默认站源暂不可用';
  }
}
async function search() {
 if (!lastSearch) return;
 await act($('searchButton'),async()=>{
  const request=++searchRequestSeq, requestedPage=page, query={...lastSearch};
  collectionMode='search';if($('recentOverview'))$('recentOverview').hidden=true;$('homeCategories').hidden=true;$('goHome').hidden=false;$('reloadHome').hidden=true;$('pagination').hidden=true;
  $('searchSummary').textContent='正在搜索资源站…';$('resultsTitle').textContent='搜索“'+query.q+'”';
  $('searchErrors').textContent='';
  const key=query.sourceId+'\u0000'+query.q;
  if (!searchCache||searchCache.key!==key) searchCache={key,videos:[],remotePage:0,hasMore:true,errors:{}};
  const cache=searchCache;
  // long: 全源搜索走流式接口，每个源返回就立即追加渲染，不等所有源完成。
  if (!query.sourceId) {await streamSearch(request,requestedPage,query,cache);return;}
  const videos=await fillCollectionPage(cache,requestedPage,async remotePage=>{
   const result=await api('search?'+new URLSearchParams({...query,page:remotePage}));
   return {videos:result.videos,hasMore:Object.values(result.pages).some(n=>n>remotePage),errors:result.errors};
  });
  if(collectionMode!=='search'||request!==searchRequestSeq||cache!==searchCache)return;
  showCollection(videos,'没有找到剧集，可以换个剧名或资源站再试');
  $('searchSummary').textContent='本页 '+videos.length+' 条 · 已载入 '+cache.videos.length+' 条结果';
  const errors=Object.keys(cache.errors);
  $('searchErrors').textContent=errors.length?errors.length+' 个资源站未响应：'+errors.join('、'):'';
  updateCollectionPagination(cache,requestedPage,videos.length);
 });
}
// 同名结果按首次到达顺序占一个位置。站源与影片 ID 才是详情身份，年份、备注在选源时区分。
function searchTitleKey(title){return title.normalize('NFKC').replace(/\s+/g,'').toLowerCase();}
function mergeSearchVideos(groups,byTitle,videos){
 for(const video of videos){
  const key=searchTitleKey(video.title);
  const item=posterFields(video);
  let group=byTitle.get(key);
  if(!group){
   group={...item,variants:[],selected:0};groups.push(group);byTitle.set(key,group);
  }
  if(!group.variants.some(v=>v.sourceId===item.sourceId&&v.id===item.id))group.variants.push(item);
 }
}
async function readSearchPage(query,remotePage,onSource){
 const response=await fetch('/api/search/stream?'+new URLSearchParams({...query,page:remotePage}));
 if(!response.ok||!response.body){const result=await response.json().catch(()=>({}));throw new Error(result.error||'搜索失败，请稍后重试');}
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)throw new Error('搜索连接中断，请重试');
   buffer+=decoder.decode(value,{stream:true});
   let index;
   while((index=buffer.indexOf('\n\n'))>=0){
    const chunk=buffer.slice(0,index);buffer=buffer.slice(index+2);
    if(!chunk.startsWith('data: '))continue;
    const event=JSON.parse(chunk.slice(6));
    if(event.done){if(event.error)throw new Error(event.error);return event;}
    if(event.sourceId)onSource(event);
   }
  }
 }finally{await reader.cancel();}
}
async function streamSearch(request,requestedPage,query,cache) {
 const current=()=>collectionMode==='search'&&request===searchRequestSeq&&cache===searchCache;
 const start=(requestedPage-1)*collectionPageSize,end=start+collectionPageSize;
 const visible=()=>cache.videos.slice(start,end);
 const root=$('results');root.replaceChildren(...visible().map(renderPoster));
 const byTitle=new Map(cache.videos.map(v=>[searchTitleKey(v.title),v]));
 try{
  while(cache.hasMore&&(cache.pendingPage||cache.videos.length<end)){
   const remotePage=cache.remotePage+1;
   // 中断时下次重读本远端页，避免已收到 20 个片名却漏掉尚未返回的站源。
   cache.pendingPage=true;
   let checked=0,hasMore=false;
   const summary=await readSearchPage(query,remotePage,event=>{
    if(!current())return;
    checked++;
    if(event.error)cache.errors[event.sourceName]=event.error;
    else{
     delete cache.errors[event.sourceName];
     if(event.pageCount>remotePage)hasMore=true;
     mergeSearchVideos(cache.videos,byTitle,event.videos||[]);
     root.replaceChildren(...visible().map(renderPoster));
    }
    $('searchSummary').textContent='已检测 '+checked+' 个资源站 · 已聚合 '+cache.videos.length+' 个片名';
   });
   if(!current())return;
   cache.pendingPage=false;cache.remotePage=remotePage;cache.total=summary.total;
   cache.hasMore=remotePage<10000&&(hasMore||Object.values(summary.pages||{}).some(n=>n>remotePage));
  }
 }catch(error){
  if(!current())return;
  if(!root.children.length)empty(root,'搜索失败：'+error.message);
  $('searchSummary').textContent='搜索失败';updateCollectionPagination(cache,requestedPage,visible().length);throw error;
 }
 const items=visible();
 if(!items.length)empty(root,'没有找到剧集，可以换个剧名或资源站再试');
 const errors=Object.keys(cache.errors);
 $('searchErrors').textContent=errors.length?errors.length+' 个资源站未响应：'+errors.join('、'):'';
 $('searchSummary').textContent=cache.total?'已检测 '+cache.total+' 个资源站 · 已聚合 '+cache.videos.length+' 个片名':'没有已启用的资源站';
 updateCollectionPagination(cache,requestedPage,items.length);
}
if ($('goHome')) $('goHome').onclick=()=>{page=1;homeTypeID='';loadHome();};
if ($('reloadHome')) $('reloadHome').onclick=()=>act($('reloadHome'),async()=>{page=1;await loadHome(true);});
if ($('previousPage')) $('previousPage').onclick=()=>{if(page>1){page--;collectionMode==='home'?loadHome():search();}};
if ($('nextPage')) $('nextPage').onclick=()=>{page++;collectionMode==='home'?loadHome():search();};
// long: 菜单是独立 HTML，跨页用 sessionStorage 留一份上一页的数据快照；回到页面先即时渲染，再静默刷新。
const LAST_SNAPSHOT_KEY = 'shipin:lastView:2:'+currentPage;
const restoreSession=currentPage==='jobs'||currentPage==='follows';
function saveViewState() {
 try { if (snapshot&&restoreSession) sessionStorage.setItem(LAST_SNAPSHOT_KEY, JSON.stringify(snapshot)); } catch {}
 try {
   sessionStorage.setItem('shipin:view2:' + currentPage, JSON.stringify({
    page,lastSearch,collectionMode,homeTypeID,homeSourceID,scrollY:window.scrollY,
    searchCache:collectionMode==='search'&&searchCache?{...searchCache,videos:searchCache.videos.map(posterFields)}:undefined
  }));
 } catch {}
}
function restoreViewState() {
  if(restoreSession)try { const cached = JSON.parse(sessionStorage.getItem(LAST_SNAPSHOT_KEY) || 'null'); if (cached) snapshot = cached; } catch {}
  if(currentPage==='search'||currentPage==='sources'){
   const cached=readCache(CATALOG_KEY,null);
   if(cached&&Date.now()-cached.time<retainFor&&Array.isArray(cached.data?.state?.sources)){
    snapshot=cached.data;$('queueCount').textContent=snapshot.activeJobs||'';
   }
  }
 let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('shipin:view2:' + currentPage) || 'null'); } catch {}
 if (saved) {
  page = Number(saved.page) || 1;
  lastSearch = saved.lastSearch || undefined;
  collectionMode = saved.collectionMode === 'search' ? 'search' : 'home';
  homeTypeID = saved.homeTypeID || '';
  homeSourceID = saved.homeSourceID || '';
  searchCache = saved.searchCache || undefined;
 }
 if (snapshot) {
  if (currentPage === 'search') {
    const id=updateSources();
    if(collectionMode==='search'&&searchCache&&lastSearch)restoreSearchView();
    else {
     collectionMode='home';
     if(id!==homeSourceID){page=1;homeTypeID='';}
     if(id&&homeEntries().some(c=>c.key===id+'\u0000'+homeTypeID))loadHome();
    }
  } else {
   if (currentPage === 'settings' && !settingsLoaded) loadSettings();
   render();
  }
 }
  if(!snapshot&&currentPage==='search')collectionMode='home';
  if (saved && saved.scrollY) requestAnimationFrame(() => window.scrollTo(0, saved.scrollY));
}
function restoreSearchView() {
 $('keyword').value = lastSearch.q || '';
 $('searchSource').value = lastSearch.sourceId || '';
 // 旧版全源缓存为原始远端页，没有可靠的本地页与站源映射。
 if(!lastSearch.sourceId&&searchCache.videos.some(v=>!v.variants)){
  page=1;searchCache=null;search();return;
 }
 if($('recentOverview'))$('recentOverview').hidden=true;
 $('homeCategories').hidden = true; $('goHome').hidden = false; $('reloadHome').hidden = true;
 if(searchCache.pendingPage){search();return;}
 $('resultsTitle').textContent = '搜索“' + lastSearch.q + '”';
 const visible = searchCache.videos.slice((page - 1) * collectionPageSize, page * collectionPageSize);
 showCollection(visible, '没有找到剧集，可以换个剧名或资源站再试');
 $('searchSummary').textContent = '已载入 ' + searchCache.videos.length + ' 条结果';
 const errors = Object.keys(searchCache.errors || {});
 $('searchErrors').textContent = errors.length ? errors.length + ' 个资源站未响应：' + errors.join('、') : '';
 updateCollectionPagination(searchCache, page, visible.length);
}
let sourceSignature;
let sourceProgress = new Map(), sourceProgressVersion = 0, sourceCheckParallel = 6;
function sourceTimeText(value) {
 if(!value)return '';
 const d=new Date(value);if(Number.isNaN(d.getTime()))return '';
 const parts=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).formatToParts(d).reduce((all,p)=>(all[p.type]=p.value,all),{});
 return [parts.year+'-'+parts.month+'-'+parts.day,parts.hour+':'+parts.minute+':'+parts.second].join(' ');
}
function fallbackOrderFor(sources, configured) {
 const enabled = sources.filter(s => s.enabled);
 if (configured == null) return enabled.map(s => s.id);
 return configured.filter(id => enabled.some(s => s.id === id));
}
function sourceStepState(src, progress, key) {
  if(progress){
   const p=progress[key];
   if(p && p.status)return p.status;
   if(progress.stage==='queued')return 'waiting';
   if(progress.stage===key)return progress.state||'';
   if(progress.stage==='connectivity'&&progress.state==='ok'&&(key==='searchability'||key==='downloadability'))return 'waiting';
   if(progress.stage==='searchability'&&progress.state==='ok'&&key==='downloadability')return 'waiting';
   if(progress.stage==='connectivity'&&progress.state==='failed'&&key!=='connectivity')return 'skipped';
   if(progress.stage==='searchability'&&progress.state==='failed'&&key==='downloadability')return 'skipped';
   return '';
  }
  const step=src.probe && src.probe[key];
  if(step && step.status)return step.status;
  if(src.checkStatus==='ok')return key==='downloadability'&&!src.probe?.downloadability?.status?'':'ok';
  if(src.checkStatus==='unsearchable')return key==='connectivity'?'ok':key==='searchability'?'failed':'skipped';
  if(src.checkStatus==='undownloadable')return key==='downloadability'?'failed':'ok';
  if(src.checkStatus==='unreachable')return key==='connectivity'?'failed':'skipped';
  return '';
}
function sourceStepError(src, progress, key) {
  if(progress && progress[key] && progress[key].error)return progress[key].error;
  if(src.probe && src.probe[key] && src.probe[key].error)return src.probe[key].error;
  if(src.checkError && ((key==='connectivity'&&src.checkStatus==='unreachable')||(key==='searchability'&&src.checkStatus==='unsearchable')||(key==='downloadability'&&src.checkStatus==='undownloadable')))return src.checkError;
  return '';
}
function sourceResultBadge(name, state, error) {
 const labels={ok:'通过',failed:'失败',skipped:'未检测',running:'检测中…',waiting:'等待'};
 const badge=el('span',name+' '+(labels[state]||'未检测'),'source-result'+(state==='ok'?' good':state==='failed'?' bad':state==='running'||state==='waiting'?' active':''));
 if(error)badge.title=name+'：'+error;
 return badge;
}
function sourceProgressText(progress) {
  if(!progress)return '';
  if(progress.stage==='queued')return '排队中，等待并行检测';
  if(progress.stage==='connectivity')return progress.state==='running'?'第 1/3 步 · 正在检测连通性…':progress.state==='ok'?'第 1/3 步 · 连通性通过，准备检测可搜索性…':'第 1/3 步 · 连通性检测失败';
  if(progress.stage==='searchability')return progress.state==='running'?'第 2/3 步 · 正在检测可搜索性…':progress.state==='ok'?'第 2/3 步 · 可搜索性通过':'第 2/3 步 · 可搜索性检测失败';
  if(progress.stage==='downloadability')return progress.state==='running'?'第 3/3 步 · 正在检测可下载性…':progress.state==='ok'?'第 3/3 步 · 可下载性通过':'第 3/3 步 · 可下载性检测失败';
  if(progress.stage==='complete')return '检测完成：'+(progress.status==='ok'?'可用站源':progress.status==='unsearchable'?'不可搜索':progress.status==='undownloadable'?'不可下载':'连接失败');
  return '';
}
function probeStepBlock(title, step) {
 const block=el('section',undefined,'source-probe-step '+(step.status==='ok'?'good':step.status==='failed'?'bad':'skipped'));
 const top=el('div',undefined,'source-probe-step-head');
 top.append(el('h4',title),el('span',{ok:'通过',failed:'失败',skipped:'未检测',running:'检测中…'}[step.status]||'未检测','source-result '+(step.status==='ok'?'good':step.status==='failed'?'bad':'')));
 block.append(top);
 if(step.status==='skipped'){block.append(el('p','未执行：前置检测未通过，无需继续检测。','field-hint'));return block;}
 if(step.error)block.append(el('p','错误：'+step.error,'source-probe-error'));
 if(step.durationMs)block.append(el('p','耗时：'+step.durationMs+' ms','source-probe-meta'));
 const request=step.request;
 if(request){
  block.append(el('h5','请求入参'));
  const req=el('pre',undefined,'source-probe-code');
  req.textContent=request.method+' '+request.url+'\n'+JSON.stringify(request.params||{},null,2);
  block.append(req);
 }
 const response=step.response;
 block.append(el('h5','请求出参'));
 if(!response){block.append(el('p','无响应（请求未到达服务器或网络错误）','field-hint'));return block;}
 block.append(el('p','HTTP '+response.status+' · '+response.bytes.toLocaleString()+' 字节'+(response.truncated?' · 已截断，仅显示前 4096 字符':''),'source-probe-meta'));
 let body=response.body||'（空响应）';
 try{body=JSON.stringify(JSON.parse(body),null,2);}catch{}
 const out=el('pre',undefined,'source-probe-code');out.textContent=body;block.append(out);
 return block;
}
function openSourceProbeDialog(src) {
 const dialog=$('sourceProbeDialog');if(!dialog)return;
 $('sourceProbeTitle').textContent=src.name+' · 检测详情';
 const p=src.probe;
 $('sourceProbeMeta').textContent=p?('检测时间：'+(sourceTimeText(src.checkedAt)||sourceTimeText(p.checkedAt)||'未知')+' · 结果：'+(p.status==='ok'?'可用站源':p.status==='unsearchable'?'不可搜索':p.status==='undownloadable'?'不可下载':'连接失败')):'暂无检测记录';
 const body=$('sourceProbeBody');body.replaceChildren();
 if(!p){body.append(el('p','暂无检测请求与响应，请先点击“检测”。','field-hint'));dialog.showModal();return;}
 const summary=el('div',undefined,'source-probe-summary');
 summary.append(el('span','连通性：'+(({ok:'通过',failed:'失败',skipped:'未检测'})[p.connectivity?.status]||'未检测'),'source-result '+(p.connectivity?.status==='ok'?'good':p.connectivity?.status==='failed'?'bad':'')));
 summary.append(el('span','可搜索性：'+(({ok:'通过',failed:'失败',skipped:'未检测'})[p.searchability?.status]||'未检测'),'source-result '+(p.searchability?.status==='ok'?'good':p.searchability?.status==='failed'?'bad':'')));
 summary.append(el('span','可下载性：'+(({ok:'通过',failed:'失败',skipped:'未检测'})[p.downloadability?.status]||'未检测'),'source-result '+(p.downloadability?.status==='ok'?'good':p.downloadability?.status==='failed'?'bad':'')));
 if(p.error)summary.append(el('span','总错误：'+p.error,'source-probe-error'));
 body.append(summary);
 if(p.connectivity)body.append(probeStepBlock('① 连通性检测',p.connectivity));
 if(p.searchability)body.append(probeStepBlock('② 可搜索性检测',p.searchability));
 if(p.downloadability)body.append(probeStepBlock('③ 可下载性检测',p.downloadability));
 dialog.showModal();
}
function renderSources(){
 const root=$('sourceList'), sources=snapshot.state.sources;
 const signature=JSON.stringify([checkingSources,sourceProgressVersion,sources,snapshot.fallbackSources]);
 if(sourceSignature===signature)return;
 sourceSignature=signature;root.replaceChildren();
 if(!checkingSources){
   const available=sources.filter(s=>s.enabled).length, passed=sources.filter(s=>s.checkStatus==='ok'&&s.probe?.downloadability?.status==='ok').length, chosen=sources.find(s=>s.default);
  $('sourceSummary').textContent=sources.length?`${sources.length} 个站源 · ${passed} 个通过检测 · ${available} 个启用${chosen?' · 默认：'+chosen.name:''}`:'清单尚未导入';
 } else {
  const done=[...sourceProgress.values()].filter(p=>p.stage==='complete').length;
  const passed=[...sourceProgress.values()].filter(p=>p.status==='ok').length;
  $('sourceSummary').textContent=`并行检测 ${sourceCheckParallel} 路 · 已完成 ${done}/${sources.length} · 已通过 ${passed} 个`;
 }
 if(!sources.length){empty(root,'站源清单尚未导入，点击“刷新清单”重试');return;}
 const fallbackOrder=fallbackOrderFor(sources,snapshot.fallbackSources);
 sources.forEach(src=>{
  const progress=checkingSources?sourceProgress.get(src.id):null;
  const row=el('article',undefined,'source-row'+(src.enabled?'':' source-disabled')+(progress?' source-checking':''));row.dataset.sourceId=src.id;
  const main=el('div',undefined,'source-main'),title=el('div',undefined,'source-title');title.append(el('h3',src.name));
  main.append(title);
  const address=el('code',src.api,'source-address');address.title='真实 API 地址：'+src.api;main.append(address);
  const metrics=el('div',undefined,'source-metrics');
  metrics.append(sourceResultBadge('连通性',sourceStepState(src,progress,'connectivity'),sourceStepError(src,progress,'connectivity')));
  metrics.append(sourceResultBadge('可搜索性',sourceStepState(src,progress,'searchability'),sourceStepError(src,progress,'searchability')));
   metrics.append(sourceResultBadge('可下载性',sourceStepState(src,progress,'downloadability'),sourceStepError(src,progress,'downloadability')));
   const totalDuration=src.probe?((src.probe.connectivity?.durationMs||0)+(src.probe.searchability?.durationMs||0)+(src.probe.downloadability?.durationMs||0)):src.latencyMs;
  const latency=el('span',totalDuration?totalDuration+' ms':'—','source-latency');latency.title='最近一次检测耗时';
  const checked=el('span',src.checkedAt?'检测 '+sourceTimeText(src.checkedAt):'检测时间 —','source-checked-time');checked.title=src.checkedAt?'检测时间：'+sourceTimeText(src.checkedAt):'尚未检测';
  const fallbackIndex=fallbackOrder.indexOf(src.id),fallback=el('span',fallbackIndex>=0?'补集 #'+(fallbackIndex+1):'不参与补集','source-fallback');fallback.title=fallbackIndex>=0?'跨站补集优先级：第 '+(fallbackIndex+1)+' 位':'当前不参与跨站补集';
  metrics.append(latency,checked,fallback);
  const detail=button('详情',async()=>{openSourceProbeDialog(src);});detail.className='source-details-button';detail.disabled=!src.probe;detail.setAttribute('aria-label','查看 '+src.name+' 的检测请求入参和请求出参');detail.title=src.probe?'查看检测请求入参与请求出参':'暂无检测记录，请先检测';
  const toggle=iconButton('power',(src.enabled?'停用 ':'启用 ')+src.name,async()=>{try{await api('sources/'+encodeURIComponent(src.id),{enabled:!src.enabled});}finally{await refresh();}});toggle.classList.toggle('is-on',src.enabled);toggle.setAttribute('aria-pressed',String(src.enabled));
  const choose=iconButton('star',src.default?'当前默认站源':src.enabled?'设为默认站源：'+src.name:'请先启用 '+src.name,async()=>{await api('sources/'+encodeURIComponent(src.id)+'/default',{});await refresh();notice('默认站源已切换为 '+src.name);});
  choose.classList.toggle('is-default',src.default);choose.setAttribute('aria-pressed',String(src.default));choose.disabled=!src.enabled||src.default;
  const actions=el('div',undefined,'source-actions');actions.append(detail,choose,toggle);
  row.append(main,metrics,actions);
  if(progress){
   const wrap=el('div',undefined,'source-progress');wrap.setAttribute('role','status');
   wrap.append(el('span',sourceProgressText(progress),'source-progress-text'));
    const bar=document.createElement('progress');bar.max=3;bar.value={queued:0,connectivity:1,searchability:2,downloadability:3,complete:3}[progress.stage]||0;bar.setAttribute('aria-label','检测进度');wrap.append(bar);
   row.append(wrap);
  }
  root.append(row);
 });
}
function applySourceCheckEvent(event){
 if(event.stage==='start'){if(event.parallel)sourceCheckParallel=event.parallel;}
 else if(event.sourceId&&event.stage){
  let p=sourceProgress.get(event.sourceId)||{stage:'queued'};
  if(event.stage==='queued'){p.stage='queued';}
   else if(event.stage==='connectivity'||event.stage==='searchability'||event.stage==='downloadability'){
    p.stage=event.stage;p.state=event.state||'';if(event.step)p[event.stage]=event.step;
    if(event.stage==='connectivity'&&event.state==='ok'&&(!p.searchability||p.searchability.status==='skipped'))p.searchability={status:'waiting'};
    if(event.stage==='connectivity'&&event.state==='failed'){p.searchability={status:'skipped'};p.downloadability={status:'skipped'};}
    if(event.stage==='searchability'&&event.state==='ok'&&(!p.downloadability||p.downloadability.status==='skipped'))p.downloadability={status:'waiting'};
    if(event.stage==='searchability'&&event.state==='failed')p.downloadability={status:'skipped'};
  } else if(event.stage==='complete'){
   p.stage='complete';p.state='complete';p.status=event.status||event.state||'';p.probe=event.probe;p.error=event.error||'';
  }
  sourceProgress.set(event.sourceId,p);sourceProgressVersion++;
 }
 sourceSignature='';renderSources();
}
if ($('refreshSources')) {setButtonIcon($('refreshSources'),'refresh','刷新站源清单');$('refreshSources').onclick=()=>act($('refreshSources'),async()=>{await api('sources/refresh',{});await refresh();notice('站源清单已刷新');});}
if ($('checkSources')) {setButtonIcon($('checkSources'),'scan','检测站源可用性');$('checkSources').onclick=()=>act($('checkSources'),async()=>{
 checkingSources=true;sourceProgress=new Map(snapshot.state.sources.map(s=>[s.id,{stage:'queued'}]));sourceProgressVersion++;sourceSignature='';renderSources();
 try{
  const summary=await new Promise((resolve,reject)=>{
   fetch('/api/sources/check/stream').then(async response=>{
    if(!response.ok||!response.body){const result=await response.json().catch(()=>({}));throw new Error(result.error||'检测失败，请稍后重试');}
    const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
    for(;;){
     const {done,value}=await reader.read();
     if(done)break;
     buffer+=decoder.decode(value,{stream:true});
     let index;
     while((index=buffer.indexOf('\n\n'))>=0){
      const chunk=buffer.slice(0,index);buffer=buffer.slice(index+2);
      if(!chunk.startsWith('data: '))continue;
      const event=JSON.parse(chunk.slice(6));
      if(event.done){if(event.error)reject(new Error(event.error));else resolve(event.summary);return;}
      applySourceCheckEvent(event);
     }
    }
   }).catch(reject);
  });
  await refresh();
   notice(`检测完成：${summary.available} 个可用站源，停用 ${summary.disabled} 个${summary.defaultSource?' · 默认 '+summary.defaultSource:''}`);
 }finally{checkingSources=false;sourceProgress.clear();sourceProgressVersion++;sourceSignature='';if(snapshot)renderSources();}
});}
if($('sourceProbeClose'))$('sourceProbeClose').onclick=()=>$('sourceProbeDialog').close();
if($('sourceProbeDialog'))$('sourceProbeDialog').addEventListener('click',e=>{if(e.target===$('sourceProbeDialog'))$('sourceProbeDialog').close();});
if ($('checkFollows')) $('checkFollows').onclick=()=>act($('checkFollows'),async()=>{await api('follows/check',{});await refresh();notice('追更检查完成，个别站源失败可在对应剧目查看');});
if ($('scanEmby')) $('scanEmby').onclick=()=>act($('scanEmby'),async()=>{await api('emby/scan',{});await refresh();notice('已安排媒体库扫描，稍后查看扫描结果');});
window.addEventListener('pagehide', saveViewState);
document.addEventListener('DOMContentLoaded',()=>{
 try{restoreViewState();}finally{refresh();setInterval(refresh,4000);}
});
