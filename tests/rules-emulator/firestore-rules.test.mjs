import { quizWriteOps } from '../../src/core/quiz-persistence.js';
import { writeBatch } from 'firebase/firestore';
/**
 * Real Firebase Emulator Suite Rules Tests for Section B Portal.
 * Tests BOTH `firebase/firestore.rules` and `firebase/storage.rules` against:
 *   - Unauthenticated visitor
 *   - Authenticated user with NO admins doc
 *   - Disabled admin (`active: false`)
 *   - Owner (`mohsen`)
 *   - Rep (`rep`)
 *   - Assistant (`assistant`)
 *
 * Run via:
 *   firebase emulators:exec --only firestore,storage --project demo-section-b --config ../../firebase/firebase.json "node --test firestore-rules.test.mjs"
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from 'firebase/firestore';
import { ref, uploadBytes, getBytes } from 'firebase/storage';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PROJECT_ID = 'demo-section-b';

let testEnv;

test.before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: fs.readFileSync(path.join(ROOT, 'firebase/firestore.rules'), 'utf8')
    },
    storage: {
      rules: fs.readFileSync(path.join(ROOT, 'firebase/storage.rules'), 'utf8')
    }
  });
});

test.after(async () => {
  if (testEnv) await testEnv.cleanup();
});

test.beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'settings/portal'), {
      portalName: 'بوابة شعبة B',
      activeSemesterId: '2026-2027-s1',
      allowOpenKeyClientQuizzes: false
    });
    await setDoc(doc(db, 'admins/uid-owner'), {
      displayName: 'محسن', email: 'owner@test.local', role: 'owner', active: true,
      permissions: { manageContent: true, manageMath: true, manageExams: true, manageQuizzes: true, manageSeminars: true, importAndPublish: true, editSchedule: true, manageTasks: true }
    });
    await setDoc(doc(db, 'admins/uid-rep'), {
      displayName: 'ممثل', email: 'rep@test.local', role: 'rep', active: true,
      permissions: { manageContent: true, manageMath: true, manageExams: true, manageQuizzes: true, manageSeminars: true, importAndPublish: true, editSchedule: false, manageTasks: true }
    });
    await setDoc(doc(db, 'admins/uid-assistant'), {
      displayName: 'مساعد', email: 'asst@test.local', role: 'assistant', active: true,
      permissions: { manageContent: true, manageMath: false, manageExams: false, manageQuizzes: false, manageSeminars: true, importAndPublish: false, editSchedule: false, manageTasks: false }
    });
    await setDoc(doc(db, 'admins/uid-disabled'), {
      displayName: 'معطّل', email: 'dis@test.local', role: 'rep', active: false,
      permissions: { manageContent: true, manageMath: true, manageExams: true, manageQuizzes: true, manageSeminars: true, importAndPublish: true, editSchedule: true, manageTasks: true }
    });
    await setDoc(doc(db, 'materials/mat-pub'), {
      id: 'mat-pub', subjectId: 'PF101', semesterId: '2026-2027-s1', title: 'منشور', status: 'published', isDeleted: false
    });
    await setDoc(doc(db, 'materials/mat-draft'), {
      id: 'mat-draft', subjectId: 'PF101', semesterId: '2026-2027-s1', title: 'مسودة', status: 'draft', isDeleted: false
    });
    await setDoc(doc(db, 'materials/mat-del'), {
      id: 'mat-del', subjectId: 'PF101', semesterId: '2026-2027-s1', title: 'محذوف', status: 'published', isDeleted: true
    });
    await setDoc(doc(db, 'quizKeys/qz-1'), {
      quizId: 'qz-1', answersByQuestionId: { q1: { correctOptionId: 'a' } }
    });
    await setDoc(doc(db, 'practiceQuizzes/qz-1'), {
      id: 'qz-1', subjectId: 'MT101', semesterId: '2026-2027-s1', status: 'published', isDeleted: false,
      keysSeparated: true, gradingMode: 'client_open_key',
      questions: [{ id: 'q1', type: 'single_choice', prompt: 'س', options: [{ id: 'a', text: '1' }], points: 1 }]
    });
    await setDoc(doc(db, 'practiceQuizOpenKeys/qz-1'), {
      quizId: 'qz-1', gradingMode: 'client_open_key', answersByQuestionId: { q1: { correctOptionId: 'a' } }
    });
  });
});

test('Public visitor queries succeed ONLY with status==published & isDeleted==false; private docs denied', async () => {
  const anonDb = testEnv.unauthenticatedContext().firestore();
  const okQuery = query(collection(anonDb, 'materials'), where('status', '==', 'published'), where('isDeleted', '==', false));
  const snap = await assertSucceeds(getDocs(okQuery));
  assert.equal(snap.size, 1);
  assert.equal(snap.docs[0].id, 'mat-pub');

  // Unfiltered query or query missing isDeleted==false MUST FAIL!
  await assertFails(getDocs(collection(anonDb, 'materials')));
  await assertFails(getDocs(query(collection(anonDb, 'materials'), where('status', '==', 'published'))));
  await assertFails(getDoc(doc(anonDb, 'materials/mat-draft')));
  await assertFails(getDoc(doc(anonDb, 'materials/mat-del')));
  await assertFails(getDoc(doc(anonDb, 'admins/uid-owner')));
  await assertFails(getDoc(doc(anonDb, 'quizKeys/qz-1')));
  await assertFails(getDoc(doc(anonDb, 'practiceQuizOpenKeys/qz-1'))); // flag is false!
  await assertFails(setDoc(doc(anonDb, 'announcements/hack'), { title: 'x', status: 'published', isDeleted: false }));
});

test('Authenticated user without role & disabled admin have ZERO admin privileges', async () => {
  const noRoleDb = testEnv.authenticatedContext('uid-stranger').firestore();
  const disabledDb = testEnv.authenticatedContext('uid-disabled').firestore();
  await assertFails(getDoc(doc(noRoleDb, 'materials/mat-draft')));
  await assertFails(getDoc(doc(noRoleDb, 'quizKeys/qz-1')));
  await assertFails(getDoc(doc(disabledDb, 'materials/mat-draft')));
  await assertFails(setDoc(doc(disabledDb, 'materials/new1'), { subjectId: 'PF101', status: 'published', isDeleted: false }));
});

test('Quiz metadata and every question reject answer keys; open keys respect Owner toggle', async () => {
  const repDb = testEnv.authenticatedContext('uid-rep').firestore();
  const base = {schemaVersion:'quiz.v1',id:'qz-good',subjectId:'MT101',semesterId:'2026-2027-s1',title:'تدريب',description:'',instructions:'',sourceAttribution:'',status:'published',isDeleted:false,keysSeparated:true,gradingMode:'client_open_key',questionStorage:'questions_v1',questionCount:1,questionRevision:'r1'};
  await assertFails(setDoc(doc(repDb,'practiceQuizzes/qz-bad'),{...base,questions:[{correctOptionId:'true'}]}));
  await assertSucceeds(setDoc(doc(repDb,'practiceQuizzes/qz-good'),base));
  const q={id:'q1',prompt:'سؤال',type:'true_false',options:[{id:'true',text:'صح'},{id:'false',text:'خطأ'}],points:1,reference:'',orderIndex:0,revision:'r1'};
  await assertFails(setDoc(doc(repDb,'practiceQuizzes/qz-good/questions/000'),{...q,correctOptionId:'true'}));
  await assertSucceeds(setDoc(doc(repDb,'practiceQuizzes/qz-good/questions/000'),q));
  const ownerDb=testEnv.authenticatedContext('uid-owner').firestore();
  await assertSucceeds(updateDoc(doc(ownerDb,'settings/portal'),{allowOpenKeyClientQuizzes:true}));
  await assertSucceeds(getDoc(doc(testEnv.unauthenticatedContext().firestore(),'practiceQuizOpenKeys/qz-1')));
});

test('150 public questions fit a single write batch for both admins; hidden fields rejected at all positions', async () => {
  for (const uid of ['uid-rep','uid-owner']) {
    const db=testEnv.authenticatedContext(uid).firestore();
    for (const count of [10,20,150]) {
      const quiz={schemaVersion:'quiz.v1',id:uid+'-'+count,subjectId:'MT101',semesterId:'2026-2027-s1',title:'اختبار',description:'',instructions:'',sourceAttribution:'',status:'published',isDeleted:false,keysSeparated:true,gradingMode:'client_open_key',questionRevision:'r1',questions:Array.from({length:count},(_,i)=>({id:'q'+i,prompt:'سؤال '+i,type:'true_false',points:1,reference:'',options:[{id:'true',text:'صح'},{id:'false',text:'خطأ'}]}))};
      const batch=writeBatch(db); for(const op of quizWriteOps(quiz)) batch.set(doc(db,op.col,op.id),op.data);
      await assertSucceeds(batch.commit());
      const anon=testEnv.unauthenticatedContext().firestore();
      const questions=await assertSucceeds(getDocs(query(collection(anon,'practiceQuizzes/'+quiz.id+'/questions'),where('revision','==','r1'))));
      assert.equal(questions.size,count);
      for(const i of [0,Math.min(25,count-1),count-1]) {
        const ref=doc(db,'practiceQuizzes/'+quiz.id+'/questions/'+String(i).padStart(3,'0'));
        await assertFails(updateDoc(ref,{correctOptionId:'true'}));
        await assertFails(updateDoc(ref,{options:[{id:'a',text:'A',modelAnswer:'secret'}]}));
      }
    }
  }
});

test('Owner may update existing trash during restore; non-owner may not rewrite it', async()=>{
 const owner=testEnv.authenticatedContext('uid-owner').firestore();
 const rep=testEnv.authenticatedContext('uid-rep').firestore();
 const data={collectionKey:'materials',entityId:'mat-pub',trashId:'review-trash'};
 await assertSucceeds(setDoc(doc(owner,'trash/review-trash'),data));
 await assertSucceeds(setDoc(doc(owner,'trash/review-trash'),{...data,title:'restored'}));
 await assertFails(updateDoc(doc(rep,'trash/review-trash'),{title:'tamper'}));
 await assertFails(getDoc(doc(testEnv.unauthenticatedContext().firestore(),'backupChunks/private')));
});

test('Seminars enforce 1..4 string-only members, zero PII, allowlist, and importAndPublish', async () => {
  const repDb = testEnv.authenticatedContext('uid-rep').firestore();
  const ownerDb = testEnv.authenticatedContext('uid-owner').firestore();
  const asstDb = testEnv.authenticatedContext('uid-assistant').firestore();
  const base = {
    id: 'sem-1', subjectId: 'PF101', semesterId: '2026-2027-s1', groupNumber: 1, turnOrder: 1,
    members: ['أحمد علي'], topic: 'موضوع', topicSource: 'instructor_assigned', status: 'unscheduled',
    publishStatus: 'draft', isDeleted: false
  };

  // Assistant can save draft, CANNOT publish directly!
  await assertSucceeds(setDoc(doc(asstDb, 'seminars/sem-1'), base));
  await assertFails(setDoc(doc(asstDb, 'seminars/sem-2'), { ...base, id: 'sem-2', publishStatus: 'published' }));

  await assertFails(setDoc(doc(repDb, 'seminars/rep-publish'), { ...base, publishStatus:'published' }));
  // Owner approves publication; Rep validates draft groups, CANNOT add 5th member, nested object, phone PII, or unknown field
  await assertSucceeds(setDoc(doc(ownerDb, 'seminars/sem-2'), { ...base, id: 'sem-2', publishStatus: 'published', members: ['أ', 'ب', 'ج', 'د'] }));
  await assertFails(setDoc(doc(repDb, 'seminars/sem-5'), { ...base, id: 'sem-5', members: ['1', '2', '3', '4', '5'] }));
  await assertFails(setDoc(doc(repDb, 'seminars/sem-obj'), { ...base, id: 'sem-obj', members: [{ name: 'أحمد' }] }));
  await assertFails(setDoc(doc(repDb, 'seminars/sem-pii'), { ...base, id: 'sem-pii', members: ['أحمد 07701234567'] }));
  await assertFails(setDoc(doc(repDb, 'seminars/sem-extra'), { ...base, id: 'sem-extra', hackerField: true }));
});

test('Math homeworks reject Base64 data URLs; activityLog prevents spoofing; admins blocks escalation; trash aligns permissions', async () => {
  const repDb = testEnv.authenticatedContext('uid-rep').firestore();
  const asstDb = testEnv.authenticatedContext('uid-assistant').firestore();

  await assertFails(setDoc(doc(repDb, 'mathHomeworks/hw-bad'), {
    subjectId: 'MT101', status: 'published', isDeleted: false,
    attachments: [{ title: 'img', url: 'data:image/png;base64,AAAA' }]
  }));
  await assertSucceeds(setDoc(doc(repDb, 'mathHomeworks/hw-ok'), {
    subjectId: 'MT101', status: 'published', isDeleted: false,
    attachments: [{ title: 'board', url: 'https://drive.google.com/file/d/abc/view' }]
  }));

  // activityLog: spoofing another actorId fails; valid own entry with serverTimestamp succeeds
  await assertFails(setDoc(doc(repDb, 'activityLog/log-spoof'), {
    id: 'log-spoof', actorId: 'uid-owner', actorName: 'محسن', actorRole: 'owner',
    action: 'fake', entityType: 'x', entityId: 'y', details: 'spoof', timestampISO: '2026-12-24T00:00:00Z', serverCreatedAt: serverTimestamp()
  }));
  await assertSucceeds(setDoc(doc(repDb, 'activityLog/log-ok'), {
    id: 'log-ok', actorId: 'uid-rep', actorName: 'ممثل', actorRole: 'rep',
    action: 'update_material', entityType: 'material', entityId: 'm1', details: 'ok', timestampISO: '2026-12-24T00:00:00Z', serverCreatedAt: serverTimestamp()
  }));

  // admins anti-escalation
  await assertFails(updateDoc(doc(repDb, 'admins/uid-rep'), { role: 'owner' }));
  await assertFails(updateDoc(doc(repDb, 'admins/uid-owner'), { active: false }));

  // trash permission alignment: assistant (has manageContent, lacks manageMath)
  await assertSucceeds(setDoc(doc(asstDb, 'trash/tr-mat'), { collectionKey: 'materials', entityId: 'm1' }));
  await assertSucceeds(deleteDoc(doc(asstDb, 'trash/tr-mat')));
  await assertFails(setDoc(doc(asstDb, 'trash/tr-math'), { collectionKey: 'mathHomeworks', entityId: 'hw-ok' }));
});

test('Storage rules enforce category permissions & deny public draft reads', async () => {
  const asstStorage = testEnv.authenticatedContext('uid-assistant').storage();
  const anonStorage = testEnv.unauthenticatedContext().storage();
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

  // Assistant has manageContent but NOT manageMath -> materials draft allowed, math draft denied!
  await assertSucceeds(uploadBytes(ref(asstStorage, 'section-b/drafts/materials/PF101/test.pdf'), pdfBytes, { contentType: 'application/pdf' }));
  await assertFails(uploadBytes(ref(asstStorage, 'section-b/drafts/math/MT101/test.pdf'), pdfBytes, { contentType: 'application/pdf' }));
  await assertFails(getBytes(ref(anonStorage, 'section-b/drafts/materials/PF101/test.pdf')));
});
