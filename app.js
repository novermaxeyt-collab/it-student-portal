(() => {
  const root = document.querySelector('#content');
  document.querySelector('.skip').onclick = event => {
    event.preventDefault();
    root.focus();
    root.scrollIntoView();
  };
  const section = document.querySelector('#section');
  const names = {home:'الرئيسية',notice:'التبليغات',material:'الملازم والمحاضرات',class:'الجدول الدراسي',event:'التقويم والامتحانات'};
  const unit = {notice:'تبليغ',material:'ملزمة',class:'محاضرة',event:'موعد'};
  const number = new Intl.NumberFormat('ar-IQ');
  const format = (date, options) => new Intl.DateTimeFormat('ar-IQ',{timeZone:'Asia/Baghdad',...options}).format(new Date(date));
  const safe = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const pages = Object.keys(names);
  let records = [], demo = false, error = false, ready = false, term = '', subject = '', category = '';
  const page = () => pages.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home';
  const sectionLabel = s => s === 'all' ? 'الشعبتان' : 'شعبة '+s;
  function samples(){
    const day = (n,h) => new Date(new Date(Date.now()+3*3600000).toISOString().slice(0,10)+'T'+h+':00:00+03:00').getTime()+n*86400000;
    return [
      ['notice','دليل البداية لطلبة المرحلة الأولى','خطوات الوصول إلى المحاضرات ومتابعة مواعيد الشعبة. اختَر شعبتك من أعلى الصفحة حتى تشوف المحتوى المخصص إلك.','all','شؤون الطلبة',0,'دليل',true],
      ['notice','التحضير لمختبر البرمجة','راجع المتغيرات والعمليات الحسابية قبل الحضور للمختبر.','A','مبادئ البرمجة',-1,'مختبر'],
      ['notice','محاضرة تنظيم البيانات متاحة للمراجعة','تجدون ملخص تنظيم البيانات في المكتبة.','B','قواعد البيانات',-2,'محاضرات'],
      ['material','مدخل إلى الخوارزميات','مذكرة قصيرة عن المدخلات والمعالجة والمخرجات، مع تمرين تطبيقي.','all','مبادئ البرمجة',-1,'مذكرة'],
      ['material','تنظيم البيانات والجداول','مراجعة لمفاهيم السجل والحقل والمفتاح الأساسي.','B','قواعد البيانات',-2,'ملخص'],
      ['event','اختبار مبادئ البرمجة','مراجعة المتغيرات والشروط. هذا الموعد للتجربة فقط.','all','مبادئ البرمجة',3,'اختبار'],
      ['event','تسليم تمرين الجداول','تطبيق على تنظيم سجلات الطلبة.','B','قواعد البيانات',5,'تسليم'],
      ['class','مختبر مبادئ البرمجة','تطبيقات عملية على كتابة الخوارزميات.','A','مبادئ البرمجة',1,'مختبر'],
      ['class','محاضرة قواعد البيانات','بنية الجدول والعلاقات بين السجلات.','B','قواعد البيانات',2,'محاضرة']
    ].map(([kind,title,body,section,subject,n,type,pinned],i)=>({id:'sample'+i,kind,title,body,section,subject,type,pinned:!!pinned,date:new Date(day(n,'09')).toISOString(),fileUrl:kind==='material'?(i===3?'algorithm.pdf':'database.pdf'):''}));
  }
  function scoped(){return records.filter(r=>section.value==='all'||r.section==='all'||r.section===section.value)}
  function ordered(rows,k){
    return rows.filter(r=>r.kind===k).sort((a,b)=>k==='event'||k==='class'?Date.parse(a.date)-Date.parse(b.date):Number(!!b.pinned)-Number(!!a.pinned)||Date.parse(b.date)-Date.parse(a.date));
  }
  function dateText(r,options){return Number.isFinite(Date.parse(r.date))?format(r.date,options):'غير محدد'}
  function row(r){
    const temporal = ['class','event'].includes(r.kind);
    const stamp = temporal ? '<span class="datebox"><b>'+dateText(r,{day:'numeric'})+'</b><small>'+dateText(r,{month:'short'})+'</small></span>' : '<span class="mark" aria-hidden="true">'+(r.kind==='material'?'▤':'◈')+'</span>';
    return '<button class="row" data-id="'+safe(r.id)+'" data-kind="'+safe(r.kind)+'">'+stamp+'<span class="row-copy"><strong>'+safe(r.title)+'</strong><span class="meta">'+safe(r.subject)+' · '+sectionLabel(safe(r.section))+' · '+dateText(r,temporal?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'})+'</span></span><span class="pill">'+safe(r.pinned?'مثبّت':r.type||unit[r.kind])+'</span></button>';
  }
  const empty = '<p class="empty">ماكو محتوى يطابق اختيارك حالياً.</p>';
  function panel(k,rows){
    return '<section class="panel"><div class="panel-head"><h2>'+names[k]+'</h2><a href="#'+k+'">عرض الكل</a></div><div class="list">'+(rows.slice(0,3).map(row).join('')||empty)+'</div></section>';
  }
  function left(t){
    const mins=Math.max(0,Math.ceil((Date.parse(t)-Date.now())/60000));
    return mins>=1440?number.format(Math.floor(mins/1440))+' يوم و'+number.format(Math.floor(mins%1440/60))+' ساعة':mins>=60?number.format(Math.floor(mins/60))+' ساعة و'+number.format(mins%60)+' دقيقة':number.format(mins)+' دقيقة';
  }
  function home(rows){
    const events=ordered(rows,'event').filter(r=>Date.parse(r.date)>Date.now());
    const n=events[0];
    return (n?'<section class="countdown"><div><small>أقرب موعد دراسي</small><h2>'+safe(n.title)+'</h2></div><strong>'+left(n.date)+'</strong><span>'+dateText(n,{weekday:'long',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'})+' · توقيت بغداد</span></section>':'')+'<div class="dashboard">'+panel('notice',ordered(rows,'notice'))+panel('event',events)+panel('material',ordered(rows,'material'))+panel('class',ordered(rows,'class').filter(r=>Date.parse(r.date)>=Date.now()))+'</div>';
  }
  function filtered(rows){return rows.filter(r=>(!subject||r.subject===subject)&&(!category||r.type===category)&&[r.title,r.body,r.subject].join(' ').includes(term.trim()))}
  function choices(rows,key,value,label){return '<select aria-label="'+label+'" id="filter-'+key+'"><option value="">'+label+'</option>'+[...new Set(rows.map(r=>r[key]).filter(Boolean))].sort().map(s=>'<option '+(value===s?'selected':'')+' value="'+safe(s)+'">'+safe(s)+'</option>').join('')+'</select>'}
  function render(){
    const p=page(),rows=scoped();
    document.querySelector('#hero').hidden=p!=='home';
    document.querySelectorAll('a[href^="#"]').forEach(a=>{if(a.hash==='#'+p)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current')});
    const notice=demo?'<p class="demo-label">نسخة تجريبية · المحتوى والمواعيد أمثلة توضيحية</p>':'';
    if(error||!ready){root.innerHTML=error?'<p role="alert">تعذّر تحميل بيانات البوابة. <button onclick="location.reload()">إعادة المحاولة</button></p>':'<p role="status">جاري تحميل البوابة…</p>';return}
    if(p==='home'){root.innerHTML=notice+home(rows);return}
    const set=ordered(rows,p);
    root.innerHTML=notice+'<section class="panel"><div class="panel-head"><h1>'+names[p]+'</h1></div><div class="tools"><input id="search" aria-label="بحث" placeholder="ابحث بالعنوان أو المادة" type="search" value="'+safe(term)+'">'+choices(set,'subject',subject,'كل المواد')+choices(set,'type',category,'كل الأنواع')+'</div><div class="list" id="results"></div></section>';
    const results=()=>{document.querySelector('#results').innerHTML=filtered(set).map(row).join('')||empty};
    results();
    document.querySelector('#search').oninput=e=>{term=e.target.value;results()};
    document.querySelector('#filter-subject').onchange=e=>{subject=e.target.value;results()};
    document.querySelector('#filter-type').onchange=e=>{category=e.target.value;results()};
  }
  const dialog=document.createElement('dialog');document.body.append(dialog);
  root.onclick=e=>{
    const b=e.target.closest('[data-id]');if(!b)return;
    const r=records.find(x=>x.id===b.dataset.id&&x.kind===b.dataset.kind);if(!r)return;
    let file='';
    if(r.fileUrl){try{const url=new URL(r.fileUrl,location.href);if(url.protocol==='https:'||(demo&&['algorithm.pdf','database.pdf'].includes(r.fileUrl)))file='<p><a target="_blank" rel="noopener" href="'+safe(url.href)+'">معاينة الملف</a> · <a download href="'+safe(url.href)+'">تنزيل الملف</a></p>'}catch{}}
    dialog.innerHTML='<form method="dialog"><button autofocus>إغلاق</button></form><p class="meta">'+safe(r.subject)+' · '+sectionLabel(safe(r.section))+'</p><h2>'+safe(r.title)+'</h2><p>'+safe(r.body)+'</p><p>'+dateText(r,{dateStyle:'long',timeStyle:'short'})+' · بغداد</p>'+file;
    dialog.showModal();
  };
  function reset(){term='';subject='';category='';render()}
  section.onchange=reset;
  addEventListener('hashchange',()=>{reset();window.scrollTo(0,0)});
  document.querySelector('#admin').onclick=()=>location.href='admin.html';
  const theme=document.querySelector('#theme');
  function applyTheme(t){document.documentElement.dataset.theme=t;theme.setAttribute('aria-label',t==='light'?'تفعيل الوضع الداكن':'تفعيل الوضع الفاتح')}
  applyTheme(localStorage.getItem('portalTheme')||'dark');
  theme.onclick=()=>{const t=document.documentElement.dataset.theme==='dark'?'light':'dark';localStorage.setItem('portalTheme',t);applyTheme(t)};
  async function init(){try{const db=await window.portalDB;demo=db.demo;
    if(demo){records=samples()}else{
      const [items, config] = await Promise.all([db.list(),db.settings()]);
      records=items;
      if(config.label) document.querySelector('.strip > span').textContent=config.label;
    }
    ready=true}catch{error=true}render()}
  init();setInterval(()=>{if(page()==='home'&&!dialog.open&&!root.contains(document.activeElement))render()},60000);
})();



