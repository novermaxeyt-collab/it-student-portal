window.portalDB = (async function () {
  const admin = () => location.assign('admin.html');
  const year = String(new Date().getFullYear());
  if (!window.PORTAL_FIREBASE) return {demo:true, admin, list:async()=>[], settings:async()=>({year,label:''})};
  const base = 'https://www.gstatic.com/firebasejs/11.10.0/';
  const [app, dbApi, auth, storage, functions] = await Promise.all(
    ['app','firestore','auth','storage','functions'].map(name => import(base+'firebase-'+name+'.js'))
  );
  const project = app.initializeApp(window.PORTAL_FIREBASE);
  const db = dbApi.getFirestore(project), session = auth.getAuth(project);
  const bucket = storage.getStorage(project), commands = functions.getFunctions(project);
  const rows = async (...parts) => (await dbApi.getDocs(dbApi.collection(db,...parts))).docs.map(doc=>({...doc.data(),id:doc.id}));
  async function settings() {
    const snapshot = await dbApi.getDoc(dbApi.doc(db,'settings','portal'));
    return snapshot.exists()?snapshot.data():{year,label:''};
  }
  return {demo:false,admin,settings,rows,list:async()=>rows('years',(await settings()).year,'records'),
    login:(email,password)=>auth.signInWithEmailAndPassword(session,email,password),
    logout:()=>auth.signOut(session), observe:callback=>auth.onAuthStateChanged(session,callback),
    role:async uid=>(await dbApi.getDoc(dbApi.doc(db,'admins',uid))).data(),
    action:async payload=>(await functions.httpsCallable(commands,'managePortal')(payload)).data,
    async upload(section,file) {
      const ref=storage.ref(bucket,'materials/'+section+'/'+session.currentUser.uid+'/'+crypto.randomUUID()+'.pdf');
      await storage.uploadBytes(ref,file,{contentType:'application/pdf'});
      return storage.getDownloadURL(ref);
    }
  };
})();
