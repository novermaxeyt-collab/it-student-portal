import {
  COURSES_CATALOG,
  DRIVE_REFERENCE_LINKS,
  PORTAL_SECTION,
  SECTION_B_SCHEDULE_BASELINE
} from './constants.js';
import { defaultPermissionsForRole, ROLES } from './rbac.js';

/**
 * Grounded initial dataset for Section B Portal.
 * - Uses ONLY verified Drive links checked anonymously on 2026-12-24.
 * - Preserves Section B schedule untouched (verified against index.html and الجدول.pdf).
 * - Does NOT fabricate fake student names, fake seminar groups (Group A PDF excluded),
 *   fake official exam dates, or fake visitor statistics.
 */
export function createInitialPortalState() {
  const activeSemesterId = '2026-2027-s1';
  const nowIso = '2026-12-24T18:00:00+03:00';

  const state = {
    section: PORTAL_SECTION,
    portalSettings: {
      portalName: 'بوابة شعبة B — قسم تقنيات المعلومات',
      shortTitle: 'بوابة شعبة B',
      institution: 'الكلية التقنية الإدارية — الدراسة المسائية',
      stageLabel: 'المرحلة الأولى — شعبة B',
      subtitle: 'بوابة طلابية منظمة لمحاضرات شعبة B وملازمها، ودفتر واجبات الرياضيات، ومواعيد الكوزات والامتحانات، والاختبارات التدريبية، والسمنرات — دون الحاجة لحساب طالب.',
      activeSemesterId,
      academicYear: '2026 / 2027',
      semesterName: 'الفصل الأول',
      footerText: 'بإدارة محسن',
      allowOpenKeyClientQuizzes: false,
      driveRootUrl: DRIVE_REFERENCE_LINKS.rootSources,
      driveSummariesUrl: DRIVE_REFERENCE_LINKS.summariesFolder,
      curriculumGuideUrl: DRIVE_REFERENCE_LINKS.curriculumGuide,
      curriculumGuideNote: 'دليل المنهاج المرفق يحمل سنة 2023/2024 ويشمل عدة مراحل وفصول — يُعرض كمرجع مساند فقط ولا يغيّر مواد شعبة B أو جدولها.',
      schedulePdfUrl: DRIVE_REFERENCE_LINKS.schedulePdf,
      contactLinks: [
        { id: 'lnk-drive', label: 'مجلد مصادر الشعبة على Google Drive', url: DRIVE_REFERENCE_LINKS.rootSources },
        { id: 'lnk-sum', label: 'مجلد الشرح والملخصات', url: DRIVE_REFERENCE_LINKS.summariesFolder }
      ]
    },
    semesters: [
      {
        id: activeSemesterId,
        academicYear: '2026 / 2027',
        name: 'الفصل الأول',
        status: 'active',
        createdAt: nowIso,
        archivedAt: null
      }
    ],
    courses: COURSES_CATALOG.map(c => ({ ...c })),
    schedule: SECTION_B_SCHEDULE_BASELINE.map(s => ({
      ...s,
      semesterId: activeSemesterId,
      isDeleted: false,
      verifiedAgainstBaseline: true
    })),

    /**
     * Verified Google Drive materials (all checked publicly accessible without login on 2026-12-24).
     */
    materials: [
      // PF101 — د. قحطان
      {
        id: 'mat-pf-1',
        subjectId: 'PF101',
        semesterId: activeSemesterId,
        title: 'محاضرات الفصول 1 إلى 3 (chapter 1-3.pdf)',
        category: 'lecture',
        description: 'الملازم الأساسية للفصول الثلاثة الأولى في أساسيات البرمجة.',
        url: 'https://drive.google.com/file/d/1fVR0483lAzUXpvLiebQjmT6oeM7nC_Cy/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. قحطان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-pf-2',
        subjectId: 'PF101',
        semesterId: activeSemesterId,
        title: 'عرض البوربوينت — محاضرات 1-2-3 (28 تشرين الثاني)',
        category: 'lecture',
        description: 'نسخة PDF من شرائح العرض للمحاضرات الثلاث الأولى.',
        url: 'https://drive.google.com/file/d/1iJlREAAXDQjA71j87VQmNlL9OXZzpmEV/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. قحطان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 2,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-pf-3',
        subjectId: 'PF101',
        semesterId: activeSemesterId,
        title: 'المحاضرة الرابعة — أساسيات البرمجة (lecture 4)',
        category: 'lecture',
        description: 'ملف المحاضرة الرابعة من مجلد المادة.',
        url: 'https://drive.google.com/file/d/1_IBu0vvfBBepK-DhLIqln9nbdEgHrXP0/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. قحطان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 3,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-pf-4',
        subjectId: 'PF101',
        semesterId: activeSemesterId,
        title: 'المحاضرة الخامسة (lecture 5.pdf)',
        category: 'lecture',
        description: 'ملف المحاضرة الخامسة في أساسيات البرمجة.',
        url: 'https://drive.google.com/file/d/1YOIXt7Ydl_sOfPNM0NyUrJ7xlP_6pFd5/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. قحطان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 4,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-pf-5',
        subjectId: 'PF101',
        semesterId: activeSemesterId,
        title: 'أساسيات البرمجة مترجم (Programming_Fundamentals_AR-EN.pdf)',
        category: 'summary',
        description: 'نسخة ثنائية اللغة (عربي / إنجليزي) لمساعدة الطلبة في فهم المصطلحات.',
        url: 'https://drive.google.com/file/d/1Xu-6mev8l6hNhVAftEJRN84LgKy8B-Za/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. قحطان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 5,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },

      // AP101 — د. أركان
      {
        id: 'mat-ap-1',
        subjectId: 'AP101',
        semesterId: activeSemesterId,
        title: 'Word 2016 — الدروس 1 إلى 6 (Word_2016_ Lesson 1-6.pdf)',
        category: 'lecture',
        description: 'المنهج العملي لبرنامج Microsoft Word 2016 من الدرس الأول حتى السادس.',
        url: 'https://drive.google.com/file/d/1BVWn-3SUsdPXCjkpgZHnxSXEd6S8ykQF/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. أركان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-ap-2',
        subjectId: 'AP101',
        semesterId: activeSemesterId,
        title: 'MOAC Word 2016 — الدرس الأول مترجم',
        category: 'lecture',
        description: 'نسخة مترجمة للدرس الأول من منهج MOAC Word 2016.',
        url: 'https://drive.google.com/file/d/1jcuQrB1h3bVKNFnkgKsThiiT7tUi4V1D/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. أركان — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 2,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-ap-3',
        subjectId: 'AP101',
        semesterId: activeSemesterId,
        title: 'ملزمة Word 2016 — الدرس الأول (شرح وملخص)',
        category: 'summary',
        description: 'ملخص مرتب للدرس الأول من مجلد الشرح والملخصات.',
        url: 'https://drive.google.com/file/d/1eOgxZfYXAmkYcK0G76Kztu_kT90Uvxyo/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد الشرح والملخصات — د. أركان',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 3,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-ap-4',
        subjectId: 'AP101',
        semesterId: activeSemesterId,
        title: 'تعاريف الدرس الأول (Word 2016 Lesson 1 Key Terms)',
        category: 'summary',
        description: 'أهم التعاريف والمصطلحات المطلوبة للدرس الأول في Word 2016.',
        url: 'https://drive.google.com/file/d/1KMs3b9ByrUl4LbWuo3P_h9_rm3tBfGo4/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد الشرح والملخصات — د. أركان',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 4,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-ap-5',
        subjectId: 'AP101',
        semesterId: activeSemesterId,
        title: 'نموذج مراجعة كوز Word (Word Quiz 1.pdf)',
        category: 'summary',
        description: 'ملف أسئلة مراجعة للدرس الأول من مجلد ملخصات د. أركان.',
        url: 'https://drive.google.com/file/d/11PyF2AkAZhJG45TzUIHNwvrEkYo_2dj6/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد الشرح والملخصات — د. أركان',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 5,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },

      // MP101 — م.م. أزهار (مجلد: أستاذة إزهار)
      {
        id: 'mat-mp-1',
        subjectId: 'MP101',
        semesterId: activeSemesterId,
        title: 'ملزمة مبادئ الإدارة (مبادى الادارة33.pdf)',
        category: 'lecture',
        description: 'الملزمة المعتمدة لمادة مبادئ الإدارة من مجلد المادة.',
        url: 'https://drive.google.com/file/d/1GeG9GTPQd8Mp-ZtE7f_Sx0IkQCjf7vHs/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد أستاذة إزهار — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },

      // MT101 — د. إبراهيم
      {
        id: 'mat-mt-1',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        title: 'مجموعات الأعداد عربي/إنجليزي (Number_Sets_EN_AR.pdf)',
        category: 'lecture',
        description: 'شرح مجموعات الأعداد (الطبيعية، الصحيحة، النسبية، الحقيقية) باللغتين.',
        url: 'https://drive.google.com/file/d/1vUK0QT2nZyimmuK_dysEimCL1mc1IKxH/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. إبراهيم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-mt-2',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        title: 'الفترات والمتباينات (Intervals_and_Inequalities_typed.pdf)',
        category: 'lecture',
        description: 'شرح الفترات المفتوحة والمغلقة وحل المتباينات.',
        url: 'https://drive.google.com/file/d/1sWQTxK_EViXbu-eh5x4W8-UqQbiWZU4Z/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. إبراهيم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 2,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-mt-3',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        title: 'ملاحظات الدوال (Functions_Notes.pdf)',
        category: 'lecture',
        description: 'مفهوم الدالة، المجال، المجال المقابل، والمدى.',
        url: 'https://drive.google.com/file/d/1UUuC6KsHHPaCO2veAPn1eMEvbSZlTfeb/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. إبراهيم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 3,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-mt-4',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        title: 'أنواع الدوال — ملخص للطلبة (Types of Functions — Student Handout)',
        category: 'summary',
        description: 'ورقة مرجعية تلخص أنواع الدوال الأساسية وتمثيلها.',
        url: 'https://drive.google.com/file/d/1pxHJFDNsV96sZlcGqnlrU4HOU9bz1dHk/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. إبراهيم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 4,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-mt-5',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        title: 'ملاحظات التفاضل عربي/إنجليزي (Calculus_Notes_EN_AR.pdf)',
        category: 'lecture',
        description: 'مدخل وملاحظات التفاضل من مجلد د. إبراهيم.',
        url: 'https://drive.google.com/file/d/12fOgNJanZKmPFHtTQ9v2kl28VJP6MF18/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. إبراهيم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 5,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },

      // HR101 — د. جاسم
      {
        id: 'mat-hr-1',
        subjectId: 'HR101',
        semesterId: activeSemesterId,
        title: 'ملزمة حقوق الإنسان (ملزمة حقوقالإنسان.pdf)',
        category: 'lecture',
        description: 'الملزمة الرسمية لمادة حقوق الإنسان.',
        url: 'https://drive.google.com/file/d/1ksWgYHJWtIhoq9WKUr32qL2X_DC9KBtb/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد د. جاسم — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-hr-2',
        subjectId: 'HR101',
        semesterId: activeSemesterId,
        title: 'ملخص الكوز: حقوق الإنسان والقانون الدولي الإنساني',
        category: 'summary',
        description: 'ملخص مركّز للمراجعة من مجلد ملخصات د. جاسم.',
        url: 'https://drive.google.com/file/d/1CaPXSiF9M5bWsLELdERRsscg0617iz2O/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد الشرح والملخصات — د. جاسم',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 2,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },

      // EN101 — م.م. هديل
      {
        id: 'mat-en-1',
        subjectId: 'EN101',
        semesterId: activeSemesterId,
        title: 'كتاب اللغة الإنجليزية 1 الملوّن (كتاب English 1 ملون ..pdf)',
        category: 'book',
        description: 'الكتاب المنهجي المقرر لمادة اللغة الإنجليزية 1.',
        url: 'https://drive.google.com/file/d/1fAvLT8uCShfNAjmEFojFpUSAAWmnmbWo/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد أستاذة هديل — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 1,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mat-en-2',
        subjectId: 'EN101',
        semesterId: activeSemesterId,
        title: 'حلول تمارين اللغة الإنجليزية (English_Exercises_Solutions.pdf)',
        category: 'summary',
        description: 'التمارين وحلولها المعتمدة من مجلد أستاذة هديل.',
        url: 'https://drive.google.com/file/d/1d0GcqSApihTWvQtirn579mKGQrOZUQb7/view',
        sourceType: 'drive',
        sourceLabel: 'مجلد أستاذة هديل — Google Drive',
        accessVerifiedPublic: true,
        accessCheckedAt: nowIso,
        orderIndex: 2,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      }
    ],

    /**
     * Math Homework Notebook (MT101) — structured template ready for real homework entries.
     * Note: Initial entries are clearly marked as structured starters / incomplete where solutions await instructor verification.
     */
    mathHomeworks: [
      {
        id: 'mhw-1',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        number: 1,
        orderIndex: 1,
        title: 'واجب مجموعات الأعداد والفترات',
        topic: 'مجموعات الأعداد والفترات (Number Sets & Intervals)',
        date: '2026-12-10',
        questionsText: '1) صنّف الأعداد الآتية إلى مجموعاتها ($\\mathbb{N}, \\mathbb{Z}, \\mathbb{Q}, \\mathbb{R}$): $-4,\\; \\frac{3}{5},\\; \\sqrt{2},\\; 7$.\n2) مثّل الفترة المغلقة $[-2, 5]$ والفترة النصف مفتوحة $(0, 4]$ على خط الأعداد بصيغة متباينة.',
        solutionSteps: [
          'العدد $7 \\in \\mathbb{N} \\subset \\mathbb{Z} \\subset \\mathbb{Q} \\subset \\mathbb{R}$ (عدد طبيعي وصحيح ونسبي وحقيقي).',
          'العدد $-4 \\in \\mathbb{Z} \\subset \\mathbb{Q} \\subset \\mathbb{R}$ (عدد صحيح سالب).',
          'العدد $\\frac{3}{5} \\in \\mathbb{Q} \\subset \\mathbb{R}$ (عدد نسبي)، بينما $\\sqrt{2} \\in \\mathbb{R} \\setminus \\mathbb{Q}$ (عدد غير نسبي).',
          'الفترة $[-2, 5]$ تُكتب كمتباينة: $-2 \\le x \\le 5$، والفترة $(0, 4]$ تُكتب: $0 < x \\le 4$.'
        ],
        solutionStatus: 'complete',
        solutionSourceNote: 'مثال منظم مبني على ملف Number_Sets_EN_AR.pdf و Intervals_and_Inequalities_typed.pdf في مجلد د. إبراهيم — قابل للتعديل من لوحة الإدارة لمطابقة واجب المحاضرة الفعلي.',
        attachments: [
          {
            id: 'mhw-att-1',
            title: 'مرجع: Number_Sets_EN_AR.pdf',
            url: 'https://drive.google.com/file/d/1vUK0QT2nZyimmuK_dysEimCL1mc1IKxH/view',
            type: 'drive'
          }
        ],
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      },
      {
        id: 'mhw-2',
        subjectId: 'MT101',
        semesterId: activeSemesterId,
        number: 2,
        orderIndex: 2,
        title: 'واجب المتباينات ومجال الدوال',
        topic: 'المتباينات والدوال (Inequalities & Domain of Functions)',
        date: '2026-12-17',
        questionsText: '1) أوجد مجموعة حل المتباينة الخطية: $3x - 5 \\le 7$.\n2) أوجد مجال الدالة الكسرية: $f(x) = \\frac{1}{x - 3}$.',
        solutionSteps: [],
        solutionStatus: 'incomplete',
        solutionSourceNote: 'الحل قيد التوثيق من دفتر المحاضرة — يظهر كناقص بوضوح حتى توثيق خطوات المدرس دون توليد حلول تلقائية.',
        attachments: [
          {
            id: 'mhw-att-2',
            title: 'مرجع: Functions_Notes.pdf',
            url: 'https://drive.google.com/file/d/1UUuC6KsHHPaCO2veAPn1eMEvbSZlTfeb/view',
            type: 'drive'
          }
        ],
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        updatedBy: 'محسن'
      }
    ],

    announcements: [
      {
        id: 'ann-b-1',
        semesterId: activeSemesterId,
        subjectId: '',
        title: 'مرحباً بطلبة شعبة B في البوابة الموحدة الجديدة',
        body: 'تم تخصيص هذه البوابة بالكامل لشعبة B (المرحلة الأولى — قسم تقنيات المعلومات، الدراسة المسائية). جميع المحاضرات والملازم ودفتر واجبات الرياضيات والجدول ومواعيد الكوزات والسمنرات متاحة مباشرة دون الحاجة لإنشاء حساب أو تسجيل دخول.',
        priority: 'important',
        pinned: true,
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        authorName: 'محسن'
      }
    ],

    /**
     * Official Quiz & Exam Announcements — empty of fake dates! Admin adds real dates.
     */
    examAnnouncements: [],

    /**
     * Interactive Practice Quizzes — starts clean; admins can import templates/quiz-example.v1.json or author manually.
     */
    practiceQuizzes: [],

    /**
     * Private Quiz Answer Keys map (quizId -> { answersByQuestionId, ... }).
     * NEVER exposed inside public practiceQuizzes documents or student projections.
     */
    quizKeys: {},

    /**
     * Seminars & Groups — starts clean!
     * Dr. Qahtan's Drive subfolder 'توزيع السمنرات' contains only Group A's PDF,
     * so we intentionally DO NOT import Group A's names into Section B.
     */
    seminars: [],

    /**
     * Manual Admin Tasks (Auto-detected content gaps are computed dynamically by tasks-engine.js).
     */
    tasks: [
      {
        id: 'task-init-1',
        title: 'مراجعة اختلاف تهجئة اسم أستاذة مبادئ الإدارة (أزهار / إزهار)',
        description: 'اسم المدرس في بيانات الموقع «م.م. أزهار»، وفي مجلد Drive «أستاذة إزهار»، وفي جدول PDF «م.م. ازهار». يُرجى التأكيد من الإدارة.',
        subjectId: 'MP101',
        assigneeRole: 'owner',
        priority: 'normal',
        dueDate: null,
        status: 'open',
        source: 'manual',
        createdAt: nowIso,
        updatedAt: nowIso
      },
      {
        id: 'task-init-2',
        title: 'رفع ملف توزيع سمنرات شعبة B لمادة أساسيات البرمجة',
        description: 'مجلد «توزيع السمنرات» داخل مجلد د. قحطان يحتوي حالياً ملف شعبة A فقط (SEMINAR GROUP FOR GROUP A IN EVENING STUDIES.pdf). يرجى استيراد مجموعات شعبة B عبر قالب JSON أو CSV عند توفرها.',
        subjectId: 'PF101',
        assigneeRole: 'rep',
        priority: 'high',
        dueDate: null,
        status: 'open',
        source: 'manual',
        createdAt: nowIso,
        updatedAt: nowIso
      }
    ],

    /**
     * 3 Independent Admin Accounts (Owner, Rep, Assistant).
     * In Firebase mode, authentication is backed by Firebase Auth UIDs + Firestore `admins/{uid}` + Cloud Functions.
     * No passwords are ever stored here!
     */
    admins: [
      {
        id: 'uid-owner-mohsen',
        displayName: 'محسن',
        email: 'mohsen@section-b.local',
        role: ROLES.OWNER,
        active: true,
        permissions: defaultPermissionsForRole(ROLES.OWNER),
        createdAt: nowIso
      },
      {
        id: 'uid-rep-section-b',
        displayName: 'ممثل شعبة B',
        email: 'rep-b@section-b.local',
        role: ROLES.REP,
        active: true,
        permissions: defaultPermissionsForRole(ROLES.REP),
        createdAt: nowIso
      },
      {
        id: 'uid-assistant-section-b',
        displayName: 'مساعد الممثل',
        email: 'assistant-b@section-b.local',
        role: ROLES.ASSISTANT,
        active: true,
        permissions: defaultPermissionsForRole(ROLES.ASSISTANT),
        createdAt: nowIso
      }
    ],

    /**
     * Soft-deleted items kept for 30-day recovery (owner can permanently purge).
     */
    trash: [],

    /**
     * Activity Audit Log (never stores passwords or secrets).
     */
    activityLog: [
      {
        id: 'act-init-1',
        actorId: 'uid-owner-mohsen',
        actorName: 'محسن',
        actorRole: ROLES.OWNER,
        action: 'migration_initialized',
        entityType: 'portal',
        entityId: 'section-b',
        details: 'تهيئة بوابة شعبة B حصراً مع حفظ نسخة احتياطية معزولة لبيانات شعبة A والتحقق من تطابق جدول شعبة B مع ملف الجدول.',
        timestampISO: nowIso
      }
    ]
  };

  for (const key of ['schedule', 'materials', 'mathHomeworks', 'announcements', 'tasks']) {
    state[key] = (state[key] || []).map(item => ({ ...item, isDeleted: false }));
  }
  return state;
}
