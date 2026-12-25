export const SCHEMA_VERSIONS = {
  PORTAL_BACKUP: 'portal-backup.v1',
  QUIZ_IMPORT: 'quiz.v1',
  SEMINARS_IMPORT: 'seminars.v1'
};

export const PORTAL_BUILD_META = {
  version: '2026.12.24-b3',
  revision: 'section-b-remediated-home-schedule',
  targetBranch: 'main'
};

export const PORTAL_SECTION = 'B';
export const BAGHDAD_TZ = 'Asia/Baghdad';
export const TRASH_RETENTION_DAYS = 30;
export const MAX_SEMINAR_MEMBERS = 4;
export const MIN_SEMINAR_MEMBERS = 1;
export const MAX_QUIZ_FILE_BYTES = 512 * 1024; // 512 KB
export const MAX_QUIZ_QUESTIONS = 150;
export const MAX_SEMINAR_IMPORT_BYTES = 512 * 1024; // 512 KB
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

export const ALLOWED_UPLOAD_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
];

export const BLOCKED_EXTENSIONS = [
  '.js', '.mjs', '.cjs', '.html', '.htm', '.xhtml', '.svg', '.exe', '.bat',
  '.cmd', '.ps1', '.sh', '.vbs', '.php', '.py', '.dll', '.msi', '.scr', '.jar'
];

export const DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

/**
 * Fixed 6 Stage-1 courses for Section B with verified original IDs,
 * subtle cohesive course identity accents, and verified Drive source links.
 */
export const COURSES_CATALOG = [
  {
    id: 'PF101',
    code: 'PF101',
    nameAr: 'أساسيات البرمجة',
    nameEn: 'Programming Fundamentals',
    instructor: 'د. قحطان',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1s6zmaB1GUCY7ooE5MnIAvLmu7Ce5Hoy8',
    driveFolderTitle: 'دكتور قحطان',
    accent: '#0E7490',
    accentSoft: 'rgba(14, 116, 144, 0.12)',
    order: 1,
    description: 'مبادئ الخوارزميات، بناء البرامج، المتغيرات، الشروط والحلقات التكرارية.',
    sourceNotes: 'يحتوي مجلد المادة على مجلد فرعي باسم «توزيع السمنرات» يضم حالياً ملفاً خاصاً بشعبة A فقط (SEMINAR GROUP FOR GROUP A IN EVENING STUDIES.pdf)، لذا لم يُستورد ضمن سمنرات شعبة B.'
  },
  {
    id: 'AP101',
    code: 'AP101',
    nameAr: 'حزم التطبيقات 1',
    nameEn: 'Applications Packages 1',
    instructor: 'د. أركان',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1HgrIUqvM7gJP1SWjDVEnpz746G5wkRjM',
    driveFolderTitle: 'دكتور أركان',
    accent: '#2563EB',
    accentSoft: 'rgba(37, 99, 235, 0.12)',
    order: 2,
    description: 'التطبيقات المكتبية العملية، Microsoft Word 2016 والدروس المختبرية.',
    sourceNotes: 'تتوفر ملفات Word 2016 المترجمة والملخصات داخل مجلد المادة ومجلد الشرح والملخصات.'
  },
  {
    id: 'MP101',
    code: 'MP101',
    nameAr: 'مبادئ الإدارة',
    nameEn: 'Management Principles',
    instructor: 'م.م. أزهار',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1kJbFfUzYPI6tTurTHWxPh0Zy8E94pj30',
    driveFolderTitle: 'أستاذة إزهار',
    accent: '#0F766E',
    accentSoft: 'rgba(15, 118, 110, 0.12)',
    order: 3,
    description: 'أسس الإدارة، التخطيط، التنظيم، التوجيه والرقابة في المؤسسات الحديثة.',
    sourceNotes: 'ملاحظة للمراجعة: اسم المدرس في بيانات الموقع «م.م. أزهار»، بينما اسم مجلد Drive مكتوب «أستاذة إزهار»، وفي نسخة الجدول «م.م. ازهار». تم الإبقاء على «م.م. أزهار» مع حفظ مرجع المصدر.'
  },
  {
    id: 'MT101',
    code: 'MT101',
    nameAr: 'الرياضيات 1',
    nameEn: 'Mathematics 1',
    instructor: 'د. إبراهيم',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1LJ129AB5X3qI-F-ZHyA_Goyis8Mas2na',
    driveFolderTitle: 'دكتور إبراهيم',
    accent: '#B45309',
    accentSoft: 'rgba(180, 83, 9, 0.12)',
    order: 4,
    description: 'مجموعات الأعداد، الفترات والمتباينات، الدوال وأنواعها، ومبادئ التفاضل مع دفتر الواجبات وحلولها.',
    sourceNotes: 'مادة الرياضيات تتضمن دفتر واجبات وحلول منظماً وقابلاً للتصدير كملف PDF عربي مجمّع.'
  },
  {
    id: 'HR101',
    code: 'HR101',
    nameAr: 'حقوق الإنسان',
    nameEn: 'Human Rights',
    instructor: 'د. جاسم',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1x1CudLHjZEVFkpvaR5WZ0wwtvFRfxAyh',
    driveFolderTitle: 'دكتور جاسم',
    accent: '#9F1239',
    accentSoft: 'rgba(159, 18, 57, 0.12)',
    order: 5,
    description: 'المبادئ القانونية لحقوق الإنسان، المواثيق الدولية، والقانون الدولي الإنساني.',
    sourceNotes: 'تتوفر الملزمة الأساسية وملخصات الكوز في مجلد المادة ومجلد الشرح والملخصات.'
  },
  {
    id: 'EN101',
    code: 'EN101',
    nameAr: 'اللغة الإنجليزية 1',
    nameEn: 'English language 1',
    instructor: 'م.م. هديل',
    driveFolderUrl: 'https://drive.google.com/drive/folders/1mCYIcYo92esqswVIIJjsGHNTM_c3KNDA',
    driveFolderTitle: 'أستاذة هديل',
    accent: '#4338CA',
    accentSoft: 'rgba(67, 56, 202, 0.12)',
    order: 6,
    description: 'المهارات اللغوية الأكاديمية، القواعد الأساسية، التمارين والحلول المعتمدة.',
    sourceNotes: 'يتضمن مجلد المادة الكتاب الملوّن وملف التمارين والحلول.'
  }
];

export const COURSE_IDS = COURSES_CATALOG.map(c => c.id);

/**
 * Verified Section B Schedule (Exact match with original index.html and official الجدول.pdf).
 * Must NEVER be silently altered during development.
 */
export const SECTION_B_SCHEDULE_BASELINE = [
  { id: 'sch-5', subjectId: 'AP101', day: 2, start: '14:30', end: '16:30', timeLabel: '02:30 - 04:30 م', room: 'Lab 02 & 03' },
  { id: 'sch-6', subjectId: 'MP101', day: 2, start: '16:30', end: '18:30', timeLabel: '04:30 - 06:30 م', room: 'ITM01' },
  { id: 'sch-9', subjectId: 'EN101', day: 3, start: '14:30', end: '16:30', timeLabel: '02:30 - 04:30 م', room: 'ITM02' },
  { id: 'sch-10', subjectId: 'HR101', day: 3, start: '16:30', end: '18:30', timeLabel: '04:30 - 06:30 م', room: 'ITM02' },
  { id: 'sch-11', subjectId: 'PF101', day: 4, start: '14:30', end: '16:30', timeLabel: '02:30 - 04:30 م', room: 'ITM01' },
  { id: 'sch-12', subjectId: 'MT101', day: 4, start: '16:30', end: '18:30', timeLabel: '04:30 - 06:30 م', room: 'ITM01' }
];

export const DRIVE_REFERENCE_LINKS = {
  rootSources: 'https://drive.google.com/drive/folders/1cG3gv3XHMY697yE9xVv7-wxHVRimqUUu',
  summariesFolder: 'https://drive.google.com/drive/folders/1rFFOPJRkXR4QCYEUU_W6yCzMH5ZU1c_I',
  curriculumGuide: 'https://drive.google.com/file/d/108N-srlkq3CxB30_2ej51JZq9LDYkKj8/view',
  schedulePdf: 'https://drive.google.com/file/d/11eCzls48_cWK96kh8llx32Ym7h9cQ8bY/view'
};

export const EXAM_TYPES = {
  quiz: 'كوز',
  midterm: 'امتحان فصلي',
  final: 'امتحان نهائي',
  practical: 'امتحان عملي',
  deadline: 'موعد تسليم'
};

export const EXAM_STATUSES = {
  upcoming: 'قادم',
  completed: 'تم',
  postponed: 'مؤجل',
  cancelled: 'ملغى'
};

export const SEMINAR_STATUSES = {
  unscheduled: 'لم يُجدول',
  scheduled: 'مجدول',
  presented: 'تم الإلقاء',
  postponed: 'مؤجل',
  cancelled: 'ملغى'
};

export const TOPIC_SOURCES = {
  instructor_assigned: 'محدد من المدرس',
  group_reserved: 'محجوز باختيار المجموعة'
};

export const MATERIAL_CATEGORIES = {
  lecture: 'محاضرة / ملزمة',
  summary: 'شرح وملخص',
  lab: 'تطبيق عملي / مختبر',
  book: 'كتاب منهجي / تمارين',
  reference: 'مرجع مساند'
};

export const PUBLISH_STATUSES = {
  published: 'منشور',
  draft: 'مسودة',
  archived: 'مؤرشف'
};
