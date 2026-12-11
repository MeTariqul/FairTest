import type {
  AttemptStatus,
  DifficultyLevel,
  ExamVisibilityMode,
  ProctoringConfig,
  QuestionType,
  RiskThresholds,
  ViolationType,
  ViolationWeights,
} from '../types/index';
import {
  calculateRiskScore,
  classifyRiskLevel,
  DEFAULT_PROCTORING_CONFIG,
  DEFAULT_THRESHOLDS,
  DEFAULT_WEIGHTS,
} from '../utils/examLogic';

export interface DemoQuestionSeed {
  question_type: QuestionType;
  text: string;
  options: string[];
  correct_option: number;
  accepted_answers: string[];
  marks: number;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
}

export interface DemoClassSpec {
  id: string;
  name: string;
  subject: string;
  section: string;
  description: string;
  join_code: string;
  exam_type: string;
}

export interface DemoExamCreatePayload {
  title: string;
  subject: string;
  description: string;
  duration_minutes: number;
  start_time: string;
  end_time: string;
  max_violations: number;
  require_webcam: boolean;
  proctoring_config: ProctoringConfig;
  visibility_mode: ExamVisibilityMode;
  class_ids: string[];
  results_published: boolean;
  passing_percentage: number;
  access_code?: string;
  pool_count?: number;
  weights: ViolationWeights;
  risk_thresholds: RiskThresholds;
}

export interface DemoExamSeed {
  payload: DemoExamCreatePayload;
  questions: DemoQuestionSeed[];
}

export const DEMO_CLASS_SPECS: DemoClassSpec[] = [
  {
    id: 'CLS-OS301',
    name: 'CS-301 · Operating Systems',
    subject: 'Operating Systems',
    section: 'Fall 2026 — Section A',
    description:
      'Core undergraduate systems cohort for midterm, camera-optional practice, and upcoming quizzes.',
    join_code: 'OS301A',
    exam_type: 'Class-Based + Multi-Class + Upcoming',
  },
  {
    id: 'CLS-DB204',
    name: 'CS-204 · Database Systems',
    subject: 'Database Systems',
    section: 'Fall 2026 — Section B',
    description:
      'Relational algebra, indexing, and ACID transactions cohort (Access Code: DB2026).',
    join_code: 'DB204B',
    exam_type: 'Random Pool + Access Code + Held + Closed Archive',
  },
  {
    id: 'CLS-SEC410',
    name: 'CS-410 · Web & Network Security',
    subject: 'Web Security',
    section: 'Lab Cohort C',
    description: 'Dedicated practical lab unlocked with Class ID & Join Code.',
    join_code: 'SEC410C',
    exam_type: 'Zoom-Style Join (Class ID + Join Code)',
  },
  {
    id: 'CLS-ALG310',
    name: 'CS-310 · Algorithms & Data Structures',
    subject: 'Data Structures & Algorithms',
    section: 'Honors Cohort D',
    description:
      'Multi-topic diagnostic assessment cohort showcasing Study Guide mastery & analytics.',
    join_code: 'ALG310D',
    exam_type: 'Multi-Topic Study Guide Diagnostic',
  },
];

export const DEMO_QUESTION_BANK: DemoQuestionSeed[] = [
  // Operating Systems (5)
  {
    question_type: 'mcq',
    text: 'Which scheduling algorithm can suffer from the convoy effect when a CPU-bound process runs ahead of I/O-bound processes?',
    options: [
      'First-Come, First-Served (FCFS)',
      'Shortest Remaining Time First',
      'Round Robin',
      'Multilevel Feedback Queue',
    ],
    correct_option: 0,
    accepted_answers: [],
    marks: 2,
    subject: 'Operating Systems',
    topic: 'CPU Scheduling',
    difficulty: 'medium',
  },
  {
    question_type: 'true_false',
    text: 'Virtual memory allows a process to execute even if its entire address space is not loaded in physical RAM.',
    options: ['True', 'False'],
    correct_option: 0,
    accepted_answers: [],
    marks: 1,
    subject: 'Operating Systems',
    topic: 'Memory Management',
    difficulty: 'easy',
  },
  {
    question_type: 'short_answer',
    text: 'What acronym names the hardware cache storing recent virtual-to-physical page translations?',
    options: [],
    correct_option: -1,
    accepted_answers: ['TLB', 'Translation Lookaside Buffer'],
    marks: 2,
    subject: 'Operating Systems',
    topic: 'Paging',
    difficulty: 'medium',
  },
  {
    question_type: 'mcq',
    text: 'Which page replacement anomaly causes page faults to increase when a process is allocated more physical frames?',
    options: [
      'Thrashing',
      'Belady’s Anomaly',
      'Internal Fragmentation',
      'Priority Inversion',
    ],
    correct_option: 1,
    accepted_answers: [],
    marks: 2,
    subject: 'Operating Systems',
    topic: 'Memory Management',
    difficulty: 'hard',
  },
  {
    question_type: 'true_false',
    text: 'In a spinlock implementation, waiting threads yield the CPU immediately rather than busy-waiting.',
    options: ['True', 'False'],
    correct_option: 1,
    accepted_answers: [],
    marks: 1,
    subject: 'Operating Systems',
    topic: 'Synchronization',
    difficulty: 'easy',
  },

  // Database Systems (5)
  {
    question_type: 'mcq',
    text: 'Which isolation level prevents dirty reads and non-repeatable reads, while still permitting phantom reads in standard SQL?',
    options: ['Read Uncommitted', 'Read Committed', 'Repeatable Read', 'Serializable'],
    correct_option: 2,
    accepted_answers: [],
    marks: 2,
    subject: 'Database Systems',
    topic: 'Transactions',
    difficulty: 'hard',
  },
  {
    question_type: 'true_false',
    text: 'A B+ Tree stores all record pointers in leaf nodes linked sequentially for fast range scans.',
    options: ['True', 'False'],
    correct_option: 0,
    accepted_answers: [],
    marks: 1,
    subject: 'Database Systems',
    topic: 'Indexing',
    difficulty: 'easy',
  },
  {
    question_type: 'short_answer',
    text: 'Which SQL clause filters grouped aggregate rows after a GROUP BY operation?',
    options: [],
    correct_option: -1,
    accepted_answers: ['HAVING'],
    marks: 2,
    subject: 'Database Systems',
    topic: 'SQL Queries',
    difficulty: 'medium',
  },
  {
    question_type: 'mcq',
    text: 'Which logging technique guarantees durability by writing log records to disk before dirty buffer pages are flushed?',
    options: [
      'Shadow Paging',
      'Write-Ahead Logging (WAL)',
      'Two-Phase Locking',
      'Multiversion Read Consistency',
    ],
    correct_option: 1,
    accepted_answers: [],
    marks: 2,
    subject: 'Database Systems',
    topic: 'Storage Engines',
    difficulty: 'medium',
  },
  {
    question_type: 'true_false',
    text: 'Every relation in Boyce-Codd Normal Form (BCNF) is automatically in Third Normal Form (3NF).',
    options: ['True', 'False'],
    correct_option: 0,
    accepted_answers: [],
    marks: 1,
    subject: 'Database Systems',
    topic: 'Normalization',
    difficulty: 'medium',
  },

  // Web Security (5)
  {
    question_type: 'mcq',
    text: 'Which HTTP response header instructs browsers to prevent clickjacking inside third-party iframes?',
    options: [
      'Content-Security-Policy: frame-ancestors',
      'Access-Control-Allow-Origin',
      'Cache-Control: no-store',
      'Strict-Transport-Security',
    ],
    correct_option: 0,
    accepted_answers: [],
    marks: 2,
    subject: 'Web Security',
    topic: 'Browser Security',
    difficulty: 'medium',
  },
  {
    question_type: 'true_false',
    text: 'Prepared statements (parameterized queries) prevent SQL injection by separating SQL structure from user-supplied parameters.',
    options: ['True', 'False'],
    correct_option: 0,
    accepted_answers: [],
    marks: 1,
    subject: 'Web Security',
    topic: 'Injection Defense',
    difficulty: 'easy',
  },
  {
    question_type: 'short_answer',
    text: 'What acronym describes Cross-Site Request Forgery attacks where an authenticated browser sends unintended state-changing requests?',
    options: [],
    correct_option: -1,
    accepted_answers: ['CSRF', 'XSRF'],
    marks: 2,
    subject: 'Web Security',
    topic: 'Session Security',
    difficulty: 'hard',
  },
  {
    question_type: 'mcq',
    text: 'Which password hashing function is specifically designed to be memory-hard against GPU brute-force cracking?',
    options: ['SHA-256', 'MD5', 'Argon2id', 'HMAC-SHA1'],
    correct_option: 2,
    accepted_answers: [],
    marks: 2,
    subject: 'Web Security',
    topic: 'Cryptography',
    difficulty: 'hard',
  },
  {
    question_type: 'true_false',
    text: 'HTTPS encrypts payload data in transit, making client-side input sanitization unnecessary.',
    options: ['True', 'False'],
    correct_option: 1,
    accepted_answers: [],
    marks: 1,
    subject: 'Web Security',
    topic: 'Browser Security',
    difficulty: 'easy',
  },

  // Data Structures & Algorithms (5)
  {
    question_type: 'mcq',
    text: 'What is the worst-case time complexity of searching for an element in a balanced Binary Search Tree (such as an AVL tree)?',
    options: ['O(1)', 'O(log n)', 'O(n)', 'O(n log n)'],
    correct_option: 1,
    accepted_answers: [],
    marks: 2,
    subject: 'Data Structures & Algorithms',
    topic: 'Trees',
    difficulty: 'easy',
  },
  {
    question_type: 'true_false',
    text: 'Breadth-First Search (BFS) uses a FIFO queue and finds shortest paths in unweighted graphs.',
    options: ['True', 'False'],
    correct_option: 0,
    accepted_answers: [],
    marks: 1,
    subject: 'Data Structures & Algorithms',
    topic: 'Graph Traversal',
    difficulty: 'easy',
  },
  {
    question_type: 'short_answer',
    text: 'Which sorting algorithm achieves O(n log n) worst-case time and divides the array in half before merging sorted halves?',
    options: [],
    correct_option: -1,
    accepted_answers: ['Merge Sort', 'Mergesort'],
    marks: 2,
    subject: 'Data Structures & Algorithms',
    topic: 'Sorting',
    difficulty: 'medium',
  },
  {
    question_type: 'mcq',
    text: 'Which dynamic programming property indicates that an optimal global solution can be built from optimal subproblem solutions?',
    options: [
      'Greedy Choice',
      'Optimal Substructure',
      'Amortized Balance',
      'Topological Ordering',
    ],
    correct_option: 1,
    accepted_answers: [],
    marks: 2,
    subject: 'Data Structures & Algorithms',
    topic: 'Dynamic Programming',
    difficulty: 'hard',
  },
  {
    question_type: 'short_answer',
    text: 'Name the top-down dynamic programming technique that caches recursive subproblem outputs.',
    options: [],
    correct_option: -1,
    accepted_answers: ['Memoization'],
    marks: 2,
    subject: 'Data Structures & Algorithms',
    topic: 'Dynamic Programming',
    difficulty: 'medium',
  },
];

export function buildDemoExamSpecs(
  classIds: {
    os: string;
    db: string;
    sec: string;
    alg: string;
  },
  nowMs = Date.now(),
): DemoExamSeed[] {
  const openStartIso = new Date(nowMs - 600_000).toISOString();
  const openEndIso = new Date(nowMs + 14 * 86_400_000).toISOString();
  const upcomingStartIso = new Date(nowMs + 86_400_000).toISOString();
  const upcomingEndIso = new Date(nowMs + 10 * 86_400_000).toISOString();
  const closedStartIso = new Date(nowMs - 10 * 86_400_000).toISOString();
  const closedEndIso = new Date(nowMs - 2 * 86_400_000).toISOString();

  return [
    {
      payload: {
        title: 'CS-301: Operating Systems Midterm (Class-Based)',
        subject: 'Operating Systems',
        description:
          'Class-scoped midterm covering CPU scheduling, deadlocks, and virtual memory. Mandatory webcam + all 6 proctoring checks.',
        duration_minutes: 25,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 3,
        require_webcam: true,
        proctoring_config: DEFAULT_PROCTORING_CONFIG,
        visibility_mode: 'classes',
        class_ids: [classIds.os],
        results_published: true,
        passing_percentage: 50,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which condition is NOT one of the four Coffman conditions required for deadlock?',
          options: [
            'Mutual Exclusion',
            'Hold and Wait',
            'Preemptive Scheduling',
            'Circular Wait',
          ],
          correct_option: 2,
          accepted_answers: [],
          marks: 2,
          subject: 'Operating Systems',
          topic: 'Deadlocks',
          difficulty: 'medium',
        },
        {
          question_type: 'true_false',
          text: 'A mutex lock enforces ownership so only the thread that acquired it can release it.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 1,
          subject: 'Operating Systems',
          topic: 'Synchronization',
          difficulty: 'easy',
        },
        {
          question_type: 'short_answer',
          text: 'Name the CPU hardware register that holds the base physical address of the current page table on x86.',
          options: [],
          correct_option: -1,
          accepted_answers: ['CR3', 'Control Register 3'],
          marks: 2,
          subject: 'Operating Systems',
          topic: 'Paging',
          difficulty: 'hard',
        },
      ],
    },
    {
      payload: {
        title: 'CS-301: Algorithms Practice Assessment (Class-Based · Camera Optional)',
        subject: 'Data Structures & Algorithms',
        description:
          'Class-based practice assessment for CS-301 (Operating Systems) with browser monitoring only (camera optional).',
        duration_minutes: 15,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 4,
        require_webcam: false,
        proctoring_config: {
          ...DEFAULT_PROCTORING_CONFIG,
          detect_no_face: false,
          detect_multiple_faces: false,
          detect_face_match: false,
        },
        visibility_mode: 'classes',
        class_ids: [classIds.os],
        results_published: true,
        passing_percentage: 60,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which data structure follows Last-In, First-Out (LIFO) ordering for function call frames?',
          options: ['Queue', 'Stack', 'Hash Table', 'Min Heap'],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Linear Structures',
          difficulty: 'easy',
        },
        {
          question_type: 'true_false',
          text: 'Binary search requires the input array to be sorted prior to lookup.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 1,
          subject: 'Data Structures & Algorithms',
          topic: 'Searching',
          difficulty: 'easy',
        },
        {
          question_type: 'short_answer',
          text: 'What is the average-case lookup time complexity in Big-O notation for a well-sized hash table?',
          options: [],
          correct_option: -1,
          accepted_answers: ['O(1)', 'Constant'],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Hashing',
          difficulty: 'medium',
        },
      ],
    },
    {
      payload: {
        title: 'CS-410: Web Security Practical (Class ID + Join Code)',
        subject: 'Web Security',
        description:
          'Unlocked exclusively via Class ID (CLS-SEC410) and Join Code (SEC410C) from Sign In or Available Exams.',
        duration_minutes: 20,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 3,
        require_webcam: true,
        proctoring_config: DEFAULT_PROCTORING_CONFIG,
        visibility_mode: 'class_code',
        class_ids: [classIds.sec],
        results_published: true,
        passing_percentage: 60,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which cookie attribute prevents client-side JavaScript (document.cookie) from reading a session token?',
          options: ['SameSite=Lax', 'HttpOnly', 'Path=/', 'Max-Age'],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Web Security',
          topic: 'Cookies & Auth',
          difficulty: 'medium',
        },
        {
          question_type: 'true_false',
          text: 'Row-Level Security (RLS) policies enforce authorization directly inside PostgreSQL even when queried from a browser client.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 1,
          subject: 'Web Security',
          topic: 'Access Control',
          difficulty: 'easy',
        },
        {
          question_type: 'short_answer',
          text: 'What acronym refers to injecting untrusted scripts into web pages viewed by other users?',
          options: [],
          correct_option: -1,
          accepted_answers: ['XSS', 'Cross-Site Scripting'],
          marks: 2,
          subject: 'Web Security',
          topic: 'Browser Security',
          difficulty: 'medium',
        },
      ],
    },
    {
      payload: {
        title: 'CS-204: Database Systems Pool Exam (Access Code + Held Review)',
        subject: 'Database Systems',
        description:
          'Demonstrates random 3-of-4 question pooling, Access Code (DB2026), and teacher-held grade publication.',
        duration_minutes: 30,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 3,
        require_webcam: true,
        proctoring_config: DEFAULT_PROCTORING_CONFIG,
        visibility_mode: 'classes',
        class_ids: [classIds.db],
        results_published: false,
        passing_percentage: 55,
        access_code: 'DB2026',
        pool_count: 3,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which ACID property guarantees that committed transactions survive power loss or system crashes?',
          options: ['Atomicity', 'Consistency', 'Isolation', 'Durability'],
          correct_option: 3,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Transactions',
          difficulty: 'easy',
        },
        {
          question_type: 'mcq',
          text: 'Which normal form eliminates transitive dependencies on non-prime attributes?',
          options: ['1NF', '2NF', '3NF', 'Unnormalized'],
          correct_option: 2,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Normalization',
          difficulty: 'medium',
        },
        {
          question_type: 'true_false',
          text: 'A foreign key constraint guarantees referential integrity between child and parent tables.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 1,
          subject: 'Database Systems',
          topic: 'Constraints',
          difficulty: 'easy',
        },
        {
          question_type: 'short_answer',
          text: 'What command removes all rows from a table while keeping its schema and is typically much faster than an unfiltered DELETE?',
          options: [],
          correct_option: -1,
          accepted_answers: ['TRUNCATE', 'TRUNCATE TABLE'],
          marks: 2,
          subject: 'Database Systems',
          topic: 'SQL Queries',
          difficulty: 'medium',
        },
      ],
    },
    {
      payload: {
        title: 'CS-301: Concurrency & Deadlocks Quiz (Upcoming Schedule)',
        subject: 'Operating Systems',
        description:
          'Scheduled future assessment demonstrating upcoming window lock until start time opens.',
        duration_minutes: 20,
        start_time: upcomingStartIso,
        end_time: upcomingEndIso,
        max_violations: 3,
        require_webcam: true,
        proctoring_config: DEFAULT_PROCTORING_CONFIG,
        visibility_mode: 'classes',
        class_ids: [classIds.os],
        results_published: true,
        passing_percentage: 50,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which synchronization primitive tracks available resource units using wait() and signal() operations?',
          options: ['Semaphore', 'Spinlock only', 'Interrupt vector', 'Page frame'],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Operating Systems',
          topic: 'Synchronization',
          difficulty: 'easy',
        },
        {
          question_type: 'true_false',
          text: 'Banker’s algorithm is used for deadlock avoidance by checking safe resource allocation states.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 1,
          subject: 'Operating Systems',
          topic: 'Deadlocks',
          difficulty: 'medium',
        },
      ],
    },
    {
      payload: {
        title: 'CS-204: SQL Indexing & Transactions Archive (Closed Window)',
        subject: 'Database Systems',
        description:
          'Ended assessment window demonstrating closed-state locking and historical grade/analytics review.',
        duration_minutes: 20,
        start_time: closedStartIso,
        end_time: closedEndIso,
        max_violations: 3,
        require_webcam: false,
        proctoring_config: {
          ...DEFAULT_PROCTORING_CONFIG,
          detect_no_face: false,
          detect_multiple_faces: false,
          detect_face_match: false,
        },
        visibility_mode: 'classes',
        class_ids: [classIds.db],
        results_published: true,
        passing_percentage: 60,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Which index structure supports equality lookups in O(1) expected time without preserving range order?',
          options: ['B+ Tree Index', 'Hash Index', 'R-Tree Index', 'Bitmap Index'],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Indexing',
          difficulty: 'easy',
        },
        {
          question_type: 'true_false',
          text: 'Dirty reads occur when a transaction reads uncommitted changes written by another active transaction.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Transactions',
          difficulty: 'medium',
        },
        {
          question_type: 'short_answer',
          text: 'What SQL keyword pairs with ORDER BY to return the highest-scoring rows in descending order?',
          options: [],
          correct_option: -1,
          accepted_answers: ['DESC'],
          marks: 2,
          subject: 'Database Systems',
          topic: 'SQL Queries',
          difficulty: 'easy',
        },
        {
          question_type: 'mcq',
          text: 'Which concurrency control protocol prevents cascading aborts by holding exclusive locks until commit?',
          options: [
            'Basic Timestamp Ordering',
            'Strict Two-Phase Locking',
            'Optimistic Validation',
            'Read Uncommitted',
          ],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Transactions',
          difficulty: 'hard',
        },
      ],
    },
    {
      payload: {
        title: 'CS-301 & CS-204: Joint Systems Reliability Exam (Multi-Class · Custom Weights)',
        subject: 'Operating Systems',
        description:
          'Assigned to both CS-301 and CS-204 with custom risk weights, custom thresholds (Medium >=5, High >=10), and fullscreen guard disabled.',
        duration_minutes: 20,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 5,
        require_webcam: true,
        proctoring_config: {
          ...DEFAULT_PROCTORING_CONFIG,
          detect_fullscreen_exit: false,
        },
        visibility_mode: 'classes',
        class_ids: [classIds.os, classIds.db],
        results_published: true,
        passing_percentage: 60,
        weights: {
          tab_switch: 5,
          exit_fullscreen: 2,
          no_face: 3,
          multiple_faces: 5,
          copy_paste: 3,
          face_mismatch: 6,
          mouse_anomaly: 3,
        },
        risk_thresholds: {
          low_max: 4,
          medium_max: 9,
        },
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'Why do storage engines use fsync() before acknowledging a transaction commit?',
          options: [
            'To flush OS page cache buffers to non-volatile disk storage',
            'To compress SQL query plans',
            'To release thread mutexes',
            'To bypass the TLB',
          ],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Operating Systems',
          topic: 'Storage I/O',
          difficulty: 'medium',
        },
        {
          question_type: 'true_false',
          text: 'Checkpointing reduces crash recovery time by bounding how far back the write-ahead log must be replayed.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Database Systems',
          topic: 'Storage Engines',
          difficulty: 'easy',
        },
        {
          question_type: 'short_answer',
          text: 'What state occurs when two database transactions wait indefinitely for locks held by each other?',
          options: [],
          correct_option: -1,
          accepted_answers: ['Deadlock'],
          marks: 2,
          subject: 'Operating Systems',
          topic: 'Deadlocks',
          difficulty: 'easy',
        },
      ],
    },
    {
      payload: {
        title: 'CS-310: Algorithms & Complexity Diagnostic (Study Guide Showcase)',
        subject: 'Data Structures & Algorithms',
        description:
          'Balanced diagnostic across Dynamic Programming, Graph Traversal, and Hash Tables covering Easy, Medium, and Hard prompts.',
        duration_minutes: 30,
        start_time: openStartIso,
        end_time: openEndIso,
        max_violations: 3,
        require_webcam: false,
        proctoring_config: {
          ...DEFAULT_PROCTORING_CONFIG,
          detect_no_face: false,
          detect_multiple_faces: false,
          detect_face_match: false,
        },
        visibility_mode: 'classes',
        class_ids: [classIds.alg],
        results_published: true,
        passing_percentage: 60,
        weights: DEFAULT_WEIGHTS,
        risk_thresholds: DEFAULT_THRESHOLDS,
      },
      questions: [
        {
          question_type: 'mcq',
          text: 'What is the time complexity of Bellman-Ford on a graph with V vertices and E edges?',
          options: ['O(V + E)', 'O(V * E)', 'O(E log V)', 'O(V^3)'],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Dynamic Programming',
          difficulty: 'hard',
        },
        {
          question_type: 'short_answer',
          text: 'Name the top-down dynamic programming technique that caches recursive subproblem outputs.',
          options: [],
          correct_option: -1,
          accepted_answers: ['Memoization'],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Dynamic Programming',
          difficulty: 'medium',
        },
        {
          question_type: 'mcq',
          text: 'Which traversal guarantees the shortest unweighted path length from a source vertex?',
          options: [
            'Breadth-First Search',
            'Depth-First Search',
            'Topological Sort',
            'Kruskal MST',
          ],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Graph Traversal',
          difficulty: 'easy',
        },
        {
          question_type: 'true_false',
          text: 'Topological sorting is valid on directed graphs containing cycles.',
          options: ['True', 'False'],
          correct_option: 1,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Graph Traversal',
          difficulty: 'medium',
        },
        {
          question_type: 'mcq',
          text: 'Which collision resolution method stores colliding keys in per-bucket linked lists?',
          options: [
            'Separate Chaining',
            'Linear Probing',
            'Quadratic Probing',
            'Double Hashing',
          ],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Hash Tables & Sorting',
          difficulty: 'easy',
        },
        {
          question_type: 'true_false',
          text: 'Merge Sort guarantees O(n log n) worst-case running time regardless of input order.',
          options: ['True', 'False'],
          correct_option: 0,
          accepted_answers: [],
          marks: 2,
          subject: 'Data Structures & Algorithms',
          topic: 'Hash Tables & Sorting',
          difficulty: 'easy',
        },
      ],
    },
  ];
}

export function buildDemoEvidenceSvgDataUri(
  headline: string,
  subline: string,
  tone: 'amber' | 'red' = 'amber',
): string {
  const accent = tone === 'red' ? '#dc2626' : '#d97706';
  const bg = tone === 'red' ? '#1f1215' : '#1c1917';
  const safeHeadline = headline.replace(/[<>&"']/g, '');
  const safeSubline = subline.replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180"><rect width="320" height="180" fill="${bg}"/><rect x="10" y="10" width="300" height="160" rx="8" fill="none" stroke="${accent}" stroke-width="2" stroke-dasharray="6 4"/><circle cx="160" cy="68" r="24" fill="#334155"/><path d="M118 134c0-22 18-36 42-36s42 14 42 36" fill="#334155"/><rect x="18" y="18" width="124" height="22" rx="4" fill="${accent}"/><text x="26" y="33" font-family="monospace" font-size="11" font-weight="bold" fill="#ffffff">${safeHeadline}</text><text x="160" y="158" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#e2e8f0">${safeSubline}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export interface DemoQuestionRowInput {
  id: string;
  question_type: QuestionType;
  options: string[];
  marks: number;
  correct_option: number;
  accepted_answers: string[];
}

export interface DemoViolationSeed {
  type: ViolationType;
  detail: string;
  weight: number;
}

export interface DemoSnapshotSeed {
  face_count: number;
  status: ViolationType;
  violation_type: ViolationType;
  image_url: string;
}

export interface DemoAttemptScenario {
  questionIds: string[];
  answers: Record<string, number>;
  textAnswers: Record<string, string>;
  status: AttemptStatus;
  violations: DemoViolationSeed[];
  snapshots: DemoSnapshotSeed[];
  riskScore: number;
  riskLevel: 'low' | 'medium' | 'high';
  flaggedSuspicious: boolean;
  startTimeIso: string;
  submitTimeIso: string;
}

export type DemoAttemptProfile = 'diagnostic_mixed' | 'medium_archive' | 'high_risk_auto' | 'held_pool';

export function buildDemoAttemptScenarioForExam(params: {
  profile: DemoAttemptProfile;
  questions: DemoQuestionRowInput[];
  weights?: ViolationWeights;
  thresholds?: RiskThresholds;
  poolCount?: number;
  nowMs?: number;
}): DemoAttemptScenario {
  const nowMs = params.nowMs ?? Date.now();
  const weights = params.weights ?? DEFAULT_WEIGHTS;
  const thresholds = params.thresholds ?? DEFAULT_THRESHOLDS;

  const chosenQuestions =
    params.poolCount && params.poolCount > 0 && params.poolCount < params.questions.length
      ? params.questions.slice(0, params.poolCount)
      : params.questions;

  const questionIds = chosenQuestions.map((q) => q.id);
  const answers: Record<string, number> = {};
  const textAnswers: Record<string, string> = {};

  chosenQuestions.forEach((q, idx) => {
    const pickCorrect = (() => {
      if (params.profile === 'diagnostic_mixed') {
        // Leave index 3 unanswered, make indices 0 & 1 wrong (Dynamic Programming focus), rest right
        if (idx === 3) return 'skip' as const;
        return idx >= 2 ? ('correct' as const) : ('wrong' as const);
      }
      if (params.profile === 'medium_archive') {
        return idx !== 1 ? ('correct' as const) : ('wrong' as const);
      }
      if (params.profile === 'high_risk_auto') {
        return idx === 0 ? ('correct' as const) : ('wrong' as const);
      }
      return idx % 2 === 0 ? ('correct' as const) : ('wrong' as const);
    })();

    if (pickCorrect === 'skip') return;

    if (q.question_type === 'short_answer') {
      textAnswers[q.id] =
        pickCorrect === 'correct'
          ? q.accepted_answers[0] || 'answer'
          : 'unverified draft response';
    } else {
      const optionCount = Math.max(2, q.options.length);
      answers[q.id] =
        pickCorrect === 'correct'
          ? q.correct_option
          : (q.correct_option + 1) % optionCount;
    }
  });

  const violations: DemoViolationSeed[] = [];
  const snapshots: DemoSnapshotSeed[] = [];

  if (params.profile === 'medium_archive') {
    violations.push(
      {
        type: 'tab_switch',
        detail: 'Document hidden / switched away from exam window (demo event)',
        weight: weights.tab_switch,
      },
      {
        type: 'exit_fullscreen',
        detail: 'Exited fullscreen monitor briefly (demo event)',
        weight: weights.exit_fullscreen,
      },
      {
        type: 'copy_paste',
        detail: 'Blocked clipboard copy shortcut Ctrl+C (demo event)',
        weight: weights.copy_paste,
      },
    );
    snapshots.push({
      face_count: 1,
      status: 'tab_switch',
      violation_type: 'tab_switch',
      image_url: buildDemoEvidenceSvgDataUri('FLAGGED: TAB SWITCH', 'Window focus lost briefly', 'amber'),
    });
  } else if (params.profile === 'high_risk_auto') {
    violations.push(
      {
        type: 'tab_switch',
        detail: 'Switched away from monitored exam tab (demo event 1/4)',
        weight: weights.tab_switch,
      },
      {
        type: 'exit_fullscreen',
        detail: 'Exited enforced fullscreen exam container (demo event 2/4)',
        weight: weights.exit_fullscreen,
      },
      {
        type: 'multiple_faces',
        detail: 'Detected 2 faces in webcam frame during active attempt (demo event 3/4)',
        weight: weights.multiple_faces,
      },
      {
        type: 'face_mismatch',
        detail: 'Live frame diverged from registered multi-angle profile (demo event 4/4)',
        weight: weights.face_mismatch,
      },
    );
    snapshots.push(
      {
        face_count: 0,
        status: 'no_face',
        violation_type: 'no_face',
        image_url: buildDemoEvidenceSvgDataUri('FLAGGED: NO FACE', 'Seat momentarily empty', 'red'),
      },
      {
        face_count: 1,
        status: 'face_mismatch',
        violation_type: 'face_mismatch',
        image_url: buildDemoEvidenceSvgDataUri('FLAGGED: MISMATCH', 'Face descriptor distance 0.78', 'red'),
      },
    );
  }

  const riskScore = calculateRiskScore(
    violations.map((v) => ({type: v.type})),
    weights,
  );
  const riskLevel = classifyRiskLevel(riskScore, thresholds.low_max, thresholds.medium_max);
  const flaggedSuspicious = riskLevel !== 'low' || violations.length >= 2;

  const offsetDays =
    params.profile === 'medium_archive'
      ? 4
      : params.profile === 'high_risk_auto'
        ? 2
        : params.profile === 'diagnostic_mixed'
          ? 1
          : 0.2;
  const startMs = Math.round(nowMs - offsetDays * 86_400_000);
  const submitMs = startMs + 14 * 60_000;

  return {
    questionIds,
    answers,
    textAnswers,
    status: params.profile === 'high_risk_auto' ? 'auto_submitted' : 'submitted',
    violations,
    snapshots,
    riskScore,
    riskLevel,
    flaggedSuspicious,
    startTimeIso: new Date(startMs).toISOString(),
    submitTimeIso: new Date(submitMs).toISOString(),
  };
}
