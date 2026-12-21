'use strict';
const $=s=>document.getElementById(s),app=$('app'),letter='ABCD';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const channel=window.BroadcastChannel?new BroadcastChannel('exam-state'):null;
function broadcast(event){
 channel?.postMessage(event);
 try{localStorage.setItem('exam-event',event+'-'+Date.now())}catch{}
}
function sync(event){
 if(event==='logout'){stop();login();return}
 if(event==='login'||event==='start'||event==='end')location.reload()
}
if(channel)channel.onmessage=e=>sync(e.data);
else addEventListener('storage',e=>{if(e.key==='exam-event'&&e.newValue)sync(e.newValue.split('-')[0])});
addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
let me,paper,pos=0,timer,warning,saving=Promise.resolve(),ending=false;
function error(t){clearTimeout(warning);$('error').textContent=t;warning=setTimeout(()=>$('error').textContent='',7000)}
async function api(action,data={},keepalive=false){
 const r=await fetch('/api/main',{method:'POST',headers:{'Content-Type':'application/json','X-Exam':'1'},body:JSON.stringify({action,...data}),keepalive});
 const v=await r.json().catch(()=>({detail:'考試服務暫時無法連線'}));
 if(r.status===423){stop();location.reload();throw Error(v.detail)}
 if(!r.ok){if(r.status===401&&action!=='login'){stop();login()}throw Error(v.detail||'連線失敗，請重試')}
 return v
}
function run(fn){return async e=>{e?.preventDefault();const b=e?.currentTarget; if(b?.tagName==='BUTTON')b.disabled=true;
 try{error('');await fn(e)}catch(x){error(x.message)}finally{if(b)b.disabled=false}}}
function click(id,fn){$(id).onclick=run(fn)}
function show(html){
 app.innerHTML=html;
 for(const input of app.querySelectorAll('input[type=password]')){
  const label=input.closest('label');
  const name=label?.textContent.trim()||input.placeholder||'密碼';
  const box=document.createElement('div'),button=document.createElement('button');
  box.className='secret-field';
  if(label){
   input.id='secret-'+input.name;
   label.htmlFor=input.id;
   label.after(box);
  }else input.before(box);
  box.append(input,button);
  button.type='button';button.className='reveal';
  button.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
  function reveal(on){
   input.type=on?'text':'password';
   const title=(on?'隱藏':'顯示')+name;
   button.title=title;
   button.setAttribute('aria-label',title);
   button.setAttribute('aria-pressed',String(on));
  }
  reveal(false);
  button.onmousedown=e=>e.preventDefault();
  button.onclick=()=>reveal(input.type==='password');
 }
 scrollTo(0,0)
}
document.addEventListener('visibilitychange',()=>{
 if(document.hidden)app.querySelectorAll('.reveal[aria-pressed=true]').forEach(b=>b.click())
});
const field=(label,name,type='text',extra='')=>'<label>'+label+'<input required name="'+name+'" type="'+type+'" '+extra+'></label>';
function submitForm(fn){$('form').onsubmit=run(async e=>{let form=e.currentTarget,b=form.querySelector('button[type=submit]');if(b.disabled)return;b.disabled=true;try{await fn(Object.fromEntries(new FormData(form)))}finally{b.disabled=false}})}
function login(){
 me=null;document.cookie='exam_lock=;Max-Age=0;Path=/;Secure';$('user').textContent='';$('home').hidden=false;
 show('<div class="gate"><div class="intro"><small>PYTHON 3　 /　 FINAL EXAM</small><h1>Python 期末平時考</h1><p>AI 思維與程式設計　・　115 學年度第 1 學期</p><div class="grid"><div><b>50</b>隨機題目</div><div><b>2</b>每題分數</div><div><b>100</b>滿分</div></div><p class="muted">每次從 200 題中隨機抽題。交卷後立即查看解析，可再抽新卷，採計最高分。</p></div><section><h2>考試登入</h2><form id="form">'+field('學號或管理員帳號','uid','text','autocomplete="username" maxlength="32"')+field('密碼','password','password','autocomplete="current-password"')+'<button type=submit class="wide">登入 →</button></form><p class="muted" style="margin:16px 0 0">平時可自由練習。老師開啟正式考試後，將暫停練習並鎖定講義。忘記密碼請聯絡老師。</p></section></div>');
 submitForm(async d=>{me=await api('login',d);broadcast('login');await dashboard()})
}
function accountBar(){
 $('user').textContent=me.name+'　'+me.uid;
 return '<div class="row" style="margin-bottom:20px"><button id="pass" class="soft">修改密碼</button><button class="soft" id="out">登出</button></div>'
}
function bindBar(){click('pass',password);click('out',async()=>{await api('logout');broadcast('logout');login()})}
function password(){
 show(accountBar()+'<section style="max-width:490px;margin:auto"><h2>修改密碼</h2><p>至少 8 個字元，最多 72 個 UTF-8 位元組。</p><form id="form">'+field('目前密碼','password','password','autocomplete="current-password"')+field('新密碼','new','password','autocomplete="new-password" minlength="8"')+field('再次輸入新密碼','again','password','autocomplete="new-password"')+'<div class="row"><button type=submit>儲存新密碼</button><button type=button class="soft" id="back">返回</button></div></form></section>');
 bindBar();click('back',dashboard);
 submitForm(async d=>{if(d.new!==d.again)throw Error('兩次密碼輸入不同');me=await api('password',{password:d.password,new:d.new});await dashboard()})
}
async function dashboard(){
 $('home').hidden=me.uid!=='admin'&&me.enabled;$('user').textContent=me.name+'　'+me.uid;
 show(accountBar()+'<section id="panel">讀取中…</section><div id="records"></div>');bindBar();
 if(me.uid==='admin')return classroom();
 const d=me.drill;
 $('panel').outerHTML='<div id="panel" class="modes"><section class="study"><small>平時練習　／　僅自己可見</small><h2>練習最高分　'+(d.best??'—')+'</h2><p>已練習 '+d.count+' 次　・　平均 '+(d.count?(d.total/d.count).toFixed(1):'—')+' 分</p><p>'+(me.enabled?'正式考試期間暫停練習與查閱紀錄。':'每卷 50 題，可查閱講義，不列入正式成績。')+'</p><div class="row"><button id="drill">'+(d.active?'繼續練習':'開始隨機練習')+'</button><button class="soft" id="drillList">練習紀錄</button></div></section><section class="hero"><small>正式考試　／　'+(me.enabled?'已開放':'已關閉')+'</small><h2>正式最高分　'+(me.best??'—')+'</h2><p>已交卷 '+me.count+' 次</p><p>不限次數，每次隨機抽取 50 題，採計最高分。</p><p>'+(me.enabled?'請留在考試視窗，並在老師關閉前交卷。':'老師開啟後才能作答。')+'</p><div class="row"><button class="gold" id="start">'+(me.active?'繼續正式考試':'正式考試・隨機出題')+'</button><button class="soft" id="formalList">正式紀錄</button></div></section></div>';
 if(me.uid==='test')$('panel').insertAdjacentHTML('beforebegin','<p class="note">學生測試帳號・不列入全班統計。</p>');
 $('panel').insertAdjacentHTML('afterend','<button class="soft" id="refreshGate">更新考試狀態</button>');
 click('refreshGate',refreshGate);
 $('drill').disabled=$('drillList').disabled=$('formalList').disabled=me.enabled;
 $('start').disabled=!me.enabled;
 click('drillList',()=>historyList(me,true));click('formalList',()=>historyList(me));
 async function begin(drill){
  const progress=drill?me.drill:me;
  paper={...await api('start',{drill}),drill};
  if(!progress.active)broadcast('start');
  progress.active=paper.paper;pos=Math.max(0,paper.answers.indexOf(-1));
  $('home').hidden=!drill;draw();if(document.hidden)away()
 }
 click('start',()=>begin(false));click('drill',()=>begin(true));
 if(me.enabled&&me.active){$('out').hidden=true;$('records').textContent='請繼續原試卷。交卷或放棄後才能登出。'}
}
let checking=false;
async function refreshGate(){
 if(checking||!me||me.uid==='admin'||ending||(!paper&&!$('start')&&!$('bottom')))return;
 checking=true;
 const previous=me,current=paper;
 try{
  const next=await api('me');
  if(previous!==me||current!==paper||ending)return;
  if(next.enabled!==me.enabled||next.active!==me.active||next.drill.active!==me.drill.active){
   stop();me=next;await dashboard();
   broadcast('mode');if(current)error(current.drill?'練習已暫停，正式考試結束後可繼續。':'本次試卷已結束。')
  }
 }finally{checking=false}
}
setInterval(()=>{if(!document.hidden)run(refreshGate)()},20000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)run(refreshGate)()});
function table(labels,rows){return '<div class="wrap"><table><thead><tr>'+labels.map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>'}
async function classroom(){
 const {rows,practice,enabled}=await api('class'),done=rows.filter(u=>u.count);
 rows.sort((a,b)=>a.uid.localeCompare(b.uid,'zh-TW',{numeric:true}));
 const active=rows.filter(u=>u.active).length, attempts=Math.max(1,...rows.map(u=>u.scores.length));
 const columns=Array.from({length:attempts},(_,i)=>'第 '+(i+1)+' 次');
 $('panel').innerHTML='<small>CLASS REPORT　 /　 正式成績</small><div class="row"><h1>正式考試成績清冊</h1><button id="reload" class="soft">更新成績</button></div><p>共 '+rows.length+' 人　已交卷 '+done.length+' 人　未交卷 '+(rows.length-done.length)+' 人</p><details><summary>＋ 新增學生帳號</summary><form id="form">'+field('學號或帳號','uid','text','maxlength="32" pattern="[A-Za-z0-9_\\-]+"')+field('姓名','name','text','maxlength="50"')+'<p>使用班級預設密碼，登入後可自行修改。</p><button type=submit>建立帳號</button></form></details><input placeholder="搜尋姓名或學號" aria-label="搜尋姓名或學號" id="search"><div id="roster"></div>';
 $('panel').insertAdjacentHTML('afterbegin','<div class="row control"><div><small>考試控制</small><h2>'+(enabled?'已開放考試':'考試已關閉')+'</h2><span>'+(enabled?'作答中 '+active+' 人，關閉前請提醒學生交卷。':'開啟後，學生只能進行正式考試。')+'</span></div><button id="toggle" class="'+(enabled?'danger':'gold')+'">'+(enabled?'關閉正式考試':'開啟正式考試')+'</button></div>');
 click('toggle',async()=>{
  if(enabled){
   const latest=await api('class');
   if(!confirm('目前有 '+latest.rows.filter(u=>u.active).length+' 位學生作答中（不含測試帳號）。關閉後所有未交卷試卷將立即結束、不計分，且無法繼續。確定關閉考試？'))return
  }
  await api(enabled?'close':'open');await dashboard()
 });
 $('roster').insertAdjacentHTML('beforebegin','<p class="muted">依每人交卷順序列分，未交卷以「—」表示。點選學號與姓名可查看每份試卷。</p>');
 if(practice){
  $('panel').insertAdjacentHTML('beforeend','<div class="note row"><span>測試學生（test）・不列入全班統計</span><button type="button" class="soft" id="practice">查看正式試卷</button></div>');
  click('practice',()=>historyList(practice))
 }
 click('reload',dashboard);submitForm(async d=>{await api('create',d);await dashboard();$('search').value=d.uid;$('search').oninput()});
 $('search').oninput=()=>{let shown=rows.filter(u=>(u.uid+u.name).includes($('search').value.trim()));
 $('roster').innerHTML=table(['學號與姓名',...columns,'最高分'],shown.map((u,i)=>'<tr><td><button class="soft" id="r'+i+'">'+esc(u.uid)+'　'+esc(u.name)+'</button>'+(u.active&&enabled?' <small>作答中</small>':'')+'</td>'+columns.map((_,j)=>'<td>'+(u.scores[j]??'—')+'</td>').join('')+'<td><b>'+(u.best??'—')+'</b></td></tr>'));
 shown.forEach((u,i)=>click('r'+i,()=>historyList(u)))};
 $('search').oninput()
}
async function historyList(u,drill=false){
 const {rows}=await api('history',{uid:u.uid,drill});
 if(!$('records'))return;
 $('records').innerHTML='<section><h2>'+esc(u.name)+(drill?' 的平時練習':' 的正式考試')+'紀錄</h2>'+(rows.length?table(['開始時間（臺灣）','狀態','得分','離開次數','結果'],rows.map((p,i)=>'<tr><td>'+new Date(p.start*1000).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+'</td><td>'+({submitted:'已交卷',active:'作答中',abandoned:'已放棄',closed:'老師關閉・不計分'})[p.state]+'</td><td>'+(p.score??'—')+'</td><td>'+p.exits+'</td><td><button id="h'+i+'">查看</button></td></tr>')):'尚無試卷紀錄。')+'</section>';
 rows.forEach((p,i)=>click('h'+i,async()=>{if(p.state==='active'&&me.uid!=='admin')return $(drill?'drill':'start').click();review(await api('review',{uid:u.uid,paper:p.paper,drill}),u,drill)}));
 $('records').scrollIntoView()
}
function question(q,i,a,k){
 let [title,...code]=q.title.split('\n');
 return '<small>QUESTION　 /　'+(i+1)+' OF 50</small><h2 style="margin-top:10px;white-space:pre-wrap">'+esc(title)+'</h2>'+(code.length?'<pre>'+esc(code.join('\n'))+'</pre>':'')+
 q.options.map((o,j)=>{const tag=paper?'button':'div';return '<'+tag+' class="opt '+(k?.correct===j?'good':a===j?(k?'bad':'picked'):'')+'" data-j="'+j+'" '+(paper?'aria-pressed="'+(a===j)+'"':'')+'><b>'+letter[j]+'</b><span>'+esc(o)+'</span></'+tag+'>'}).join('')
}
function draw(){
 const n=paper.answers.filter(x=>x>=0).length;
 show('<div class="row"><b>'+(paper.drill?'平時練習 · 不計分':'正式考試')+'</b>'+(paper.drill?'<button id="pause" class="soft">暫停練習</button>':'')+'<b>已答 '+n+' / 50　・　剩餘 '+(50-n)+' 題</b><span id="saved" class="muted"></span><button id="end">交卷</button></div><progress value="'+n+'" max="50"></progress><article>'+question(paper.questions[pos],pos,paper.answers[pos])+'<div class="row"><button id="prev" class="soft">← 上一題</button><button id="next">'+(pos===49?'確認交卷':'下一題 →')+'</button></div></article><section><h2>答題卡</h2><div class="map">'+paper.answers.map((a,i)=>'<button class="'+(a<0?'soft ':'')+(pos===i?' here':'')+'" id="q'+i+'">'+(i+1)+'</button>').join('')+'</div></section>');
 if(paper.drill)click('pause',async()=>{clearTimeout(timer);await saving;await api('save',payload());stop();await dashboard()});
 document.querySelectorAll('.opt').forEach(b=>b.onclick=()=>{if(ending)return;paper.answers[pos]=+b.dataset.j;draw();$('saved').textContent='等待儲存…';clearTimeout(timer);timer=setTimeout(save,1400)});
 paper.answers.forEach((_,i)=>click('q'+i,()=>{pos=i;draw()}));
 $('prev').disabled=!pos;click('prev',()=>{pos--;draw()});click('next',()=>{if(pos===49)return finish();pos++;draw()});click('end',()=>finish())
}
function payload(){return {drill:paper.drill,paper:paper.paper,answers:[...paper.answers],exits:paper.exits}}
function save(){
 if(!paper||ending)return;
 const data=payload();
 saving=saving.then(()=>api('save',data,true)).then(()=>{if($('saved')&&paper&&String(paper.answers)===String(data.answers))$('saved').textContent='已自動儲存'}).catch(()=>error('暫存失敗，請確認網路並留在此頁。'))
}
function stop(){
 clearTimeout(timer);paper=null;ending=false;$('leave').close();document.body.classList.remove('lock');$('home').hidden=me?.uid!=='admin'&&me?.enabled
}
async function finish(drop=false){
 if(!paper||ending)return;
 ending=true;
 try{
 const blank=paper.answers.filter(x=>x<0).length;
 if(!drop&&!confirm((blank?'尚有 '+blank+' 題未答，未答不計分。':'已完成 50 題。')+'確定交卷？交卷後不能重答。'))return;
 clearTimeout(timer);app.inert=true;await saving;
 const p=await api(drop?'abandon':'submit',payload());
 const drill=paper.drill,progress=drill?me.drill:me;stop();broadcast('end');progress.active='';
 if(drop)return await dashboard();
 progress.best=Math.max(progress.best??0,p.score);progress.count++;if(drill)progress.total+=p.score;review(p,me,drill)
 }catch(e){$('leave').close();document.body.classList.remove('lock');throw e}
 finally{ending=false;app.inert=false}
}
function away(){
 if(!paper||paper.drill||ending||$('leave').open)return;
 paper.exits++;document.body.classList.add('lock');$('leave').showModal();clearTimeout(timer);save()
}
$('leave').oncancel=e=>e.preventDefault();
click('stay',()=>{$('leave').close();document.body.classList.remove('lock')});click('quit',()=>finish(true));
window.addEventListener('blur',away);document.addEventListener('visibilitychange',()=>{if(document.hidden)away()});
window.addEventListener('beforeunload',e=>{if(paper&&!ending){e.preventDefault();e.returnValue=true}});
function review(p,u,drill=false){
 show('<section class="hero"><small>'+(drill?'平時練習':'正式考試')+'　·　'+esc(u.name)+'　 /　 '+esc(u.uid)+'</small><h1>'+(p.score==null?(p.state==='active'?'作答中':p.state==='closed'?'老師關閉・不計分':'已放棄'):p.score+' 分　・　答對 '+p.score/2+' / 50 題')+'</h1><p>離開視窗 '+p.exits+' 次　・　試卷 '+p.paper.slice(0,8)+'</p><button class="gold" id="back">返回'+(me.uid==='admin'?'成績管理':'考試首頁')+'</button></section>'+
 p.questions.map((q,i)=>{let k=p.key?.[i],a=p.answers[i];return '<article>'+question(q,i,a,k)+'<div class="note"><b>作答 '+(letter[a]??'未答')+(k?'　正解 '+letter[k.correct]+'　'+(a===k.correct?'✓ 2 分':'0 分'):'')+'</b>'+(k?'<p>'+esc(k.why)+'</p>':'')+'</div></article>'}).join('')+'<button id="bottom">返回</button>');
 click('back',async()=>{await dashboard();if(me.uid==='admin')await historyList(u)});click('bottom',()=>$('back').click())
}
run(async()=>{try{me=await api('me');await dashboard()}catch(e){if(!me&&!e.message.includes('重新登入')){show('<section>暫時無法確認登入狀態，請重新整理。</section>');throw e}}})()
