# دليل تهيئة Firebase والإنتاج — بوابة شعبة B

## 1. الحالة الحالية
- تم تجهيز جميع ملفات التهيئة وقواعد الأمان والخدمات الخلفية:
  - `config.js` (إعدادات الويب العامة — مضبوطة حالياً على `null` لوضع المعاينة المحلي الآمن).
  - `firebase/firebase.json` (توجيه Hosting + ترويسات CSP والأمان + ربط Rules & Functions).
  - `firebase/firestore.rules` (فرض القراءة العامة للمنشور فقط، حظر المسودات والحسابات والسجلات، فرض حد 4 طلاب في السمنرات على مستوى قاعدة البيانات، منع تصعيد الصلاحيات).
  - `firebase/storage.rules` (تقييد الصيغ والحجم حتى 20 ميغابايت، ومنع الكتابة لغير الإدارة).
  - `firebase/functions/index.js` (الدوال الموثوقة: `manageAdminRole`, `importSeminarsValidated`, `gradePracticeQuiz`).
  - `firebase/functions/bootstrap-owner.mjs` (تهيئة حساب المالك الأول بإجراء موثوق وليس لأول زائر).

## 2. خطوات التفعيل عند التفويض بالنشر
1. أنشئ مشروع Firebase جديداً (أو استخدم المشروع المعتمد) وفعّل:
   - **Authentication** (مزود Email/Password فقط — لا تفعّل التسجيل العام للطلبة).
   - **Cloud Firestore** (وضع الإنتاج).
   - **Firebase Storage**.
   - **Cloud Functions** (ملاحظة تكلفة: تتطلب خطة Blaze في Firebase مع حدود مجانية شهرية؛ بديلها المؤقت تعطيل `score_only` المخفي لحين تفعيل Blaze).
2. ضع إعدادات الويب العامة (العامة فقط — بدون أي مفاتيح خدمة إدارية!) داخل `config.js`.
3. انشر القواعد والدوال:
   ```powershell
   firebase login
   firebase use <PROJECT_ID>
   firebase deploy --only firestore:rules,firestore:indexes,storage,functions
   ```
4. أنشئ حساب المالك الأول (محسن) لمرة واحدة فقط عبر Admin SDK:
   ```powershell
   $env:GOOGLE_APPLICATION_CREDENTIALS="C:\secure\serviceAccountKey.json"
   node firebase/functions/bootstrap-owner.mjs "mohsen@your-domain.com" "StrongPass1234!" "محسن"
   ```
   **مهم جداً:** لا تضع ملف `serviceAccountKey.json` داخل المستودع أبداً.
5. انشر الواجهة بعد المراجعة والتفويض:
   ```powershell
   firebase deploy --only hosting
   ```
