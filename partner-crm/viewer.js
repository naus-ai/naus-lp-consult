// 読み進みの計測（このページ専用）: 表示／資料の50%／最後のページの下端まで表示。GTMへ送る。個人情報は載せない
(function(){
  function track(event,params){
    try{
      var d={event:event,lp_type:'consult',page_type:'partner_crm'};
      if(params)for(var k in params)d[k]=params[k];
      (window.dataLayer=window.dataLayer||[]).push(d);
    }catch(e){}
  }
  var list=document.querySelector('[data-viewer]');
  if(!list)return;
  var sent50=false,sentEnd=false;
  track('viewer_open',{page_count:list.children.length});
  function onRead(){
    var r=list.getBoundingClientRect();
    if(r.height<=0)return;
    if(!sent50&&(window.innerHeight-r.top)/r.height>=0.5){sent50=true;track('viewer_50percent');}
    var last=list.lastElementChild;
    if(!sentEnd&&last&&last.getBoundingClientRect().bottom<=window.innerHeight){sentEnd=true;track('viewer_complete');}
    if(sent50&&sentEnd)window.removeEventListener('scroll',onRead);
  }
  window.addEventListener('scroll',onRead,{passive:true});
})();
