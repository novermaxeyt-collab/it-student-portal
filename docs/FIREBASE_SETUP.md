# دليل إعداد وربط Firebase — بوابة شعبة B (`it-student-portal-bcfc5`)

> **مهم:** هذا الدليل مطابق حرفياً للكود الحالي بعد إصلاحات مراجعة الكود. لم يتم نشر القواعد أو الدوال، ولم يتم إنشاء حسابات إنتاجية، ولم تُغيَّر الفوترة أو تُرحَّل بيانات الإنتاج بعد — كل ما أدناه جاهز للمراجعة والتنفيذ بعد تفويض محسن.

---

## 1. المشروع وتطبيق الويب وإعدادات العميل (`config.js`)
- معرّف المشروع المعتمد: **`it-student-portal-bcfc5`**
- تطبيق الويب المسجّل: **`IT Student Portal B`**
- ملف الإعدادات: [`config.js`](../config.js) يحتوي **إعدادات العميل العامة فقط** (`apiKey`, `authDomain`, `projectId`, `storageBucket`, `messagingSenderId`, `appId`, `measurementId`).
- لا تضع أبداً مفاتيح خدمة إدارية (`service-account.json` أو `private_key`) داخل `config.js` أو المستودع.
- إعدادات العميل وحدها لا تثبت تفعيل الخدمات الخلفية ولا تمنح صلاحية إدارية؛ الحماية الفعلية تُفرض عبر **Firebase Authentication + قواعد أمان Firestore**.

---

## 2. تفعيل Authentication وإنشاء حسابات الإدارة الثلاثة
1. من **Firebase Console → Authentication → Sign-in method** فعّل **Email/Password** فقط.
2. لا يوجد تسجيل ذاتي للطلاب داخل البوابة — الطلبة يتصفحون المحتوى المنشور مباشرة دون حسابات.
3. من **Authentication → Users → Add user** أنشئ **3 حسابات مستقلة** ببريد وكلمة مرور قوية:
   - حساب محسن (المالك — `owner`)
   - حساب ممثل شعبة B (`rep`)
   - حساب مساعد الممثل (`assistant`)
4. انسخ معرّف المستخدم الحقيقي (**UID**) لكل حساب من الثلاثة. **لا تستخدم** المعرّفات التمثيلية مثل `uid-owner-mohsen` الموجودة في بيانات المعاينة المحلية.

---

## 3. إنشاء قاعدة Firestore Native (`(default)`) واختيار الموقع
- من **Firebase Console → Firestore Database → Create database**:
  - النوع: **Native mode**
  - اسم القاعدة: **`(default)`**
  - الموقع (Region): **يختاره محسن صراحةً** (مثال شائع للعراق: `europe-west1` أو `me-central1` عند توفره). لا يمكن تغيير موقع القاعدة بعد الإنشاء.
  - وضع البدء: **Production mode** (ثم نشر القواعد المصححة في الخطوة 6).

---

## 4. مخطط وثائق الأدوار `admins/{UID}` (قوالب جاهزة)
- **معرّف كل مستند هو الـ `UID` الحقيقي من Authentication** (وليس البريد الإلكتروني).
- **مهم جداً:** القيم الافتراضية الموجودة في `src/core/rbac.js` **لا تُطبّق تلقائياً** عند إنشاء مستند داخل Firebase Console. يجب كتابة الحقل `active` كقيمة منطقية `true` (`boolean`) وحقل `permissions` كخريطة (`map`) تحتوي المفاتيح الثمانية بقيم `boolean`.
- المالك (`owner`) يتجاوز فحص مفاتيح `permissions` في القواعد والواجهة، بينما يحتاج `rep` و`assistant` منحاً صريحاً لكل مفتاح.

### قالب المالك — `admins/<OWNER_UID>`
```json
{
  "displayName": "محسن",
  "email": "<OWNER_EMAIL>",
  "role": "owner",
  "active": true,
  "permissions": {
    "manageContent": true,
    "manageMath": true,
    "manageExams": true,
    "manageQuizzes": true,
    "manageSeminars": true,
    "importAndPublish": true,
    "editSchedule": true,
    "manageTasks": true
  }
}
```

### قالب ممثل الشعبة — `admins/<REP_UID>`
```json
{
  "displayName": "<REP_DISPLAY_NAME>",
  "email": "<REP_EMAIL>",
  "role": "rep",
  "active": true,
  "permissions": {
    "manageContent": true,
    "manageMath": true,
    "manageExams": true,
    "manageQuizzes": true,
    "manageSeminars": true,
    "importAndPublish": true,
    "editSchedule": false,
    "manageTasks": true
  }
}
```

### قالب مساعد الممثل — `admins/<ASSISTANT_UID>`
```json
{
  "displayName": "<ASSISTANT_DISPLAY_NAME>",
  "email": "<ASSISTANT_EMAIL>",
  "role": "assistant",
  "active": true,
  "permissions": {
    "manageContent": true,
    "manageMath": true,
    "manageExams": true,
    "manageQuizzes": false,
    "manageSeminars": true,
    "importAndPublish": false,
    "editSchedule": false,
    "manageTasks": true
  }
}
```

> **تمييز مهم حول تعطيل الحساب:** تغيير `active: false` من لوحة الإدارة يسحب صلاحية الإدارة في **Firestore وقواعد الأمان** فوراً، لكنه **لا يعطّل حساب Authentication نفسه**. لتعطيل تسجيل الدخول نفسه يجب تعطيله من **Authentication → Users** أو نشر دالة `manageAdminRole` (تتطلب Blaze).

---

## 5. المخطط الفعلي للمجموعات والمستندات (`isDeleted: false`)
1. **`settings/portal`** (مستند عام واحد فقط للقراءة العامة؛ البقية محصورة بالإدارة):
   - `portalName`, `shortTitle`, `institution`, `stageLabel`, `subtitle`
   - `activeSemesterId`: `"2026-2027-s1"`
   - `academicYear`: `"2026 / 2027"`
   - `semesterName`: `"الفصل الأول"`
   - `footerText`: `"بإدارة محسن"`
   - **`allowOpenKeyClientQuizzes`**: `false` (خيار صريح يفعّله المالك فقط إن وافق على نمط الاختبارات التدريبية مفتوحة الإجابات على خطة Spark)
   - روابط Drive المرجعية (`driveRootUrl`, `driveSummariesUrl`, `curriculumGuideUrl`, `curriculumGuideNote`, `schedulePdfUrl`, `contactLinks`).
2. **`semesters/{semesterId}`**: مثل `2026-2027-s1` (`id`, `academicYear`, `name`, `status`, `createdAt`, `archivedAt`).
3. **`courses/{courseId}`**: المعرّفات الستة الثابتة فقط: `PF101`, `AP101`, `MP101`, `MT101`, `HR101`, `EN101`.
4. **`schedule/{slotId}`**: الحصص الست الأصلية لشعبة B (`sch-5`, `sch-6`, `sch-9`, `sch-10`, `sch-11`, `sch-12`) مع `subjectId`, `semesterId`, `day` (`2`=الثلاثاء، `3`=الأربعاء، `4`=الخميس), `start`, `end`, `timeLabel`, `room`, `isDeleted: false`.
5. **مجموعات المحتوى العام (كل مستند يجب أن يحمل `isDeleted: false` صراحةً):**
   - `materials`, `mathHomeworks`, `announcements`, `practiceQuizzes` — حقل النشر `status` (`published` / `draft` / `archived`).
   - `examAnnouncements`, `seminars` — حقل النشر `publishStatus` (`published` / `draft` / `archived`).
   - **سبب اشتراط `isDeleted: false`:** قواعد Firestore ليست مرشحات؛ لذلك استعلامات الطلاب ترسل `where('status'|'publishStatus', '==', 'published')` و`where('isDeleted', '==', false)` مطابقةً حرفياً للقواعد.
   - إذا وُجدت مستندات قديمة تفتقد الحقل `isDeleted`، يجب إضافته (`isDeleted: false` للأحياء أو `isDeleted: true` للمحذوفات) قبل الاعتماد الإنتاجي — تعرض شاشة «معاينة الترحيل» عدد المستندات الناقصة.
6. **مفاتيح الاختبارات التدريبية (مفصولة دائماً عن `practiceQuizzes`):**
   - `quizKeys/{quizId}`: قراءة للإدارة النشطة فقط (المفاتيح الخاصة).
   - `practiceQuizOpenKeys/{quizId}`: تُكتب فقط للاختبارات المنشورة بنمط `client_open_key` عندما يفعّل المالك `allowOpenKeyClientQuizzes: true`، وتُقرأ حينها من الطلبة (تدريب مفتوح الإجابات، وليس امتحاناً محمياً).
7. **مجموعات خاصة بالإدارة فقط:** `admins`, `tasks`, `trash`, `activityLog`, `backups`.

---

## 6. القواعد والفهارس وأوامر النشر اللاحق (بعد تفويض محسن فقط)
- الملفات الجاهزة:
  - [`firebase/firestore.rules`](../firebase/firestore.rules)
  - [`firebase/firestore.indexes.json`](../firebase/firestore.indexes.json)
  - [`firebase/storage.rules`](../firebase/storage.rules) *(معزولة حالياً — لا تُنشر في مرحلة Spark/Drive)*
- لا يوجد ملف `.firebaserc` افتراضي لتفادي النشر بالخطأ إلى مشروع خاطئ. عند اعتماد النشر لاحقاً، يُحدَّد المشروع صراحةً:
  ```powershell
  # بعد مراجعة محسن وتثبيت firebase-tools وتسجيل الدخول:
  cd firebase
  firebase deploy --only firestore:rules,firestore:indexes --project it-student-portal-bcfc5
  ```
- **تنبيه:** إعدادات `headers` داخل `firebase/firebase.json` تخص Firebase Hosting فقط، ولا تُطبّق عند الاستضافة على GitHub Pages.

---

## 7. نطاق الترحيل الأولي (`previewCloudMigration` / `applyCloudMigration`)
- مسار الترحيل داخل لوحة الإدارة (`النسخ الاحتياطي والترحيل السحابي → معاينة الترحيل`) يعتمد **`createInitialPortalState()`** فقط؛ **لا يرفع محتوى `localStorage` تلقائياً**.
- ما يرحّله عند الاعتماد (دون استبدال أي معرّف موجود مسبقاً):
  - `settings/portal` (إن لم يوجد)
  - `semesters` (`2026-2027-s1`)
  - `courses` (المواد الست)
  - `schedule` (الحصص الست الموثقة لشعبة B)
  - `materials` (روابط Drive الموثقة)
  - `mathHomeworks` (واجبا التأسيس)
  - `announcements` (تبليغ الترحيب)
- ما **لا** يرحّله: `admins`, `tasks` الابتدائية، `activityLog`, `seminars`, `practiceQuizzes`, `quizKeys`.
- إذا كانت قاعدة Firestore فارغة، فقد تظهر بيانات البداية المحلية للزائر حتى يتم الترحيل — **ظهورها لا يعني أنها محفوظة في السحابة**.

---

## 8. Authorized Domains وملاحظة تسجيل الدخول
- الدخول الحالي يستخدم **Email/Password** مباشرةً (دون OAuth popup/redirect أو email-link)، واستعادة كلمة المرور تستدعي `sendPasswordResetEmail` بدون `continueUrl` مخصص.
- لذلك **غياب نطاق GitHub Pages من `Authorized domains` ليس سبباً مثبتاً لفشل الدخول بالبريد وكلمة المرور**.
- تلزم إضافة النطاق الفعلي (مثل `novermaxeyt-collab.github.io`) إلى **Authentication → Settings → Authorized domains** عند استخدام تدفقات تعتمد عليه مثل **continue URL مخصص** في رسائل استعادة كلمة المرور أو مزودي OAuth. عند أي خطأ دخول، اقرأ رمز `auth/...` الحقيقي أولاً.

---

## 9. مقارنة خطط Firebase: Spark مقابل Blaze (بدقة رسمية)
| الخدمة / الميزة | الخطة المطلوبة | ملاحظة فعلية |
|---|---|---|
| Firebase Auth (Email/Password للإدارة فقط) | **Spark** | مجانية ضمن الحصص اليومية |
| Cloud Firestore (البيانات، القواعد، الفهارس) | **Spark** | مجانية ضمن الحصص اليومية (حد المستند **1 MiB**) |
| مرفقات Google Drive (روابط HTTPS) | **Spark** | المسار المعتمد في المرحلة الحالية دون أي فوترة |
| اختبارات تدريبية مفتوحة الإجابات (`after_submit` / `immediate`) | **Spark** *(بموافقة المالك)* | مفاتيح مفصولة في `practiceQuizOpenKeys`؛ للتدريب الشخصي فقط وليست امتحاناً محمياً |
| **Cloud Storage for Firebase** (رفع ملفات/صور مباشرة) | **Blaze** | وفق تحديث Google الرسمي منذ سبتمبر 2024، Cloud Storage يتطلب Blaze حتى للـ default bucket؛ **معطّل حالياً بالكود** |
| **Cloud Functions** (`gradePracticeQuiz` لنمط `score_only`، `importSeminarsValidated` المعاملاتي، `manageAdminRole` لتعطيل Auth) | **Blaze** | غير منشورة حالياً؛ نمط `score_only` معطّل برسالة صريحة حتى تفعيل Blaze ونشر الدوال |

- **لا تغيّر الفوترة تلقائياً.** قرار تفعيل Blaze لاستخدام Storage أو Functions يعود لمحسن فقط.

---

## 10. الميزات المعطّلة / غير الموصولة حالياً والعائق الحقيقي
1. **رفع الملفات إلى Storage (`uploadAttachmentFile`):** معطّل صراحةً في المرحلة الحالية (يعتمد المشروع روابط Google Drive فقط؛ تفعيله يتطلب Blaze + ربط مسار `drafts` ونقل آمن إلى `published` وحذف الملفات اليتيمة عند الحذف النهائي).
2. **تصحيح الاختبارات مخفية الإجابات (`score_only` / `gradePracticeQuiz`):** معطّل برسالة صريحة في وضع Firebase (يتطلب Blaze ونشر الدالة الخلفية).
3. **استيراد السمنرات المعاملاتي الخلفي (`importSeminarsValidated`):** مكتوب ومحصّن في `firebase/functions/index.js` لكنه غير منشور (يتطلب Blaze). حالياً يعمل الاستيراد عبر `commitSeminarImport` في المتصفح محمياً بقواعد Firestore الصارمة (1..4 أعضاء، نصوص فقط بلا بيانات اتصال، `importAndPublish`، allowlist للحقول)، مع فحص التكرار قبل الحفظ — لكن **منع التكرار بين طلبين متزامنين من جهازين** يحتاج الدالة المعاملاتية لاحقاً.
4. **تعطيل مستخدم Firebase Auth عبر الواجهة (`manageAdminRole`):** غير موصول (يتطلب Blaze). إدارة الحسابات حالياً تعدّل `admins/{uid}` في Firestore فقط.

---

## 11. سيناريو التحقق الإنتاجي المقترح بعد تفويض محسن
1. تأكيد المشروع `it-student-portal-bcfc5`، تفعيل Email/Password، إنشاء الحسابات الثلاثة، إنشاء Firestore Native `(default)`.
2. نشر `firestore.rules` و`firestore.indexes.json` إلى `it-student-portal-bcfc5`.
3. إنشاء وثائق `admins/{UID}` الثلاثة بالـ UIDs الحقيقية.
4. الدخول من **متصفح إدارة (أ)** بحساب المالك → معاينة الترحيل → اعتماد الترحيل الأولي → نشر عنصر تجريبي.
5. فتح **متصفح/جهاز مستقل (ب)** بدون تسجيل دخول → التأكد من ظهور العنصر المنشور فقط، وعدم ظهور المسودات أو `admins`/`tasks`/`trash`/`activityLog`/`quizKeys`.
6. تعديل العنصر من (أ) → التحقق في (ب) → حذفه (soft-delete) والتأكد من اختفائه في (ب) → استعادته من السلة والتأكد من عودته في (ب) بعد refresh.
7. اختبار تسجيل الخروج من (أ) → تحديث الصفحة + زر الرجوع + محاولة فتح رابط إداري مباشر → التأكد من عدم عودة الواجهة الإدارية وفشل أي كتابة.
8. اختبار حساب الممثل والمساعد وفق الصلاحيات الممنوحة والمسحوبة، وحذف العناصر التجريبية بعد انتهاء الفحص.

---

## 12. فرق النسخة المنشورة عن المحلية وقائمة ملفات النشر الموحد (`v2026.12.24-b3`)

### الوضع الفعلي المرصود عند التحقق (24 ديسمبر 2026)
- **المستودع البعيد (`main`):** آخر commit منشور هو `87895fb2ef6507a9f9d4c07be5f17966cdb8303f`.
- **مصدر GitHub Pages:** فرع `main` / الجذر `/` على الرابط `https://novermaxeyt-collab.github.io/it-student-portal/`.
- **سبب ظهور الحسابات التمثيلية سابقاً على الرابط المنشور:** ملف `config.js` على فرع `main` لا يزال `window.PORTAL_FIREBASE = null;` (نسخة أقدم قبل ربط Firebase وعزل `devPreview`).
- **Service Worker:** لا يوجد أي `serviceWorker` أو `sw.js` في المستودع البعيد أو في النسخة المحلية.
- **علامة الإصدار المحلية غير الحساسة:** `<meta name="portal-build" content="2026.12.24-b3" />` (و`document.documentElement.dataset.portalBuild` / `window.__PORTAL_BUILD__`).

### قاعدة النشر الآمن
> **تحذير مهم:** لا ترفع `config.js` وحده إلى نسخة `main` القديمة! يجب رفع ملفات الواجهة والإصلاحات معاً في تحديث واحد متكامل **بعد تفويض محسن**.

قائمة المسارات التي يجب رفعها معاً عند اعتماد النشر إلى GitHub Pages:
- `index.html`, `admin.html`, `config.js`, `.nojekyll`, `assets/logo.png`, `styles/portal.css`
- `src/core/`: `constants.js`, `rbac.js`, `sanitize.js`, `seed-data.js`, `store.js`, `time.js`, `validators.js`
- `src/features/`: `announcements-exams.js`, `backup-archive.js`, `math-pdf.js`, `quiz-engine.js`, `schedule-summary.js`, `seminar-engine.js`, `tasks-engine.js`
- `src/ui/`: `admin-app.js`, `icons.js`, `modal.js`, `student-app.js`
- `templates/` (جميع قوالب وأمثلة JSON/CSV ودليل الاختبارات)
- `firebase/`: `firestore.rules`, `firestore.indexes.json`, `storage.rules`, `functions/index.js`, `functions/bootstrap-owner.mjs`, `functions/package.json`, `firebase.json`
- `docs/`: `FIREBASE_SETUP.md`, `MIGRATION_PLAN.md`, `ADMIN_GUIDE.md`
- `tests/`: `unit.test.mjs`, `rules-emulator/package.json`, `rules-emulator/firestore-rules.test.mjs`

### تحقق ما بعد النشر (بعد تفويض محسن)
1. افتح الرابط الحي وتأكد من وجود `<meta name="portal-build" content="2026.12.24-b3" />` في `index.html` و`admin.html` (وعلامة `v2026.12.24-b3` في تذييل `admin.html`).
2. افتح `admin.html?devPreview=1` على نطاق GitHub Pages وتأكد من **غياب** أي أزرار دخول تمثيلية وظهور نموذج Email/Password الحقيقي فقط.
3. تحقق من مطابقة الحقول السبعة في `config.js` المنشور للمشروع `it-student-portal-bcfc5`.
4. نفّذ سيناريو القسم 11 أعلاه (دخول حقيقي، حفظ يظهر لعميل مستقل، تعديل/حذف/استعادة، خروج).
5. في حال ظهر ملف قديم بعد النشر مباشرةً، نفّذ تحديثاً قسرياً (`Ctrl+Shift+R`) لتجاوز ذاكرة التخزين المؤقت العادية لـHTTP (لا يوجد Service Worker لمسحه).



## 13. إصدار b3: الأسئلة والاستعادة ومراجعة المجموعات
- يحفظ المستند `practiceQuizzes/{id}` بيانات الاختبار فقط (`questionStorage: questions_v1`, `questionCount`, `questionRevision`) دون مصفوفة أسئلة أو مفاتيح. الأسئلة في `practiceQuizzes/{id}/questions/{000..149}`، وتُقرأ بمطابقة revision. كل سؤال له allowlist مستقلة تطبق على جميع المواضع؛ حد الأسئلة 150، وحد خيارات السؤال 10. العميل يجمعها للعرض والتصدير. الحفظ يضع metadata وأسئلة الاختبار نفسه في دفعة واحدة؛ لا تُفصل مجموعة الاختبار عبر دفعتين أثناء restore. يجب نشر العميل والقواعد معاً. قواعد القراءة تحجب مستندات الاختبارات القديمة التي تفتقد questionStorage؛ يستورد المالك النسخة القديمة عبر معاينة الاستعادة لتتحول إلى المخطط الجديد بعد تنزيل نسخة رجوع.
- تظل `quizKeys` خاصة بالإدارة. `practiceQuizOpenKeys` تُتاح فقط بعد موافقة المالك على allowOpenKeyClientQuizzes؛ الافتراضي false. لا تُفعّل Functions أو Storage أو الفوترة في هذه المرحلة.
- قبل الاستعادة يُنزَّل JSON الرجوع ويُحفظ سحابياً كاملاً في أجزاء لا تتجاوز 250KB ضمن `backupChunks` مع metadata في `backups` (للمالك حصراً). زر تنزيل آخر نسخة تراجع سحابية يعمل بعد refresh. إعادة المحاولة تتم من معاينة الملف الأصلي أو ملف الرجوع؛ الدفعات المتعددة ليست عملية ذرية ويجب تجنب التحرير المتزامن أثناءها. تحديث trash أثناء restore مسموح للمالك فقط مع ثبات collectionKey/entityId؛ الممثل والمساعد لا يعيدان كتابة سجلات السلة.
- السمنرات: فحص تكرار الاسم قبل الحفظ فحص مبدئي، وليس حجزاً معاملاتياً لهوية الطالب. في Spark، يحفظ الممثل والمساعد مسودات، ومحسن يراجع كشف المادة والفصل ويعتمد النشر من محرر الكروب. التعديل اللاحق من غير المالك يعيد المجموعة لمسودة تحتاج اعتماداً. قواعد Firestore تمنع النشر المباشر لغير المالك. لا يُدَّعى منع التكرار بين جهازين بضمان خادم؛ سياسة المراجعة البشرية واضحة في الواجهة.
- أسماء دخول الإدارة الداخلية ذات نطاق .invalid لا تستقبل رسائل استعادة. تغيير كلمات المرور من إدارة Auth بواسطة المالك؛ لا تُحفظ كلمات المرور داخل المستودع أو إعدادات العميل.
- اختبارات القواعد تشمل حفظ 10 و20 و150 سؤالاً بحساب الممثل والمالك، رفض المفاتيح في البداية وبعد السؤال25 وفي النهاية، والتحقق من السلة وموافقة النشر. لا يكفي عدد الاختبارات وحده لإثبات نتيجة الإنتاج.
