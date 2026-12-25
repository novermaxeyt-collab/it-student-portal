# خطة الترحيل القابلة للتراجع — بوابة شعبة B

## 1. جرد المشروع الأصلي قبل التعديل
أظهر فحص المستودع الأصلي (`novermaxeyt-collab/it-student-portal`) وجود مسارين متعارضين:
1. **`index.html` (1.97 MB):** تطبيق أحادي مضمّن يحتوي بيانات ومبدّل شعب (ALL / A / B) وصورة شعار مشفّرة بـ Base64 بحجم 1.83 MB، ولا يقرأ `app.js` أو `backend.js` أو `config.js`.
2. **`app.js`, `backend.js`, `admin.html`, `admin.js`, `config.js`:** نموذج أولي منفصل يهيئ Firebase SDK دون قواعد وصول (`firestore.rules` / `storage.rules`) ودون Cloud Functions منشورة.

## 2. النسخ الاحتياطي وعزل بيانات شعبة A (بدون حذف مدمّر)
قبل أي ترحيل تم حفظ نسختين ثابتتين:
- `backups/pre-migration-original/`: نسخة كاملة حرفية من جميع ملفات المستودع الأصلي.
- `backups/section-a-isolated-archive.json`: أرشيف معزول يضم جميع حصص شعبة A (`sch-1, sch-2, sch-3, sch-4, sch-7, sch-8`) والتبليغات والملازم والمواعيد الخاصة بشعبة A وحساب `rep-a`، بالإضافة إلى مرجع ملف السمنرات الخاص بشعبة A الموجود داخل مجلد د. قحطان (`SEMINAR GROUP FOR GROUP A IN EVENING STUDIES.pdf`).
- `backups/section-b-schedule-baseline.json`: النسخة المرجعية لجدول شعبة B للتحقق الآلي من عدم تغيّره.

## 3. التحقق من جدول شعبة B ومصادر Google Drive
- **تطابق الجدول 100%:** تمت مقارنة حصص شعبة B الست (`sch-5, sch-6, sch-9, sch-10, sch-11, sch-12`) مع ملف `الجدول.pdf` في مجلد Google Drive وتبيّن تطابق الأيام والأوقات والقاعات والمدرسين بالكامل دون أي تعارض.
- **ملاحظات للمراجعة اليدوية من المالك:**
  1. تهجئة اسم أستاذة مبادئ الإدارة (`MP101`): الموقع يعرض «م.م. أزهار»، مجلد Drive يحمل اسم «أستاذة إزهار»، وملف الجدول يحمل «م.م. ازهار». تم الإبقاء على «م.م. أزهار» مع حفظ مرجع المصدر وتوثيق المهمة في «مهام الإدارة».
  2. مجلد «توزيع السمنرات» داخل مجلد د. قحطان يحتوي حالياً ملفاً لشعبة A فقط، لذا لم يُستورد ضمن سمنرات شعبة B.

## 4. توحيد حقل الحذف القابل للاستعلام (`isDeleted: false`)
- بعد مراجعة الكود تبيّن أن اشتراط `!('deletedAt' in resource.data)` في قواعد Firestore مع استعلامات تقيد `status`/`publishStatus` فقط يؤدي لرفض استعلامات الزوار (`permission-denied`).
- الحل المعتمد: إضافة حقل صريح ثابت `isDeleted: false` لكل سجل محتوى حي (`materials`, `mathHomeworks`, `announcements`, `examAnnouncements`, `practiceQuizzes`, `seminars`, `schedule`, `tasks`)، و`isDeleted: true` + `deletedAt` عند الحذف المؤقت، وإزالة `deletedAt` فعلياً عبر `deleteField()` عند الاستعادة مع `isDeleted: false`.
- أي مستندات سابقة في Firestore تفتقد `isDeleted` تُكتشف في «معاينة الترحيل» ويجب استكمال الحقل لها قبل الاعتماد الإنتاجي.

## 5. خطوات التراجع (Rollback) عند الحاجة
1. في حال الرغبة بالعودة الفورية للنسخة السابقة، تُستعاد الملفات مباشرة من `backups/pre-migration-original/`.
2. قبل ترحيل بيانات الإنتاج على Firebase، يُشترط تصدير نسخة احتياطية (`portal-backup.v1`) وتفويض صريح من محسن (المالك) قبل تنفيذ `firebase deploy --only firestore:rules,firestore:indexes --project it-student-portal-bcfc5`.
