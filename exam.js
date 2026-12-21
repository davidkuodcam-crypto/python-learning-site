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
 show('<div class="gate"><div class="intro"><small>PYTHON 3　 /　 FINAL EXAM</small><h1>Python 期末平時考</h1><p>AI 思維與程式設計　・　115 學年度第 1 學期</p><div class="grid"><div><b>50</b>隨機題目</div><div><b>2</b>每題分數</div><div><b>100</b>滿分</div></div><p class="muted">每次從 200 題中隨機抽題。交卷後立即查看解析，可再抽新卷，採計最高分。</p></div><section><h2>考試登入</h2><form id="form">'+field('學號或管理員帳號','uid','text','autocomplete="username" maxlength="32"')+field('密碼','password','password','autocomplete="current-password"')+'<button type=submit class="wide">登入 →</button></form><p class="muted" style="margin:16px 0 0">學生登入後，講義與練習題庫會鎖定至登出。學生可直接開始考試，需要時可自行修改密碼。忘記密碼請聯絡老師。</p></section></div>');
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
 $('home').hidden=me.uid!=='admin';$('user').textContent=me.name+'　'+me.uid;
 show(accountBar()+'<section id="panel">讀取中…</section><div id="records"></div>');bindBar();
 if(me.uid==='admin')return classroom();
 $('panel').className='hero';
 if(me.uid==='test')$('panel').insertAdjacentHTML('beforebegin','<p class="note">學生測試帳號・試卷會保留，成績不列入全班統計。</p>');
 $('panel').innerHTML='<small>MY EXAM　 /　 個人成績</small><h1>最高分　'+(me.best??'尚未交卷')+'</h1><p>已交卷 '+me.count+' 次　・　不限次數，保留最高分</p><p>每卷 50 題，不重複抽取同一組題目。考試時請留在本視窗，切換視窗會留下紀錄。</p><button class="gold" id="start">'+(me.active?'繼續未完成試卷':'隨機出題 →')+'</button>';
 $('start').insertAdjacentHTML('beforebegin','<p id="notice" role="status"></p>');
 $('start').disabled=!me.enabled;
 if(!me.enabled){
  $('notice').textContent='考試尚未開放或已結束。老師開啟後即可抽題。';
  $('start').textContent='考試已關閉';
  $('start').insertAdjacentHTML('afterend',' <button class="soft" id="refreshGate">更新考試狀態</button>');
  click('refreshGate',refreshGate)
 }
 click('start',async()=>{paper=await api('start');if(!me.active)broadcast('start');me.active=paper.paper;pos=Math.max(0,paper.answers.indexOf(-1));$('home').hidden=true;draw();if(document.hidden)away()});
 if(me.enabled&&me.active){$('out').hidden=true;$('records').textContent='請繼續原試卷。交卷或放棄後才能登出及查看歷次答案。'}else if(!paper)await historyList(me)
}
let checking=false;
async function refreshGate(){
 if(checking||!me||me.uid==='admin'||ending||(!paper&&!$('start')))return;
 checking=true;
 const previous=me,current=paper;
 try{
  const next=await api('me');
  if(previous!==me||current!==paper||ending)return;
  if(next.enabled!==me.enabled||next.active!==me.active){
   stop();me=next;await dashboard();
   if(current)error('本次試卷已結束，請查看試卷紀錄。')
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
 $('panel').innerHTML='<small>CLASS REPORT　 /　 全班成績</small><div class="row"><h1>全班成績清冊</h1><button id="reload" class="soft">更新成績</button></div><p>共 '+rows.length+' 人　已交卷 '+done.length+' 人　未交卷 '+(rows.length-done.length)+' 人</p><details><summary>＋ 新增學生帳號</summary><form id="form">'+field('學號或帳號','uid','text','maxlength="32" pattern="[A-Za-z0-9_\\-]+"')+field('姓名','name','text','maxlength="50"')+'<p>使用班級預設密碼，登入後可自行修改。</p><button type=submit>建立帳號</button></form></details><input placeholder="搜尋姓名或學號" aria-label="搜尋姓名或學號" id="search"><div id="roster"></div>';
 $('panel').insertAdjacentHTML('afterbegin','<div class="row control"><div><small>考試控制</small><h2>'+(enabled?'已開放考試':'考試已關閉')+'</h2><span>'+(enabled?'作答中 '+active+' 人，關閉前請提醒學生交卷。':'開啟後，學生才能隨機出題與交卷。')+'</span></div><button id="toggle" class="'+(enabled?'danger':'gold')+'">'+(enabled?'關閉考試':'開啟考試')+'</button></div>');
 click('toggle',async()=>{
  if(enabled){
   const latest=await api('class');
   if(!confirm('目前有 '+latest.rows.filter(u=>u.active).length+' 位學生作答中（不含測試帳號）。關閉後所有未交卷試卷將立即結束、不計分，且無法繼續。確定關閉考試？'))return
  }
  await api(enabled?'close':'open');await dashboard()
 });
 $('roster').insertAdjacentHTML('beforebegin','<p class="muted">依每人交卷順序列分，未交卷以「—」表示。點選學號與姓名可查看每份試卷。</p>');
 if(practice){
  $('panel').insertAdjacentHTML('beforeend','<div class="note row"><span>測試學生（test）・不列入全班統計</span><button type="button" class="soft" id="practice">查看測試試卷</button></div>');
  click('practice',()=>historyList(practice))
 }
 click('reload',dashboard);submitForm(async d=>{await api('create',d);await dashboard();$('search').value=d.uid;$('search').oninput()});
 $('search').oninput=()=>{let shown=rows.filter(u=>(u.uid+u.name).includes($('search').value.trim()));
 $('roster').innerHTML=table(['學號與姓名',...columns,'最高分'],shown.map((u,i)=>'<tr><td><button class="soft" id="r'+i+'">'+esc(u.uid)+'　'+esc(u.name)+'</button>'+(u.active&&enabled?' <small>作答中</small>':'')+'</td>'+columns.map((_,j)=>'<td>'+(u.scores[j]??'—')+'</td>').join('')+'<td><b>'+(u.best??'—')+'</b></td></tr>'));
 shown.forEach((u,i)=>click('r'+i,()=>historyList(u)))};
 $('search').oninput()
}
async function historyList(u){
 const {rows}=await api('history',{uid:u.uid});
 if(!$('records'))return;
 $('records').innerHTML='<section><h2>'+esc(u.name)+' 的試卷紀錄</h2>'+(rows.length?table(['開始時間（臺灣）','狀態','得分','離開次數','結果'],rows.map((p,i)=>'<tr><td>'+new Date(p.start*1000).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+'</td><td>'+({submitted:'已交卷',active:'作答中',abandoned:'已放棄',closed:'老師關閉・不計分'})[p.state]+'</td><td>'+(p.score??'—')+'</td><td>'+p.exits+'</td><td><button id="h'+i+'">查看</button></td></tr>')):'尚無試卷紀錄。')+'</section>';
 rows.forEach((p,i)=>click('h'+i,async()=>{if(p.state==='active'&&me.uid!=='admin')return $('start').click();review(await api('review',{uid:u.uid,paper:p.paper}),u)}));
 if(me.uid==='admin')$('records').scrollIntoView()
}
function question(q,i,a,k){
 let [title,...code]=q.title.split('\n');
 return '<small>QUESTION　 /　'+(i+1)+' OF 50</small><h2 style="margin-top:10px;white-space:pre-wrap">'+esc(title)+'</h2>'+(code.length?'<pre>'+esc(code.join('\n'))+'</pre>':'')+
 q.options.map((o,j)=>{const tag=paper?'button':'div';return '<'+tag+' class="opt '+(k?.correct===j?'good':a===j?(k?'bad':'picked'):'')+'" data-j="'+j+'" '+(paper?'aria-pressed="'+(a===j)+'"':'')+'><b>'+letter[j]+'</b><span>'+esc(o)+'</span></'+tag+'>'}).join('')
}
function draw(){
 const n=paper.answers.filter(x=>x>=0).length;
 show('<div class="row"><b>已答 '+n+' / 50　・　剩餘 '+(50-n)+' 題</b><span id="saved" class="muted"></span><button id="end">交卷</button></div><progress value="'+n+'" max="50"></progress><article>'+question(paper.questions[pos],pos,paper.answers[pos])+'<div class="row"><button id="prev" class="soft">← 上一題</button><button id="next">'+(pos===49?'確認交卷':'下一題 →')+'</button></div></article><section><h2>答題卡</h2><div class="map">'+paper.answers.map((a,i)=>'<button class="'+(a<0?'soft ':'')+(pos===i?' here':'')+'" id="q'+i+'">'+(i+1)+'</button>').join('')+'</div></section>');
 document.querySelectorAll('.opt').forEach(b=>b.onclick=()=>{if(ending)return;paper.answers[pos]=+b.dataset.j;draw();$('saved').textContent='等待儲存…';clearTimeout(timer);timer=setTimeout(save,1400)});
 paper.answers.forEach((_,i)=>click('q'+i,()=>{pos=i;draw()}));
 $('prev').disabled=!pos;click('prev',()=>{pos--;draw()});click('next',()=>{if(pos===49)return finish();pos++;draw()});click('end',()=>finish())
}
function payload(){return {paper:paper.paper,answers:[...paper.answers],exits:paper.exits}}
function save(){
 if(!paper||ending)return;
 const data=payload();
 saving=saving.then(()=>api('save',data,true)).then(()=>{if($('saved')&&paper&&String(paper.answers)===String(data.answers))$('saved').textContent='已自動儲存'}).catch(()=>error('暫存失敗，請確認網路並留在此頁。'))
}
function stop(){
 clearTimeout(timer);paper=null;ending=false;$('leave').close();document.body.classList.remove('lock');$('home').hidden=me?.uid!=='admin'
}
async function finish(drop=false){
 if(!paper||ending)return;
 ending=true;
 try{
 const blank=paper.answers.filter(x=>x<0).length;
 if(!drop&&!confirm((blank?'尚有 '+blank+' 題未答，未答不計分。':'已完成 50 題。')+'確定交卷？交卷後不能重答。'))return;
 clearTimeout(timer);app.inert=true;await saving;
 const p=await api(drop?'abandon':'submit',payload());
 stop();broadcast('end');me.active='';
 if(drop)return await dashboard();
 me.best=Math.max(me.best??0,p.score);me.count++;review(p,me)
 }catch(e){$('leave').close();document.body.classList.remove('lock');throw e}
 finally{ending=false;app.inert=false}
}
function away(){
 if(!paper||ending||$('leave').open)return;
 paper.exits++;document.body.classList.add('lock');$('leave').showModal();clearTimeout(timer);save()
}
$('leave').oncancel=e=>e.preventDefault();
click('stay',()=>{$('leave').close();document.body.classList.remove('lock')});click('quit',()=>finish(true));
window.addEventListener('blur',away);document.addEventListener('visibilitychange',()=>{if(document.hidden)away()});
window.addEventListener('beforeunload',e=>{if(paper&&!ending){e.preventDefault();e.returnValue=true}});
function review(p,u){
 show('<section class="hero"><small>'+esc(u.name)+'　 /　 '+esc(u.uid)+'</small><h1>'+(p.score==null?(p.state==='active'?'作答中':p.state==='closed'?'老師關閉・不計分':'已放棄'):p.score+' 分　・　答對 '+p.score/2+' / 50 題')+'</h1><p>離開視窗 '+p.exits+' 次　・　試卷 '+p.paper.slice(0,8)+'</p><button class="gold" id="back">返回'+(me.uid==='admin'?'成績管理':'考試首頁')+'</button></section>'+
 p.questions.map((q,i)=>{let k=p.key?.[i],a=p.answers[i];return '<article>'+question(q,i,a,k)+'<div class="note"><b>作答 '+(letter[a]??'未答')+(k?'　正解 '+letter[k.correct]+'　'+(a===k.correct?'✓ 2 分':'0 分'):'')+'</b>'+(k?'<p>'+esc(k.why)+'</p>':'')+'</div></article>'}).join('')+'<button id="bottom">返回</button>');
 click('back',async()=>{await dashboard();if(me.uid==='admin')await historyList(u)});click('bottom',()=>$('back').click())
}
run(async()=>{try{me=await api('me');await dashboard()}catch(e){if(!me&&!e.message.includes('重新登入')){show('<section>暫時無法確認登入狀態，請重新整理。</section>');throw e}}})()
