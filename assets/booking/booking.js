/*
 * 無料相談の予約画面(全ページ共通)。お打ち合わせのページ(/meeting/)でも、同じ画面を45分の枠で使う
 * - ページ内の外部予約リンク(calendar.app.google)と、href="#booking" のリンクを押すと、この予約画面を開く
 *   (外部予約リンクは残してあるので、このファイルが読み込めない場合は従来どおり外部の予約ページが開く)
 * - 空き枠は /api/booking/slots、予約は /api/booking/create(Netlify Functions)を使う
 * - 予約APIが使えないときは、押されたリンクの外部予約ページを案内する。外部予約ページが無いとき(#booking のリンクなど)は、メールでの連絡を案内する
 * 入力値は、このタブ内の保存領域(sessionStorage の naus_lead)から読み書きする。URLには載せない
 */
(function(){
  var API_SLOTS='/api/booking/slots';
  var API_CREATE='/api/booking/create';
  var EARLIEST_COUNT=3; // 上部「最短の候補」に出す件数
  var STORE_KEY='naus_lead';
  var EXTERNAL=/^https:\/\/calendar\.app\.google\//;
  var CONTACT_MAIL='info@naus.co.jp'; // 外部予約ページが無いときに案内する連絡先
  // 予約画面が使えないときに案内する外部予約ページ。同じサイトの中のURL(#booking など)は外部ページではないので使わない
  function externalHref(f){
    if(!f)return '';
    try{var u=new URL(f,location.href);return /^https?:$/.test(u.protocol)&&u.origin!==location.origin?u.href:'';}catch(e){return '';}
  }
  // お打ち合わせの予約ページ(/meeting/)。45分の枠で、予定の題・欄の名前が無料相談と違う
  var IS_MEETING=/^\/meeting(\/|$)/.test(location.pathname);
  // 士業の事務所への営業: 資料ページ(/shigyo-app/ 以下)と予約ページ(/shigyo-yoyaku/)。1時間の枠。士業 LP(/shigyo/)とは別の種類
  var IS_SHIGYO_APP=/^\/shigyo-(app|yoyaku)(\/|$)/.test(location.pathname);
  var SOURCE=IS_MEETING?'meeting':IS_SHIGYO_APP?'shigyo_app':location.pathname.indexOf('/shigyo')===0?'shigyo':'consult';
  if(IS_MEETING)API_SLOTS+='?kind=meeting'; // 空き枠は、お打ち合わせの長さ・受付時間で出す
  if(IS_SHIGYO_APP)API_SLOTS+='?kind=shigyo_app';
  // フォーム営業用の資料ページ(/shigyo/material/)。計測のpage_typeで区別するだけで、予約の内容は他のページと同じ
  var IS_MATERIAL=/^\/shigyo\/material\/?$/.test(location.pathname);
  // CRM構築LP(/crm/ 以下)。予約の内容は通常LPと同じ(source は consult)で、計測の lp_type だけ crm にして区別する
  var IS_CRM=/^\/crm\//.test(location.pathname);
  // セミナー参加者向けの予約ページ(/crm/seminar/)。予約の内容は /crm/ と同じで、予定の説明欄の末尾に目印が付く(文言は受付処理側で決める)
  var IS_CRM_SEMINAR=/^\/crm\/seminar(\/|$)/.test(location.pathname);
  // /crm/ 以下と /crm-doc/ の予約は、先の日付まで選べる(日数は受付処理側の DAYS_AHEAD_VARIANTS で決める。予定の題と同じ目印)
  if(IS_CRM||/^\/crm-doc(\/|$)/.test(location.pathname))API_SLOTS+='?variant=crm_doc';
  // 予約画面の見出し。お打ち合わせのページは専用、CRM構築LP(/crm/ 以下)だけ「無料診断」
  var TITLE_TEXT=IS_MEETING?'お打ち合わせ(45分・オンライン)のご予約':IS_SHIGYO_APP?'無料相談(1時間・オンライン)のご予約':IS_CRM?'無料診断(30分・オンライン)のご予約':'無料相談(30分・オンライン)のご予約';
  var COMPANY_LABEL=IS_MEETING?'組織名':SOURCE==='shigyo'||IS_SHIGYO_APP?'事務所名':'会社名';
  var MESSAGE_LABEL=IS_MEETING?'お打ち合わせで話したいこと':'相談したい内容';
  // 日時を選ぶ画面の上に出す「無料相談の内容」。営業資料ページ(/crm-doc/)・お打ち合わせのページには出さない
  var CONSULT_ITEMS=(/^\/crm-doc\/?$/.test(location.pathname)||IS_CRM||IS_MEETING||IS_SHIGYO_APP)?null:[
    SOURCE==='shigyo'?'・今の事務所の仕事の流れを伺い、業務の棚卸しの進め方をご相談。（AI活用の土台になる大切な工程です）':'・今の仕事の流れを伺い、業務の棚卸しの進め方をご相談。（AI活用の土台になる大切な工程です）',
    '・AIに任せられそうな作業の見立て。',
    '・実際のAI活用に向けた、弊社の関わり方と支援内容のご説明。',
    '・具体的な費用感をご案内。'
  ];
  var WD=['日','月','火','水','木','金','土'];
  var NARROW=window.matchMedia('(max-width:640px)'); // 週表示のマス: 640px以下は○×、それより広いと時刻
  var JST=9*60*60*1000;
  var DAY=24*60*60*1000;

  var FIELDS=[
    {key:'name',label:'氏名',type:'text',ac:'name'},
    {key:'company',label:COMPANY_LABEL,type:'text',ac:'organization'},
    {key:'email',label:'メールアドレス',type:'email',ac:'email'},
    {key:'phone',label:'電話番号',type:'tel',ac:'tel'}
  ];

  // 予約画面を1つ作る。mount を渡すとページの中に埋め込み(問い合わせ後のページ用)、渡さなければモーダル
  function createUI(mount){
  var INLINE=!!mount;
  var IDP=INLINE?'bki-':'bk-'; // 入力欄などのidの頭。モーダルと埋め込みが同じページにあっても重ならないように分ける
  var st={open:false,fallback:'',slots:[],mock:false,selected:null,from:'',weekStart:0,day:'',editing:false,notice:'',sending:false};
  var overlay,dialog,body,lastFocus=null,prevOverflow='';

  // ---- 日付の表示(利用者の端末の時刻設定に関係なく、日本時間で表示する) ----
  function jst(ms){var d=new Date(ms+JST);return {y:d.getUTCFullYear(),m:d.getUTCMonth()+1,d:d.getUTCDate(),w:d.getUTCDay(),h:d.getUTCHours(),mi:d.getUTCMinutes()};}
  function pad(n){return (n<10?'0':'')+n;}
  function hm(ms){var p=jst(ms);return p.h+':'+pad(p.mi);}
  function md(ms){var p=jst(ms);return p.m+'/'+p.d+'('+WD[p.w]+')';}
  function dayKey(ms){var p=jst(ms);return p.y+'-'+pad(p.m)+'-'+pad(p.d);}
  function midnight(ms){var p=jst(ms);return Date.UTC(p.y,p.m-1,p.d)-JST;}
  function monday(ms){var m=midnight(ms);var w=jst(m).w;return m-((w+6)%7)*DAY;}
  function slotLabel(s){return md(s.start)+' '+hm(s.start)+'〜'+hm(s.end);}

  // ---- 入力値の保存 ----
  function readLead(){try{return JSON.parse(sessionStorage.getItem(STORE_KEY)||'null')||{};}catch(e){return {};}}
  function writeLead(patch){
    try{
      var cur=readLead();
      for(var k in patch)cur[k]=patch[k];
      if(!cur.source)cur.source=SOURCE;
      sessionStorage.setItem(STORE_KEY,JSON.stringify(cur));
    }catch(e){}
  }

  // ---- 流入元(UTM など) ----
  // assets/source-fields/source-fields.js がこのブラウザの localStorage に30日間覚えた8項目(utm 5つ・landing_page・referrer_host・doc_code)を、予約と一緒に送る。
  // 保存先は商品(ページのまとまり)ごと: /shigyo/ 以下は naus_source_shigyo、/crm/ 以下と /crm-doc/ は naus_source_crm、/meeting/ は naus_source_meeting、それ以外は naus_source_consult(source-fields.js と同じ決まり。読み込みの順が決まらないため、関数は共有せず両方に書く)
  // 読むだけで、書き換え・消去はしない(保存の決まりは source-fields.js のとおり。30日を過ぎたものは無いものとして扱う)。古い naus_source は読まない
  function sourceKey(p){
    return /^\/shigyo(\/|$)/.test(p)?'naus_source_shigyo':/^\/(crm|crm-doc)(\/|$)/.test(p)?'naus_source_crm':/^\/meeting(\/|$)/.test(p)?'naus_source_meeting':/^\/shigyo-(app|yoyaku)(\/|$)/.test(p)?'naus_source_shigyo_app':'naus_source_consult';
  }
  var SOURCE_STORE=sourceKey(location.pathname);
  var SOURCE_TTL=30*DAY;
  var SOURCE_FIELDS=['utm_source','utm_medium','utm_campaign','utm_content','utm_term','landing_page','referrer_host','doc_code'];
  function readSource(){
    try{
      var o=JSON.parse(localStorage.getItem(SOURCE_STORE)||'null');
      if(!o||typeof o.t!=='number'||!o.d||Date.now()-o.t>SOURCE_TTL)return {};
      return o.d;
    }catch(e){return {};}
  }

  // 士業の資料リンクの符号(4文字)。資料ページならパス(/shigyo-app/k7mq/)、予約ページなら ?d=k7mq から読む。無ければ空
  function deckCode(){
    var m=/^\/shigyo-app\/([a-z0-9]{4})(\/|$)/i.exec(location.pathname)||/[?&]d=([a-z0-9]{4})(&|$)/i.exec(location.search);
    return m?m[1].toLowerCase():'';
  }

  // 計測: GTMへ送るイベント(dataLayer)。個人情報(氏名・メール・電話・会社名・相談内容)は載せない
  function track(event,params){
    try{
      var p=location.pathname;
      var d={event:event,lp_type:IS_CRM?'crm':SOURCE,
        page_type:IS_MEETING?'meeting':IS_SHIGYO_APP?(/^\/shigyo-app/.test(p)?'shigyo_app':'shigyo_yoyaku'):/\/crm\/seminar/.test(p)?'crm_seminar':/\/crm-doc/.test(p)?'crm_doc':/\/shigyo\/material/.test(p)?'form_sales':/contact-thanks/.test(p)?'contact_thanks':/\/thanks/.test(p)?'thanks':/\/document/.test(p)?'document':'lp'};
      if(st.mock)d.is_mock=true;
      if(params)for(var k in params)d[k]=params[k];
      (window.dataLayer=window.dataLayer||[]).push(d);
    }catch(e){}
  }

  function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;}
  function clear(node){while(node.firstChild)node.removeChild(node.firstChild);}

  // ---- 画面の骨組み ----
  function build(){
    if(INLINE){
      // ページ埋め込み: 枠・見出し・本文だけ(閉じるボタン・背景の暗転なし)
      // 埋め込み場所に data-booking-labelledby(ページの見出しのid)があれば、枠の見出しは出さず、ページの見出しを枠の名前にする(お打ち合わせのページ)
      var pageTitle=mount.getAttribute('data-booking-labelledby');
      pageTitle=pageTitle&&document.getElementById(pageTitle)?pageTitle:'';
      dialog=el('section','bk-inline');
      dialog.setAttribute('aria-labelledby',pageTitle||IDP+'title');
      body=el('div','bk-body');
      if(!pageTitle){
        var ih=el('div','bk-head');
        var it=el('h2','bk-title',TITLE_TEXT);
        it.id=IDP+'title';
        ih.appendChild(it);
        dialog.appendChild(ih);
      }
      dialog.appendChild(body);
      mount.appendChild(dialog);
      NARROW.addEventListener&&NARROW.addEventListener('change',function(){if(st.open&&!st.selected&&st.slots.length)renderSelect();});
      return;
    }
    overlay=el('div','bk-overlay');
    overlay.hidden=true;
    dialog=el('div','bk-dialog');
    dialog.setAttribute('role','dialog');
    dialog.setAttribute('aria-modal','true');
    dialog.setAttribute('aria-labelledby',IDP+'title');
    dialog.tabIndex=-1;
    var head=el('div','bk-head');
    var title=el('h2','bk-title',TITLE_TEXT);
    title.id=IDP+'title';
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
    overlay.addEventListener('click',function(e){if(e.target===overlay&&!st.sending)close();});
    document.body.appendChild(overlay);
    document.addEventListener('keydown',onKey);
    NARROW.addEventListener&&NARROW.addEventListener('change',function(){if(st.open&&!st.selected&&st.slots.length)renderSelect();});
  }

  function onKey(e){
    if(!st.open)return;
    if(e.key==='Escape'||e.key==='Esc'){if(!st.sending){e.preventDefault();close();}return;}
    if(e.key==='Tab'){
      var f=Array.prototype.filter.call(dialog.querySelectorAll('button,a[href],input,textarea,select'),function(n){return !n.disabled&&n.offsetParent!==null&&n.tabIndex!==-1;});
      if(!f.length)return;
      var first=f[0],last=f[f.length-1],a=document.activeElement;
      if(e.shiftKey&&(a===first||a===dialog)){e.preventDefault();last.focus();}
      else if(!e.shiftKey&&a===last){e.preventDefault();first.focus();}
    }
  }

  function open(fallback,source){
    if(!overlay)build();
    st.fallback=externalHref(fallback);
    st.selected=null;st.from='';st.editing=false;st.notice='';st.sending=false;
    lastFocus=document.activeElement;
    prevOverflow=document.body.style.overflow;
    document.body.style.overflow='hidden';
    overlay.hidden=false;
    st.open=true;
    dialog.focus();
    track('booking_ui_open',{open_source:source==='hash'?'hash':'click'});
    loadSlots();
  }
  // ページ埋め込み: 読み込み時にそのまま表示する
  function startInline(fallback){
    if(!dialog)build();
    st.fallback=externalHref(fallback);
    st.open=true;
    track('booking_ui_open',{open_source:'inline'});
    loadSlots();
  }
  // 画面が切り替わったら先頭に戻す(埋め込みは、枠の上端が画面外なら枠の先頭までスクロール)
  function toTop(){
    if(!INLINE){body.scrollTop=0;return;}
    if(dialog.getBoundingClientRect().top<0)dialog.scrollIntoView({block:'start'});
  }
  function close(){
    if(INLINE)return;
    if(!st.open||st.sending)return; // 予約の送信中は閉じない(結果を必ず表示する)
    st.open=false;
    overlay.hidden=true;
    document.body.style.overflow=prevOverflow;
    // #booking で開いた場合は、閉じたらURLから #booking を外す(再読み込みで再び開かないように)
    if(location.hash==='#booking'&&history.replaceState){
      try{history.replaceState(null,'',location.pathname+location.search);}catch(e){}
    }
    if(lastFocus&&lastFocus.focus)lastFocus.focus();
  }

  // ---- 空き枠の取得 ----
  function loadSlots(){
    clear(body);
    body.appendChild(el('p','bk-status','空き状況を確認しています…'));
    fetch(API_SLOTS,{headers:{'Accept':'application/json'},cache:'no-store'})
      .then(function(r){if(!r.ok)throw new Error(String(r.status));return r.json();})
      .then(function(data){
        if(!st.open)return;
        st.mock=!!data.mock;
        st.slots=(data.slots||[]).map(function(s){return {start:Date.parse(s.start),end:Date.parse(s.end),iso:s.start};});
        if(!st.slots.length){renderEmpty();return;}
        var w=monday(st.slots[0].start);
        st.weekStart=w;
        st.day=dayKey(st.slots[0].start);
        renderSelect();
      })
      .catch(function(){if(st.open)renderFallback('slots_unavailable');});
  }

  function mockBanner(){
    if(st.mock)body.appendChild(el('p','bk-mock','テスト表示: 仮の空き枠です。予約しても実際のカレンダーには登録されません。'));
  }
  function noticeBox(){
    if(st.notice){body.appendChild(el('p','bk-notice',st.notice));st.notice='';}
  }

  // 外部予約ページが無いとき: メールでの連絡を案内するボタン
  function mailButton(){
    var a=el('a','bk-primary','メールで問い合わせる');
    a.href='mailto:'+CONTACT_MAIL;
    return a;
  }
  // 予約APIが使えないとき: 押されたリンクの外部予約ページを案内する(無ければメール)
  function renderFallback(reason){
    track('booking_error',{error_type:reason||'unavailable'});
    clear(body);
    var box=el('div','bk-done');
    if(!st.fallback){
      box.appendChild(el('p','bk-text','現在、この画面から予約を受け付けられません。お手数ですが、メール('+CONTACT_MAIL+')でご希望の日時をお知らせください。'));
      box.appendChild(mailButton());
      body.appendChild(box);
      return;
    }
    box.appendChild(el('p','bk-text','現在、この画面から予約を受け付けられません。お手数ですが、下のボタンから予約ページを開いてお申し込みください。'));
    var a=el('a','bk-primary','予約ページを開く');
    a.href=st.fallback;
    a.target='_blank';
    a.rel='noopener';
    box.appendChild(a);
    body.appendChild(box);
  }
  function renderEmpty(){
    track('booking_error',{error_type:'no_slots'});
    clear(body);
    mockBanner();
    var box=el('div','bk-done');
    if(!st.fallback){
      box.appendChild(el('p','bk-text','現在、ご予約いただける日時がありません。お手数ですが、メール('+CONTACT_MAIL+')でご希望の日時をお知らせください。'));
      box.appendChild(mailButton());
      body.appendChild(box);
      return;
    }
    box.appendChild(el('p','bk-text','現在、ご予約いただける日時がありません。お手数ですが、下のボタンから予約ページをご確認ください。'));
    var a=el('a','bk-primary','予約ページを開く');
    a.href=st.fallback;
    a.target='_blank';
    a.rel='noopener';
    box.appendChild(a);
    body.appendChild(box);
  }

  // ---- 日時を選ぶ ----
  function pick(slot,from){
    track('slot_select',{slot_source:from,calendar_view:'week'});
    st.selected=slot;
    st.from=from;
    renderConfirm();
  }

  // keep=true(週の切り替え): 画面内のスクロール位置をそのまま保つ(週ボタンが画面上で動かないように)
  function renderSelect(keep){
    var y=body.scrollTop;
    clear(body);
    mockBanner();
    noticeBox();
    // 無料相談の内容
    if(CONSULT_ITEMS){
      var sec0=el('section','bk-sec');
      sec0.appendChild(el('h3','bk-sec-title','無料相談の内容'));
      var ul=el('ul','bk-list');
      CONSULT_ITEMS.forEach(function(t){ul.appendChild(el('li',null,t));});
      sec0.appendChild(ul);
      body.appendChild(sec0);
    }
    // 上部: 最短の候補(EARLIEST_COUNT件)
    var sec1=el('section','bk-sec');
    sec1.appendChild(el('h3','bk-sec-title','最短の候補'));
    var list=el('div','bk-earliest');
    st.slots.slice(0,EARLIEST_COUNT).forEach(function(s){
      var b=el('button','bk-early-btn');
      b.type='button';
      b.appendChild(el('span',null,slotLabel(s)));
      b.appendChild(el('span',null,'›'));
      b.setAttribute('aria-label',slotLabel(s)+'を選ぶ');
      b.addEventListener('click',function(){pick(s,'earliest');});
      list.appendChild(b);
    });
    sec1.appendChild(list);
    body.appendChild(sec1);
    // 下部: カレンダー
    var sec2=el('section','bk-sec');
    sec2.appendChild(el('h3','bk-sec-title','カレンダーから選ぶ'));
    renderWeek(sec2);
    body.appendChild(sec2);
    if(keep){if(!INLINE)body.scrollTop=y;}
    else toTop();
  }

  function slotsOfDay(key){return st.slots.filter(function(s){return dayKey(s.start)===key;});}
  // その週(月〜金)に1つでも空きがある時刻の数 = 週表示の行数
  function rowCount(ws){
    var times={};
    for(var i=0;i<5;i++)slotsOfDay(dayKey(ws+i*DAY)).forEach(function(s){times[hm(s.start)]=1;});
    return Object.keys(times).length;
  }
  // 選べる全週のうち最も多い行数(週を切り替えても表の高さが変わらないよう、少ない週は下を空けてこの行数に揃える)
  function maxRowCount(firstWeek,lastWeek){
    var n=0;
    for(var ws=firstWeek;ws<=lastWeek;ws+=7*DAY)n=Math.max(n,rowCount(ws));
    return n;
  }

  // 5日分(月〜金)の週表示(PC・スマホ共通)
  function renderWeek(sec){
    var firstWeek=monday(Date.now());
    var lastWeek=monday(st.slots[st.slots.length-1].start);
    var nav=el('div','bk-weeknav');
    var prev=el('button','bk-navbtn','‹ 前の週');prev.type='button';
    var next=el('button','bk-navbtn','次の週 ›');next.type='button';
    var fri=st.weekStart+4*DAY;
    var label=el('span','bk-weeklabel',md(st.weekStart)+' 〜 '+md(fri));
    prev.disabled=st.weekStart<=firstWeek;
    next.disabled=st.weekStart>=lastWeek;
    prev.addEventListener('click',function(){st.weekStart-=7*DAY;renderSelect(true);});
    next.addEventListener('click',function(){st.weekStart+=7*DAY;renderSelect(true);});
    nav.appendChild(prev);nav.appendChild(label);nav.appendChild(next);
    sec.appendChild(nav);

    var mark=NARROW.matches;
    var grid=el('div','bk-grid'+(mark?' is-mark':''));
    grid.setAttribute('role','group');
    grid.setAttribute('aria-label',md(st.weekStart)+'〜'+md(fri)+'の空き時間');
    var cols=[],times={};
    if(mark){
      var corner=el('div','bk-gh bk-gt-head');
      corner.setAttribute('aria-hidden','true');
      grid.appendChild(corner);
    }
    for(var i=0;i<5;i++){
      var dms=st.weekStart+i*DAY;
      var ds=slotsOfDay(dayKey(dms));
      cols.push({ms:dms,slots:ds});
      ds.forEach(function(s){times[hm(s.start)]=jst(s.start).h*60+jst(s.start).mi;});
      // 見出し: 日付と曜日を分けて置く(幅が狭いときは曜日の前で折り返す)
      var h=el('div','bk-gh'+(ds.length?'':' is-off'));
      var label=md(dms),cut=label.indexOf('(');
      h.appendChild(el('span',null,label.slice(0,cut)));
      h.appendChild(el('span',null,label.slice(cut)));
      grid.appendChild(h);
    }
    // 行: この週に1つでも空きがある時刻(無い週は「空きがありません」)
    var rows=Object.keys(times).sort(function(a,b){return times[a]-times[b];});
    var fill=maxRowCount(firstWeek,lastWeek);
    if(!rows.length){
      // 空きの無い週: 揃える行数分の空白を置き、その上に案内文を重ねる
      for(var r=0;r<fill;r++){
        var blank=el('div','bk-cell');
        blank.setAttribute('aria-hidden','true');
        blank.style.gridRow=String(r+2);
        blank.style.gridColumn='1/-1';
        grid.appendChild(blank);
      }
      var none=el('p','bk-status','この週は空きがありません。');
      none.style.gridColumn='1/-1';
      if(fill)none.style.gridRow='2 / span '+fill;
      none.style.alignSelf='center';
      grid.appendChild(none);
    }
    // 行: 640px以下は左端に時刻、各日のマスは ○(予約できる)/×(予約できない)。広い画面は各マスに時刻
    rows.forEach(function(t){
      if(mark)grid.appendChild(el('div','bk-gt',t));
      cols.forEach(function(c){
        var s=null;
        c.slots.forEach(function(x){if(hm(x.start)===t)s=x;});
        if(s){
          var b=el('button','bk-slot',mark?'○':t);
          b.type='button';
          b.setAttribute('aria-label',slotLabel(s)+'を選ぶ');
          b.addEventListener('click',function(){pick(s,'calendar');});
          grid.appendChild(b);
        }else{
          var c2=el('div','bk-cell');
          if(mark){
            var x=el('span',null,'×');
            x.setAttribute('aria-hidden','true');
            c2.appendChild(x);
            c2.appendChild(el('span','bk-sr',md(c.ms)+' '+t+' 予約できません'));
          }else{
            c2.textContent='—';
            c2.setAttribute('aria-hidden','true');
          }
          grid.appendChild(c2);
        }
      });
    });
    // 行数の少ない週: 下に空白の行を足して、最も行数の多い週と同じ高さにする
    for(var k=rows.length?rows.length:fill;k<fill;k++){
      var pad=el('div','bk-cell');
      pad.setAttribute('aria-hidden','true');
      pad.style.gridColumn='1/-1';
      grid.appendChild(pad);
    }
    sec.appendChild(grid);
  }

  // ---- 確認と予約 ----
  var ERR={required:'入力してください',invalid_email:'メールアドレスの形式をご確認ください',invalid_phone:'電話番号の形式をご確認ください',too_long:'文字数が多すぎます'};
  function checkValue(key,v){
    if(!v)return 'required';
    if(key==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))return 'invalid_email';
    if(key==='phone'){
      var half=v.replace(/[０-９]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-0xFEE0);});
      var digits=half.replace(/\D/g,'');
      if(digits.length<10||digits.length>15)return 'invalid_phone';
    }
    return '';
  }

  function renderConfirm(){
    clear(body);
    mockBanner();
    noticeBox();
    var s=st.selected;
    var when=el('p','bk-when');
    when.appendChild(el('small',null,'ご予約日時'));
    when.appendChild(document.createTextNode(slotLabel(s)));
    body.appendChild(when);

    var lead=readLead();
    var complete=FIELDS.every(function(f){return !checkValue(f.key,(lead[f.key]||'').trim());});
    var inputs={};

    if(complete&&!st.editing){
      // 入力済み: 内容を表示し、直したいときだけ編集に切り替える
      var dl=el('dl','bk-info');
      FIELDS.forEach(function(f){dl.appendChild(el('dt',null,f.label));dl.appendChild(el('dd',null,lead[f.key]));});
      body.appendChild(dl);
      var ed=el('button','bk-edit','入力内容を修正する');
      ed.type='button';
      ed.addEventListener('click',function(){st.editing=true;renderConfirm();});
      body.appendChild(ed);
    }

    var box=el('div','bk-fields');
    FIELDS.forEach(function(f){
      if(complete&&!st.editing)return;
      var wrap=el('div');
      var id=IDP+'f-'+f.key;
      var lab=el('label','bk-label',f.label);
      lab.setAttribute('for',id);
      lab.appendChild(el('em',null,'必須'));
      var inp=el('input','bk-input');
      inp.id=id;inp.type=f.type;inp.autocomplete=f.ac;inp.required=true;
      inp.value=lead[f.key]||'';
      inp.addEventListener('input',function(){var p={};p[f.key]=inp.value.trim();writeLead(p);setErr(inp,'');});
      var err=el('p','bk-err');err.id=id+'-err';err.hidden=true;
      wrap.appendChild(lab);wrap.appendChild(inp);wrap.appendChild(err);
      box.appendChild(wrap);
      inputs[f.key]=inp;
    });
    // 相談内容・お打ち合わせで話したいこと(任意)
    var mw=el('div','bk-field-full');
    var mlab=el('label','bk-label',MESSAGE_LABEL);
    mlab.setAttribute('for',IDP+'f-message');
    var opt=el('em','is-opt','任意');
    mlab.appendChild(opt);
    var ta=el('textarea','bk-input');
    ta.id=IDP+'f-message';ta.rows=4;ta.maxLength=1000;
    var merr=el('p','bk-err');merr.id=IDP+'f-message-err';merr.hidden=true;
    mw.appendChild(mlab);mw.appendChild(ta);mw.appendChild(merr);
    box.appendChild(mw);
    // スパム対策の隠し欄(人には見えない)。ブラウザの自動入力が値を入れないように、name を付けず display:none にする(2026-12-10)
    var hp=el('div','bk-hp');
    hp.setAttribute('aria-hidden','true');hp.style.display='none';
    var hpi=el('input');hpi.type='text';hpi.tabIndex=-1;hpi.autocomplete='off';
    hpi.setAttribute('data-1p-ignore','');hpi.setAttribute('data-lpignore','true');hpi.setAttribute('data-form-type','other');
    hp.appendChild(hpi);
    box.appendChild(hp);
    body.appendChild(box);

    var act=el('div','bk-actions');
    var go=el('button','bk-primary','この日時で予約する');
    go.type='button';
    var back=el('button','bk-secondary','‹ 日時を選び直す');
    back.type='button';
    back.addEventListener('click',function(){st.selected=null;renderSelect();});
    go.addEventListener('click',function(){submit(inputs,ta,hpi,go,back);});
    act.appendChild(go);act.appendChild(back);
    body.appendChild(act);
    toTop();
  }

  function setErr(inp,code){
    var err=document.getElementById(inp.id+'-err');
    if(!err)return;
    err.textContent=code?(ERR[code]||ERR.required):'';
    err.hidden=!code;
    if(code){inp.setAttribute('aria-invalid','true');inp.setAttribute('aria-describedby',err.id);}
    else{inp.removeAttribute('aria-invalid');inp.removeAttribute('aria-describedby');}
  }

  function submit(inputs,ta,hpi,go,back){
    if(st.sending)return;
    var lead=readLead();
    var data={source:SOURCE,start:st.selected.iso,message:ta.value.trim(),website:hpi.value};
    if(IS_CRM_SEMINAR)data.route='crm_seminar';
    if(IS_SHIGYO_APP)data.deck_code=deckCode();
    if(IS_CRM||/^\/crm-doc(\/|$)/.test(location.pathname))data.title_variant='crm_doc';
    var first=null;
    FIELDS.forEach(function(f){
      var inp=inputs[f.key];
      var v=inp?inp.value.trim():String(lead[f.key]||'').trim();
      data[f.key]=v;
      if(inp){var c=checkValue(f.key,v);setErr(inp,c);if(c&&!first)first=inp;}
    });
    if(first){first.focus();return;}
    var from=readSource();
    SOURCE_FIELDS.forEach(function(k){data[k]=typeof from[k]==='string'?from[k]:'';});
    var patch={};FIELDS.forEach(function(f){patch[f.key]=data[f.key];});
    writeLead(patch);

    st.sending=true;
    go.disabled=true;back.disabled=true;
    go.textContent='予約しています…';
    fetch(API_CREATE,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify(data)})
      .then(function(r){return r.json().catch(function(){return {};}).then(function(b){return {status:r.status,body:b};});})
      .then(function(res){
        st.sending=false;
        if(!st.open)return;
        if(res.status===200&&res.body.ok){track('booking_complete',{slot_source:st.from});renderDone(res.body,data.email);return;}
        if(res.status===409||(res.status===400&&res.body.fields&&res.body.fields.start)){
          track('booking_error',{error_type:'slot_unavailable'});
          st.notice='この枠は選択できなくなりました。お手数ですが、別の日時をお選びください。';
          st.selected=null;
          loadSlotsKeepNotice();
          return;
        }
        if(res.status===400&&res.body.fields){
          track('booking_error',{error_type:'validation'});
          // 入力の不備: 該当欄を編集できる状態にして知らせる
          st.editing=true;
          renderConfirm();
          Object.keys(res.body.fields).forEach(function(k){
            var code=res.body.fields[k];
            var inp=document.getElementById(IDP+'f-'+k);
            if(!inp)return;
            setErr(inp,code==='invalid'?(k==='email'?'invalid_email':k==='phone'?'invalid_phone':'required'):code);
          });
          return;
        }
        if(res.status===429){
          track('booking_error',{error_type:'rate_limited'});
          go.disabled=false;back.disabled=false;go.textContent='この日時で予約する';
          st.notice='短時間に操作が続いたため、受け付けられませんでした。少し時間をおいて、もう一度お試しください。';
          var n=el('p','bk-notice',st.notice);st.notice='';
          body.insertBefore(n,body.firstChild);
          toTop();
          return;
        }
        renderFallback();
      })
      .catch(function(){st.sending=false;if(st.open)renderFallback('network');});
  }

  function loadSlotsKeepNotice(){
    var keep=st.notice;
    clear(body);
    body.appendChild(el('p','bk-status','空き状況を確認しています…'));
    fetch(API_SLOTS,{headers:{'Accept':'application/json'},cache:'no-store'})
      .then(function(r){if(!r.ok)throw new Error(String(r.status));return r.json();})
      .then(function(data){
        if(!st.open)return;
        st.slots=(data.slots||[]).map(function(s){return {start:Date.parse(s.start),end:Date.parse(s.end),iso:s.start};});
        if(!st.slots.length){renderEmpty();return;}
        st.weekStart=monday(st.slots[0].start);
        st.day=dayKey(st.slots[0].start);
        st.notice=keep;
        renderSelect();
      })
      .catch(function(){if(st.open)renderFallback('slots_unavailable');});
  }

  function renderDone(res,email){
    clear(body);
    mockBanner();
    var box=el('div','bk-done');
    box.appendChild(el('span','bk-check','✓'));
    box.appendChild(el('h3','bk-done-title','ご予約が完了しました'));
    var when=el('p','bk-when');
    when.appendChild(el('small',null,'ご予約詳細'));
    when.appendChild(document.createTextNode(slotLabel({start:Date.parse(res.start),end:Date.parse(res.end)})));
    // 日時の下(紺色の枠の中)に、Google Meetの案内を出す
    if(res.meetUrl){
      var mp=el('span','bk-meet');
      mp.appendChild(document.createTextNode('Google Meet: '));
      var a=el('a',null,res.meetUrl);
      a.href=res.meetUrl;a.target='_blank';a.rel='noopener';
      mp.appendChild(a);
      when.appendChild(mp);
    }else{
      when.appendChild(el('span','bk-meet','Google MeetのURLは、招待メールでお知らせします。'));
    }
    box.appendChild(when);
    var msg=el('p','bk-text',email+' 宛てに、Googleカレンダーの招待メールをお送りしました。');
    msg.appendChild(document.createElement('br'));
    msg.appendChild(document.createTextNode('当日は招待メールのGoogle Meetからご参加ください。'));
    box.appendChild(msg);
    // 招待メールの表示についての補足(受け取る側の設定で「差出人不明」と出ることがある)
    box.appendChild(el('p','bk-text','招待メールに「差出人不明」と表示される場合があります。メール内の「はい」を押すと、カレンダーに追加されます。'));
    if(!INLINE){
      var c=el('button','bk-primary','閉じる');
      c.type='button';
      c.addEventListener('click',close);
      box.appendChild(c);
    }
    body.appendChild(box);
    toTop();
  }

  return {open:open,close:close,startInline:startInline,track:track};
  }

  var modal=createUI(null);

  // ---- 外部予約リンクと #booking のリンクを、この予約画面を開く動作に切り替える ----
  document.addEventListener('click',function(e){
    if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
    var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;
    if(!a||!(EXTERNAL.test(a.href)||a.getAttribute('href')==='#booking'))return;
    if(a.closest('.bk-overlay,.bk-inline'))return; // 予約画面の中の「予約ページを開く」は外部ページをそのまま開く
    e.preventDefault();
    var c=a.classList;
    modal.track('cta_click',{cta_location:c.contains('dv-float-btn')?'float_button':c.contains('dv-float-panel-btn')?'card':c.contains('dv-cta-btn')?'end_panel':c.contains('dv-hotspot')?'pdf_link':'page_link'});
    modal.open(a.href);
  });

  // ページ内のボタンのうち data-cta-id を付けたもの(例: 問い合わせ完了ページの「資料を見る」)は、押されたら cta_click を送る
  document.addEventListener('click',function(e){
    var b=e.target&&e.target.closest?e.target.closest('[data-cta-id]'):null;
    if(b)modal.track('cta_click',{cta_id:b.getAttribute('data-cta-id')});
  });

  window.nausBooking={open:modal.open,close:modal.close};

  // 次のページだけ: URLの末尾が #booking なら、読み込み後に予約画面を開く(#booking 以外のURLの値は読まない)
  // - 資料ページ(/document/、/shigyo/document/、/crm/document/、/shigyo/material/、/crm-doc/)
  // - CRM構築LPのトップ(/crm/ と /crm/index.html)。noteの記事・プロフィールのリンクから予約画面へすぐ進めるように(2026-12-07)
  //   /crm/seminar/ など /crm/ の下のページは入れない
  if(location.hash==='#booking'&&(/^\/(shigyo\/|crm\/)?document\/?$/.test(location.pathname)||IS_MATERIAL||/^\/crm-doc\/?$/.test(location.pathname)||/^\/crm\/(index\.html)?$/.test(location.pathname))){
    var src=document.querySelector('.dv-cta-btn')||document.querySelector('.dv-float-btn')||document.querySelector('a[href^="https://calendar.app.google/"]');
    modal.open(src?src.getAttribute('href'):'','hash');
  }

  // 問い合わせ後のページ: [data-booking-inline] の場所に、予約画面を最初から表示する
  var mountEl=document.querySelector('[data-booking-inline]');
  if(mountEl){
    // 予約画面が使えないときに案内する外部予約ページ: 埋め込み場所の data-fallback-href(無ければページ内の予約リンク)
    var link=document.querySelector('a[href^="https://calendar.app.google/"]');
    createUI(mountEl).startInline(mountEl.getAttribute('data-fallback-href')||(link?link.getAttribute('href'):''));
  }
})();
