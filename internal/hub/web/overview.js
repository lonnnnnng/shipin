'use strict';

function overviewTime(value) {
 const date = new Date(value);
 return date.getFullYear() > 1 ? date.toLocaleString('zh-CN', {hour12:false}) : '未记录';
}

// 按入队去重规则关联任务：同站、同片、同季、同集即可，切换线路不丢进度。
function followProgress(f, completed) {
 const episodes = f.video.lines?.find(line => line.id === f.lineId)?.episodes || [];
 const names = new Map(episodes.map(ep => [ep.key,ep.name]));
 const known = new Set([...(f.known || []), ...names.keys()]);
 let latest;
 for (const ep of episodes) if (!latest || ep.number >= latest.number) latest = ep;
 const missing = [...known].filter(key => !completed.has(key));
 const unavailable = missing.filter(key => !names.has(key)).length;
 const labels = missing.filter(key => names.has(key)).map(key => names.get(key));
 if (unavailable) labels.push(`${unavailable} 集已不在线路中`);
 return {latest:latest?.name || '未知', total:known.size, downloaded:known.size - missing.length, missing:missing.length, labels};
}

function renderFollows() {
 const root = $('followList'), {jobs,follows} = snapshot.state;
 if (!follows?.length) {empty(root,'还没有追更，打开剧集详情后选择“加入追更”');return;}
 const completed = new Map();
 const group = (source,id,season) => JSON.stringify([source,id,season]);
 for (const j of jobs || []) {
  if (j.status !== 'completed') continue;
  const key = group(j.sourceId,j.videoId,j.season);
  if (!completed.has(key)) completed.set(key,new Set());
  completed.get(key).add(j.episode.key);
 }
 // 四秒轮询时保持展开的缺失集清单和键盘焦点。
 const previous = new Map([...root.querySelectorAll('.follow-row')].map(row => [row.dataset.id,row]));
 follows.forEach((f,index) => {
  const v = f.video, progress = followProgress(f,completed.get(group(v.sourceId,v.id,f.season)) || new Set());
  const signature = JSON.stringify([v.title,v.sourceName,v.sourceId,v.id,f.lineId,f.season,f.enabled,f.autoDownload,f.lastError,f.lastCheck,f.lastUpdate,f.newCount,progress]);
  const old = previous.get(f.id);
  if (old?.signature === signature && root.children[index] === old) return;
  const row = el('article',undefined,'follow-row'), main = el('div',undefined,'follow-main');
  row.dataset.id = f.id;
  row.signature = signature;
  main.append(el('h3',v.title),el('p',`${v.sourceName} / 第 ${f.season} 季 / 累计发现 ${f.newCount} 集更新`));
  const stats = el('div',undefined,'follow-stats');
  stats.append(el('strong','最新集：'+progress.latest),el('span',`已下载 ${progress.downloaded} / ${progress.total} 集`));
  if (progress.missing) {
   const list = el('details');
   list.open = !!old?.querySelector('details[open]');
   list.append(el('summary',`缺失 ${progress.missing} 集`),el('p',progress.labels.join('、')));
   stats.append(list);
  } else stats.append(el('span',progress.total ? '已下齐' : '暂无分集'));
  main.append(stats,el('p',`更新时间：${overviewTime(f.lastUpdate)} / 上次检查：${overviewTime(f.lastCheck)}`));
  if (f.lastError) main.append(el('p',f.lastError,'error-text'));
  const actions = el('div',undefined,'actions');
  const action = (name,cmd) => actions.append(button(name,async()=>{
   if (cmd === 'remove' && !confirm('移除此剧的追更？下载任务和文件会保留。')) return;
   await api('follows/'+encodeURIComponent(f.id)+'/'+cmd,{});
   await refresh();
  }));
  actions.append(button('查看分集',()=>openDetail({sourceId:v.sourceId,id:v.id,season:f.season,lineId:f.lineId})));
  action(f.autoDownload?'自动下载：开':'自动下载：关','auto');
  action(f.enabled?'暂停追更':'恢复追更','toggle');
  action('移除','remove');
  row.append(main,el('span',f.enabled?'追更中':'已暂停','badge'),actions);
  if (root.children[index]) root.children[index].replaceWith(row); else root.append(row);
 });
 while (root.children.length > follows.length) root.lastElementChild.remove();
}

document.addEventListener('DOMContentLoaded',()=>{
 const root = $('recentOverview');
 if (!root) return;
 let loading = false, last;
 async function loadOverview() {
  if (loading || document.hidden || collectionMode !== 'home') return;
  loading = true;
  try {
   const data = await api('overview');
   const signature = JSON.stringify(data);
   if (signature !== last) {
    const panels = [];
    for (const [key,title,href,placeholder] of [
     ['downloads','最近下载','/jobs.html','暂无已完成下载'],
     ['follows','最近追更','/follows.html','暂无追更'],
     ['updates','近期更新','/follows.html','暂无新集记录']
    ]) {
     const panel = el('section'), heading = el('h3'), link = el('a',title+' ›');
     link.href = href;
     heading.append(link);
     panel.append(heading);
     if (!data[key].length) panel.append(el('p',placeholder));
     for (const item of data[key]) {
      const entry = button('',()=>openDetail(item));
      const detail = [item.title,`第 ${item.season} 季`,item.episode,overviewTime(item.at)].filter(Boolean).join(' / ');
      entry.title = detail;
      entry.setAttribute('aria-label',detail);
      entry.append(el('span',item.title),el('small',item.episode || `第 ${item.season} 季`));
      panel.append(entry);
     }
     panels.push(panel);
    }
    root.replaceChildren(...panels);
    last = signature;
   }
   root.hidden = collectionMode !== 'home';
  } catch { /* 首页概览不可用时不干扰站源片库。 */ }
  finally { loading = false; }
 }
 loadOverview();
 $('reloadHome')?.addEventListener('click', loadOverview);
 $('goHome')?.addEventListener('click', loadOverview);
 document.addEventListener('visibilitychange', loadOverview);
 setInterval(loadOverview,30000);
});
