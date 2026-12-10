(async()=>{
 const el=id=>document.getElementById(id);
 const status=message=>{el('status').textContent=message;};
 function row(target,label,actions={}){
   const item=document.createElement('div'),span=document.createElement('span');
   item.className='row';span.textContent=label;item.append(span);
   for(const [title,handler] of Object.entries(actions)){
      const button=document.createElement('button');button.textContent=title;
      button.onclick=()=>run(button,handler);item.append(button);
   }
   target.append(item);
 }
 async function run(button,handler){
   button.disabled=true;
   try{await handler();}catch(error){status(error.code?.startsWith('auth/')?'تعذر تسجيل الدخول. تحقق من بياناتك واتصالك.':error.message||'تعذر إكمال العملية.');}
   finally{button.disabled=false;}
 }
 function form(id,handler){
   el(id).onsubmit=e=>{e.preventDefault();run(e.submitter,()=>handler(e.target,Object.fromEntries(new FormData(e.target)),e.submitter));};
 }
 let db;
 try{db=await window.portalDB;}catch{status('تعذر الاتصال بـ Firebase. تحقق من إعدادات المشروع والاتصال بالإنترنت.');return;}
 if(db.demo){status('نسخة العرض التجريبية. تتاح إدارة المحتوى بعد ربط مشروع Firebase وتعيين حساب المالك.');return;}
 let role,settings,attachment='',records=[];
 function resetFile(){attachment='';}
 el('editor').onreset=resetFile;
 function edit(record){
   const f=el('editor');f.reset();attachment=record.fileUrl||'';
   for(const key of ['id','title','type','body','section','kind','subject'])f.elements[key].value=record[key]||'';
   f.elements.date.value=new Date(Date.parse(record.date)+3*3600000).toISOString().slice(0,16);
   f.elements.pinned.checked=record.pinned;f.elements.title.focus();
 }
 async function refresh(){
   settings=await db.settings();
   const owner=role.role==='owner';
   const sections=owner?['all','A','B']:[role.section,...(role.global?['all']:[])];
   el('editor').elements.section.replaceChildren(...sections.map(x=>new Option(x==='all'?'كل الشعب':x,x)));
   records=(await db.list()).filter(r=>sections.includes(r.section));
   const collection=el('records');collection.replaceChildren();
   records.sort((a,b)=>b.date.localeCompare(a.date)).forEach(r=>row(collection,r.title+' · '+(r.section==='all'?'كل الشعب':r.section),{
      'تعديل':()=>edit(r),'حذف':async()=>{if(confirm('حذف «'+r.title+'»؟'))await change({action:'delete',year:settings.year,id:r.id});}
   }));
   if(!records.length)collection.textContent='لا يوجد محتوى منشور بعد.';
   const subjects=await db.rows('subjects');
   el('subjects').replaceChildren(...subjects.map(s=>new Option(s.name)));
   el('owner').hidden=!owner;
   if(!owner)return;
   el('settings').elements.year.value=settings.year;el('settings').elements.label.value=settings.label||'';
   el('subjectList').replaceChildren();
   for(const subject of subjects)row(el('subjectList'),subject.name,{
      'تعديل':()=>{el('subject').elements.id.value=subject.id;el('subject').elements.name.value=subject.name;el('subject').elements.name.focus();},
      'حذف':async()=>{if(confirm('حذف المادة؟'))await change({action:'subject',id:subject.id,remove:true});}
   });
   const [accounts,logs]=await Promise.all([db.rows('admins'),db.rows('activity')]);
   el('accounts').replaceChildren();accounts.forEach(a=>row(el('accounts'),(a.email||a.id)+' · '+(a.role==='owner'?'المالك':'ممثل '+a.section)+(a.global?' · نشر عام':'')));
   el('logs').replaceChildren();logs.sort((a,b)=>b.at.seconds-a.at.seconds).slice(0,100).forEach(l=>row(el('logs'),new Date(l.at.seconds*1000).toLocaleString('ar-IQ',{timeZone:'Asia/Baghdad'})+' · '+l.action+' · '+l.path+' · '+l.uid));
 }
 async function change(payload){await db.action(payload);await refresh();status('تم حفظ التغيير.');}
 form('login',async(f,v)=>{await db.login(v.email,v.password);f.reset();});
 form('editor',async(f,v)=>{
   const file=f.elements.file.files[0];
   if(file){
     if(file.size>20*1024*1024||await file.slice(0,5).text()!=='%PDF-')throw Error('اختر ملف PDF صالحاً لا يتجاوز 20 ميغابايت.');
     attachment=await db.upload(v.section,file);
   }
   await change({action:'save',year:settings.year,id:v.id,record:{kind:v.kind,title:v.title,section:v.section,subject:v.subject,type:v.type,body:v.body,pinned:!!v.pinned,date:new Date(v.date+':00+03:00').toISOString(),fileUrl:attachment}});
   f.reset();
 });
 form('settings',async(f,v)=>change({action:'settings',...v}));
 form('subject',async(f,v)=>{await change({action:'subject',...v});f.reset();});
 form('roles',async(f,v,button)=>{const revoke=button.name==='remove';if(revoke&&!confirm('سحب صلاحيات هذا الحساب؟'))return;await change({action:'role',...v,global:!!v.global,revoke});f.reset();});
 el('logout').onclick=()=>db.logout();
 db.observe(async user=>{
   el('workspace').hidden=true;el('owner').hidden=true;el('login').hidden=!!user;el('logout').hidden=!user;
   if(!user){status('استخدم حساب إدارة الدفعة.');return;}
   try{role=await db.role(user.uid);if(!role||!['rep','owner'].includes(role.role)){status('هذا الحساب لا يملك صلاحية الإدارة.');return;}
      await refresh();el('workspace').hidden=false;status(role.role==='owner'?'حساب مالك البوابة':'ممثل الشعبة '+role.section);
   }catch{status('تعذر تحميل الإدارة. تحقق من صلاحيات الحساب وقواعد Firestore.');}
 });
})();
