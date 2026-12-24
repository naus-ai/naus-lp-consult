// 資料の計測：開いた回数・見ていた時間・ページごとの秒数・最後に見ていたページ。
// 送るのは符号（4文字）と数字だけ。Cookie などには何も残さない。URL に ?test=1 を付けると記録しない
(function(){
  var ENDPOINT='https://script.google.com/macros/s/AKfycbxL4HrauP6c4dbuciX8O2iYx9FhBvtIOrtzU6AN0JuctBv6erxLU3-iHpnPpvIWjkUQ/exec'; // 記録先（Apps Script のウェブアプリのURL）。空のあいだは送らない
  var list=document.querySelector('[data-slides]');
  if(!list)return;
  var slides=[].slice.call(list.children),code=list.getAttribute('data-code');
  var IDLE=120000,TICK=500; // 2分なにも操作がなければ、席を外したとみなして数えない
  var ms=slides.map(function(){return 0;}),total=0,cur=0,max=0,pdf=0,book=0,sentAt=0,dirty=false;
  var lastTick=Date.now(),lastMove=Date.now(),sent50=false,sentEnd=false;
  var id=Date.now().toString(36)+Math.random().toString(36).slice(2,10);
  function track(event,params){
    try{
      var d={event:event,lp_type:'shigyo',page_type:'shigyo_app'};
      if(params)for(var k in params)d[k]=params[k];
      (window.dataLayer=window.dataLayer||[]).push(d);
    }catch(e){}
  }
  // 画面のまん中にあるページ（0＝資料の外）
  function current(){
    var y=window.innerHeight/2;
    for(var i=0;i<slides.length;i++){
      var r=slides[i].getBoundingClientRect();
      if(r.top-12<=y&&r.bottom+12>=y)return i+1;
    }
    return 0;
  }
  function tick(){
    var now=Date.now(),dt=Math.min(now-lastTick,TICK*4);lastTick=now;
    if(document.visibilityState!=='visible'||now-lastMove>IDLE)return;
    var p=current();
    total+=dt;dirty=true;
    if(p){
      ms[p-1]+=dt;cur=p;
      if(p>max)max=p;
      if(!sent50&&p>=slides.length/2){sent50=true;track('viewer_50percent');}
      if(!sentEnd&&p===slides.length){sentEnd=true;track('viewer_complete');}
    }
    // 3秒見たら1回目を送り、そのあとは15秒ごと。離れるときにも送る
    if(total>=3000&&now-sentAt>=15000)send();
  }
  function send(){
    if(!dirty||total<1000||!ENDPOINT||/[?&]test=1(&|$)/.test(location.search))return;
    dirty=false;sentAt=Date.now();
    var body=JSON.stringify({v:1,id:id,code:code,total:Math.round(total/1000),pages:ms.map(function(x){return Math.round(x/1000);}),last:cur,max:max,pdf:pdf,book:book,sp:window.innerWidth<=640?1:0});
    try{
      if(navigator.sendBeacon&&navigator.sendBeacon(ENDPOINT,body))return;
      fetch(ENDPOINT,{method:'POST',mode:'no-cors',keepalive:true,body:body}).catch(function(){});
    }catch(e){}
  }
  ['scroll','mousemove','keydown','touchstart','click'].forEach(function(n){
    window.addEventListener(n,function(){lastMove=Date.now();},{passive:true});
  });
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('a');
    if(!a)return;
    if(a.hasAttribute('download')){pdf=1;dirty=true;send();}
    else if(a.getAttribute('href')==='#booking'){book=1;dirty=true;send();}
  },true);
  document.addEventListener('visibilitychange',function(){
    if(document.visibilityState==='hidden')send();
    else{lastTick=lastMove=Date.now();}
  });
  window.addEventListener('pagehide',send);
  // 予約画面の準備ができる前に予約ボタンを押した人には、準備ができたところで開く
  window.addEventListener('load',function(){
    var b=document.querySelector('a[href="#booking"]');
    if(location.hash==='#booking'&&b&&!document.querySelector('.bk-overlay'))b.click();
  });
  track('viewer_open',{page_count:slides.length});
  setInterval(tick,TICK);
})();
