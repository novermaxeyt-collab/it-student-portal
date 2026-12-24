/**
 * Trusted server-side Owner Bootstrap Script.
 * Run ONLY once by Mohsen via local terminal with GOOGLE_APPLICATION_CREDENTIALS set.
 * NEVER auto-promotes the first website visitor!
 *
 * Usage:
 *   set GOOGLE_APPLICATION_CREDENTIALS=path\to\serviceAccount.json
 *   node firebase/functions/bootstrap-owner.mjs owner@example.com "StrongPasswordHere123!" "محسن"
 */
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

const [email, password, displayName = 'محسن'] = process.argv.slice(2);
if (!email || !password || password.length < 12) {
  console.error('Usage: node bootstrap-owner.mjs <email> <password(min 12 chars)> [displayName]');
  process.exit(1);
}

initializeApp({ credential: applicationDefault() });
const auth = getAuth();
const db = getFirestore();

const existingOwners = await db.collection('admins').where('role', '==', 'owner').get();
if (!existingOwners.empty) {
  console.error('Aborted: An owner account already exists in Firestore (admins collection).');
  process.exit(1);
}

let user;
try {
  user = await auth.getUserByEmail(email);
} catch {
  user = await auth.createUser({ email, password, displayName });
}

await db.doc(`admins/${user.uid}`).set({
  displayName,
  email,
  role: 'owner',
  active: true,
  permissions: {
    manageContent: true,
    manageMath: true,
    manageExams: true,
    manageQuizzes: true,
    manageSeminars: true,
    importAndPublish: true,
    editSchedule: true,
    manageTasks: true
  },
  createdAt: FieldValue.serverTimestamp(),
  bootstrappedVia: 'trusted-admin-cli'
});

console.log(`Owner account bootstrapped successfully: uid=${user.uid}, email=${email}, name=${displayName}`);
