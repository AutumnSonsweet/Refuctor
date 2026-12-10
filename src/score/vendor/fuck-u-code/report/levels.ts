/**
 * How the fuck-u-code command line words a score. The thresholds come from
 * `src/cli/output/console.ts`, the wording from `src/i18n/locales/{zh,en}.json`.
 * Both look at the inverted score (100 minus the score), as upstream does.
 */

export type ReportLocale = 'zh' | 'en';

const QUALITY_LEVELS = [
  { minScore: 0, key: 'clean' },
  { minScore: 5, key: 'mild' },
  { minScore: 15, key: 'moderate' },
  { minScore: 25, key: 'bad' },
  { minScore: 40, key: 'terrible' },
  { minScore: 55, key: 'disaster' },
  { minScore: 65, key: 'severe' },
  { minScore: 75, key: 'very_bad' },
  { minScore: 85, key: 'extreme' },
  { minScore: 95, key: 'worst' },
  { minScore: 100, key: 'ultimate' },
] as const;

export type QualityLevel = (typeof QUALITY_LEVELS)[number]['key'];

export const LEVEL_NAMES: Record<ReportLocale, Record<QualityLevel, string>> = {
  zh: {
    clean: '清新可人',
    mild: '偶有异味',
    moderate: '微臭青年',
    bad: '屎气扑鼻',
    terrible: '中度屎山',
    disaster: '隐性毒瘤',
    severe: '重度屎山',
    very_bad: '代码化尸场',
    extreme: '核平级灾难',
    worst: '祖传老屎',
    ultimate: '终极屎王',
  },
  en: {
    clean: 'Fresh as spring breeze',
    mild: 'A whiff of trouble',
    moderate: 'Slightly stinky youth',
    bad: 'Code reeks, mask up',
    terrible: 'Medium legacy mess',
    disaster: 'Hidden toxic tumor',
    severe: 'Severe legacy mess',
    very_bad: 'Code graveyard',
    extreme: 'Nuclear disaster zone',
    worst: 'Generational legacy mess',
    ultimate: 'Ultimate King of Mess',
  },
};

/** Upstream `getQualityLevel`. */
export function qualityLevel(invertedScore: number): QualityLevel {
  for (let i = QUALITY_LEVELS.length - 1; i >= 0; i--) {
    const level = QUALITY_LEVELS[i];
    if (level && invertedScore >= level.minScore) return level.key;
  }
  return 'clean';
}

const SCORE_COMMENTS: Record<ReportLocale, readonly string[]> = {
  zh: [
    '如沐春风，仿佛被天使亲吻过',
    '清新宜人，初闻像早晨的露珠',
    '略带清香，偶尔飘过一丝酸爽',
    '有点臭味，但还不至于熏死人',
    '臭气扑鼻，建议佩戴口罩阅读',
    '毒气缭绕，代码审查犹如酷刑',
    '熏天臭气，维护者已开始咳血',
    '生化危机，接手前请立好遗嘱',
    '核废料现场，需穿防护服维护',
    '厄难级毒瘤，看一眼减寿十年',
  ],
  en: [
    'Like a spring breeze, code kissed by angels—heals your soul',
    'Fresh and pleasant, like morning dew—almost makes you want to refactor for fun',
    'A hint of fragrance, sometimes a whiff of funk—still safe to touch',
    'A bit smelly, but not lethal—just hold your nose and keep going',
    'Stench hits you, mask recommended—read at your own risk',
    'Toxic fumes everywhere, code review is torture—bring snacks and tissues',
    'Stench fills the air, maintainers coughing blood—pray for mercy',
    'Biohazard zone, write your will before taking over—may luck be with you',
    'Nuclear waste site, bring a hazmat suit—every edit is a gamble',
    'Disaster level tumor, every glance shortens your life by ten years—run while you can',
  ],
};

/** Upstream `getScoreComment`. */
export function scoreComment(invertedScore: number, locale: ReportLocale): string {
  const range = Math.min(Math.floor(invertedScore / 10), 9);
  return SCORE_COMMENTS[locale][Math.max(range, 0)] as string;
}

export const METRIC_NAMES: Record<ReportLocale, Record<string, string>> = {
  zh: {
    cyclomatic_complexity: '循环复杂度',
    cognitive_complexity: '认知复杂度',
    nesting_depth: '嵌套深度',
    function_length: '函数长度',
    file_length: '文件长度',
    parameter_count: '参数数量',
    comment_ratio: '注释比例',
    naming_convention: '命名规范',
    error_handling: '错误处理',
    code_duplication: '代码重复',
    structure_analysis: '结构分析',
  },
  en: {
    cyclomatic_complexity: 'Cyclomatic Complexity',
    cognitive_complexity: 'Cognitive Complexity',
    nesting_depth: 'Nesting Depth',
    function_length: 'Function Length',
    file_length: 'File Length',
    parameter_count: 'Parameter Count',
    comment_ratio: 'Comment Ratio',
    naming_convention: 'Naming Convention',
    error_handling: 'Error Handling',
    code_duplication: 'Code Duplication',
    structure_analysis: 'Structure Analysis',
  },
};
