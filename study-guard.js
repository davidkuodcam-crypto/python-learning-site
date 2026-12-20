(()=>{
  const root=document.documentElement;
  function guard(){
    if(document.cookie.split(';').some(c=>c.trim()==='exam_lock=1')){
      root.hidden=true;
      location.replace('/exam.html');
    }else root.hidden=false;
  }
  guard();
  for(const name of ['pageshow','focus','storage','visibilitychange'])window.addEventListener(name,guard,true);
  window.addEventListener('pagehide',()=>{root.hidden=true});
  if(window.BroadcastChannel)new BroadcastChannel('exam-state').onmessage=guard;
})();
