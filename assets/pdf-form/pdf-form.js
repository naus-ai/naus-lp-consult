/*
 * 資料ページ(/crm-doc/・/partner-doc/)の「資料をPDFで保存する」
 * - リンクを押すと、会社名・氏名・メールアドレスの入力画面を開く。送信すると PDF の保存が始まり、
 *   入力した人には PDF と資料ページのリンクを書いた自動メールが届く
 * - 入力は Google Apps Script のウェブアプリに送る(管理シートの「資料ダウンロード」タブに記録し、自動メールを送る)。あわせて Netlify のフォーム(crm-doc-pdf)にも送る(CRM への登録と Slack の知らせのもと)
 * - パートナー向けの資料ページ(/partner-doc/)は、リンクに data-pdf-form="partner" を付けて使う。欄の名前・送り先のフォーム名・送信後のボタンが変わる(下の PROFILES)
 * - このファイルが読み込めないときは、リンクのとおり PDF がそのまま保存される
 * - 入力値は、予約画面と同じく、このタブ内の保存領域(sessionStorage の naus_lead)から読み書きする。URLや計測(dataLayer)には載せない
 * - 見た目は予約画面(/assets/booking/booking.css)の部品を使う
 */
(function(){
  // Apps Script のウェブアプリ(管理シートにつながっている「GA4の記録_自動更新」の pdf-form.gs)
  var ENDPOINT='https://script.google.com/macros/s/AKfycbwBjcxTahp18GmyxEK5jrPaErXRM2NXMgt44lYaL2pH-Zq04qjmx8vGm9_O80l9tYcjvg/exec';
  var STORE_KEY='naus_lead';
  var PRIVACY_URL='https://www.naus.co.jp/2';
  var BOOKING=/^https:\/\/calendar\.app\.google\//;
  // 受け取る側(Apps Script)と同じ条件
  var EMAIL_RE=/^[^\s@<>()"',;:\\]+@[^\s@<>()"',;:\\]+\.[^\s@<>()"',;:\\]{2,}$/;
  // ページごとの違い。リンクの data-pdf-form の値で選ぶ(無ければ crm = /crm-doc/ のこれまでの動き)
  // - formName: /api/form に送るフォーム名。sourceFields: 流入元の8項目と記号(doc_code)も送るか
  // - sendCode: Apps Script に URL の ?c= (会社ごとの記号)を送るか。パートナーのリンクには記号を付けない(2026-12-09 に決定)
  // - meeting: 送信後に出すボタン。無ければ /crm-doc/ と同じく予約画面(booking.js)を開くボタン
  var PROFILES={
    crm:{companyLabel:'会社名',nameLabel:'氏名',formName:'crm-doc-pdf',sourceFields:true,sendCode:true,pageType:'crm_doc'},
    partner:{companyLabel:'組織名',nameLabel:'お名前',formName:'partner-doc-pdf',sourceFields:false,sendCode:false,pageType:'partner_doc',
      meeting:{href:'/meeting/',label:'打ち合わせを予約する（45分・オンライン）'}},
    // 士業の事務所への営業の資料(/shigyo-app/符号/)。どの事務所のリンクかは、URLの4文字(deck_code)で送る
    shigyo:{companyLabel:'事務所名',nameLabel:'お名前',formName:'shigyo-app-pdf',sourceFields:false,sendCode:false,deckCode:true,pageType:'shigyo_app',lpType:'shigyo',
      title:'資料をダウンロードする',submitLabel:'送信してダウンロードする',bookingLabel:'無料相談を予約する（1時間・オンライン）'}
  };
  var ERR={required:'入力してください',invalid_email:'メールアドレスの形式をご確認ください'};

  var link=document.getElementById('pdf-download');
  if(!link||!window.fetch)return;
  var P=PROFILES[link.getAttribute('data-pdf-form')]||PROFILES.crm;
  var FIELDS=[
    {key:'company',label:P.companyLabel,type:'text',ac:'organization',max:100},
    {key:'name',label:P.nameLabel,type:'text',ac:'name',max:50},
    {key:'email',label:'メールアドレス',type:'email',ac:'email',max:254}
  ];
  var pdfHref=link.getAttribute('href');
  // 保存するときのファイル名(リンクの download の値。空ならPDFのファイル名のまま)
  var pdfName=link.getAttribute('download')||'';
  // 入力画面を開いただけで、GA4の自動計測が「PDFを保存した」(file_download)と数えないように、リンクの先を入力画面に変える
  link.setAttribute('href','#pdf-form');
  link.removeAttribute('download');
  link.setAttribute('aria-haspopup','dialog');

  var overlay,dialog,body,lastFocus=null,prevOverflow='',isOpen=false;

  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
  function clear(node){while(node.firstChild)node.removeChild(node.firstChild);}

  function readLead(){try{return JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')||{};}catch(e){return {};}}
  function writeLead(patch){
    try{
      var cur=readLead();
      for(var k in patch)cur[k]=patch[k];
      if(!cur.source)cur.source='consult';
      sessionStorage.setItem(STORE_KEY,JSON.stringify(cur));
    }catch(e){}
  }

  // 計測: GTMへ送るイベント(dataLayer)。個人情報(会社名・氏名・メール)は載せない
  function track(event,params){
    try{
      var d={event:event,lp_type:P.lpType||'consult',page_type:P.pageType};
      if(params)for(var k in params)d[k]=params[k];
      (window.dataLayer=window.dataLayer||[]).push(d);
    }catch(e){}
  }

  // URLの ?c= の値(会社ごとの記号)
  function companyCode(){
    var m=location.search.match(/[?&]c=([^&#]*)/);
    if(!m)return '';
    try{return decodeURIComponent(m[1].replace(/\+/g,' '));}catch(e){return m[1];}
  }
  // 全角の英数字・記号を半角に(メールアドレス用)
  function toHalf(v){return v.replace(/[！-～]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-0xFEE0);}).replace(/\s+/g,'');}

  // ---- 画面の骨組み ----
  function build(){
    overlay=el('div','bk-overlay');
    overlay.hidden=true;
    dialog=el('div','bk-dialog pf-dialog');
    dialog.setAttribute('role','dialog');
    dialog.setAttribute('aria-modal','true');
    dialog.setAttribute('aria-labelledby','pf-title');
    dialog.tabIndex=-1;
    var head=el('div','bk-head');
    var title=el('h2','bk-title',P.title||'資料をPDFで保存する');
    title.id='pf-title';
    var x=el('button','bk-close','×');
    x.type='button';
    x.setAttribute('aria-label','閉じる');
    x.addEventListener('click',close);
    head.appendChild(title);
    head.appendChild(x);
    body=el('div','bk-body');
    dialog.appendChild(head);
    dialog.appendChild(body);
    overlay.appendChild(dialog);
    overlay.addEventListener('click',function(e){if(e.target===overlay)close();});
    document.body.appendChild(overlay);
    document.addEventListener('keydown',onKey);
  }

  function onKey(e){
    if(!isOpen)return;
    if(e.key==='Escape'||e.key==='Esc'){e.preventDefault();close();return;}
    if(e.key==='Tab'){
      var f=Array.prototype.filter.call(dialog.querySelectorAll('button,a[href],input,textarea,select'),function(n){return !n.disabled&&n.offsetParent!==null&&n.tabIndex!==-1;});
      if(!f.length)return;
      var first=f[0],last=f[f.length-1],a=document.activeElement;
      if(e.shiftKey&&(a===first||a===dialog)){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&a===last){e.preventDefault();first.focus();}
    }
  }

  function open(){
    if(!overlay)build();
    renderForm();
    lastFocus=document.activeElement;
    prevOverflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    overlay.hidden=false;
    prefetchPdf();
    isOpen=true;
    dialog.focus();
    track('pdf_form_open');
  }
  function close(){
    if(!isOpen)return;
    isOpen=false;
    overlay.hidden=true;
    document.body.style.overflow=prevOverflow;
    // #pdf-form で開いた場合は、閉じたらURLから #pdf-form を外す(再読み込みで再び開かないように)
    if(location.hash==='#pdf-form'&&history.replaceState){
      try{history.replaceState(null,'',location.pathname+location.search);}catch(e){}
    }
    if(lastFocus&&lastFocus.focus)lastFocus.focus();
  }

  // ---- 入力画面 ----
  function renderForm(){
    clear(body);
    body.appendChild(el('p','bk-text',P.companyLabel+'・'+P.nameLabel+'・メールアドレスをご入力ください。送信するとPDFの保存が始まり、ご入力のメールアドレスにもPDFのリンクをお送りします。'));
    var form=el('form');
    form.noValidate=true;
    var lead=readLead();
    var inputs={};
    var box=el('div','bk-fields pf-fields');
    FIELDS.forEach(function(f){
      var wrap=el('div');
      var id='pf-f-'+f.key;
      var lab=el('label','bk-label',f.label);
      lab.setAttribute('for',id);
      lab.appendChild(el('em',null,'必須'));
      var inp=el('input','bk-input');
      inp.id=id;inp.name=f.key;inp.type=f.type;inp.autocomplete=f.ac;inp.required=true;inp.maxLength=f.max;
      inp.value=lead[f.key]||'';
      inp.addEventListener('input',function(){setErr(inp,'');});
      var err=el('p','bk-err');err.id=id+'-err';err.hidden=true;
      wrap.appendChild(lab);wrap.appendChild(inp);wrap.appendChild(err);
      box.appendChild(wrap);
      inputs[f.key]=inp;
    });
    // スパム対策の隠し欄(人には見えない)。ブラウザの自動入力が電話番号などを入れないように、name・id・ラベルを付けない。
    // 画面の外に置くだけだと Chrome などの自動入力が値を入れるので(2026-12-10)、display:none にして入力できない欄にする
    var hp=el('div','bk-hp');
    hp.setAttribute('aria-hidden','true');hp.style.display='none';
    var hpi=el('input');hpi.type='text';hpi.tabIndex=-1;hpi.autocomplete='off';
    hpi.setAttribute('data-1p-ignore','');hpi.setAttribute('data-lpignore','true');hpi.setAttribute('data-form-type','other');
    hp.appendChild(hpi);
    box.appendChild(hp);
    form.appendChild(box);

    var act=el('div','bk-actions');
    var go=el('button','bk-primary',P.submitLabel||'送信してPDFを保存する');
    go.type='submit';
    act.appendChild(go);
    form.appendChild(act);

    var pp=el('p','pf-privacy','ご入力いただいた個人情報は、資料のご提供と、本サービスに関するご連絡のためにのみ利用します。詳細は');
    var pl=el('a',null,'プライバシーポリシー');
    pl.href=PRIVACY_URL;pl.target='_blank';pl.rel='noopener';
    pp.appendChild(pl);
    pp.appendChild(document.createTextNode('をご確認ください。'));
    form.appendChild(pp);

    form.addEventListener('submit',function(e){e.preventDefault();submit(inputs,hpi);});
    body.appendChild(form);
    body.scrollTop=0;
  }

  function setErr(inp,code){
    var err=document.getElementById(inp.id+'-err');
    if(!err)return;
    err.textContent=code?(ERR[code]||ERR.required):'';
    err.hidden=!code;
    if(code){inp.setAttribute('aria-invalid','true');inp.setAttribute('aria-describedby',err.id);}
    else{inp.removeAttribute('aria-invalid');inp.removeAttribute('aria-describedby');}
  }

  function submit(inputs,hpi){
    var data={},first=null;
    FIELDS.forEach(function(f){
      var inp=inputs[f.key];
      var v=inp.value.trim();
      if(f.key==='email'){v=toHalf(v);inp.value=v;}
      data[f.key]=v;
      var c=!v?'required':(f.key==='email'&&!EMAIL_RE.test(v))?'invalid_email':'';
      setErr(inp,c);
      if(c&&!first)first=inp;
    });
    if(first){first.focus();return;}
    writeLead({company:data.company,name:data.name,email:data.email});
    var payload={company:data.company,name:data.name,email:data.email,hp:hpi.value,c:companyCode(),page:location.origin+location.pathname+location.search};
    if(!P.sendCode)delete payload.c;
    send(payload);
    sendForm(data,hpi.value);
    track('pdf_form_submit');
    download();
    renderDone();
  }

  // Apps Script に送る。返事は読まない(別のドメインなので読めない)。届かなくてもPDFは保存できる
  function send(payload){
    if(P.deckCode){payload.doc='shigyo_app';payload.kind=(pdfHref.match(/naus-(tax|sr|gy)\.pdf/)||['',''])[1];payload.deck_code=deckCode();}
    try{
      fetch(ENDPOINT,{method:'POST',mode:'no-cors',credentials:'omit',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(payload)}).catch(function(){});
    }catch(e){}
  }

  // ---- Netlify のフォーム(crm-doc-pdf)にも送る ----
  // 資料ページの隠しフォーム(form[name=crm-doc-pdf]。流入元の8項目は source-fields.js が入れる)の値と入力を、Netlify に送る(CRM と Slack の知らせのもとになる)。
  // 送り先は自前の受け口 /api/form（CRM・Slack への知らせと Netlify への記録を行う。迷惑判定で消えない）。上の Apps Script への送信とは別で、返事は読まず、失敗しても何も変えない(PDFの保存を止めない)
  var NF_SOURCE=['utm_source','utm_medium','utm_campaign','utm_content','utm_term','landing_page','referrer_host','doc_code'];
  // パートナー向け(partner-doc-pdf)は、form-name・入力3つ・bot-field だけを送る(流入元も記号も送らない)
  function formParams(data,hp,formEl){
    var p=new URLSearchParams();
    p.set('form-name',P.formName);
    p.set('bot-field',hp||'');
    p.set('company',data.company);
    p.set('name',data.name);
    p.set('email',data.email);
    // 士業の資料は、符号と、CRM のキャンペーン「士業向けの営業」の目印も送る(予約と同じ)
    if(P.deckCode){p.set('deck_code',deckCode());p.set('utm_campaign','shigyo_eigyo');}
    if(!P.sourceFields)return p;
    NF_SOURCE.forEach(function(k){
      var el=formEl&&formEl.elements?formEl.elements.namedItem(k):null;
      p.set(k,el&&typeof el.value==='string'?el.value:'');
    });
    // 記号は、記録に無ければ URL の ?c= を50文字まで
    if(!p.get('doc_code'))p.set('doc_code',companyCode().slice(0,50));
    return p;
  }
  function deckCode(){return (location.pathname.match(/^\/shigyo-app\/([a-z0-9]{4})(?:\/|$)/)||['',''])[1];}
  function sendForm(data,hp){
    try{
      fetch('/api/form',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:formParams(data,hp,document.querySelector('form[name="'+P.formName+'"]')),keepalive:true}).catch(function(){});
    }catch(e){}
  }
  // ---- /Netlify のフォーム ----

  // 士業の資料: 入力しているあいだに PDF をブラウザに読んでおき、送信したらすぐ保存できるようにする。
  // 保存は今までどおりリンクで行い、ブラウザに残った同じファイルが使われる(_headers の Cache-Control)。失敗しても何も変えない
  var prefetched=false;
  function prefetchPdf(){
    if(!P.deckCode||prefetched)return;
    prefetched=true;
    try{
      fetch(pdfHref).then(function(r){if(!r.ok)throw 0;return r.blob();}).catch(function(){prefetched=false;});
    }catch(e){prefetched=false;}
  }

  function download(){
    var a=document.createElement('a');
    a.href=pdfHref;
    a.setAttribute('download',pdfName);
    a.style.display='none';
    document.body.appendChild(a);
    a.click();
    setTimeout(function(){if(a.parentNode)a.parentNode.removeChild(a);},0);
  }

  // ---- 送信後 ----
  function renderDone(){
    clear(body);
    var box=el('div','bk-done');
    box.appendChild(el('span','bk-check','✓'));
    box.appendChild(el('h3','bk-done-title','PDFの保存を始めました'));
    box.appendChild(el('p','bk-text','ご入力いただいたメールアドレスにも、'+(P.deckCode?'PDF':'PDFと資料ページ')+'のリンクをお送りします。'));
    var again=el('a','pf-again','保存が始まらないときは、こちらから保存してください');
    again.href=pdfHref;
    again.setAttribute('download',pdfName);
    box.appendChild(again);

    var act=el('div','bk-actions');
    // 続けて無料相談を予約できるように、予約画面(booking.js)を開くボタンを出す
    var top=document.getElementById('cta-top');
    if(P.meeting){
      // パートナー向け: 打ち合わせの予約ページ(/meeting/)を別のタブで開く
      var m=el('a','bk-primary',P.meeting.label);
      m.href=P.meeting.href;m.target='_blank';m.rel='noopener';
      m.addEventListener('click',function(){track('cta_click',{cta_location:'pdf_form'});});
      act.appendChild(m);
    }else if(top&&(BOOKING.test(top.href)||top.getAttribute('href')==='#booking')&&window.nausBooking){
      var b=el('button','bk-primary',P.bookingLabel||'無料相談を予約する（30分・オンライン）');
      b.type='button';
      b.addEventListener('click',function(){
        var href=top.href;
        close();
        track('cta_click',{cta_location:'pdf_form'});
        window.nausBooking.open(href);
      });
      act.appendChild(b);
    }
    var c=el('button','bk-secondary','閉じる');
    c.type='button';
    c.addEventListener('click',close);
    act.appendChild(c);
    box.appendChild(act);
    body.appendChild(box);
    body.scrollTop=0;
  }

  link.addEventListener('click',function(e){
    if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    open();
  });
  // 新しいタブで開かれたなどで #pdf-form 付きのURLになったときも、入力画面を開く
  if(location.hash==='#pdf-form')open();
})();
