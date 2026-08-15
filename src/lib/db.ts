/**
 * Progress store + the demo `orders` table, on `bun:sqlite`.
 *
 * This is the same driver the Data Access lesson teaches, and the SQL playground
 * demo queries these very tables.
 */
import { Database } from "bun:sqlite";

export const db = new Database(process.env.DATABASE_PATH ?? "course.db", {
  create: true,
});

db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

db.run(`
  CREATE TABLE IF NOT EXISTS answers (
    user_id     TEXT NOT NULL,
    lesson_id   TEXT NOT NULL,
    question_id TEXT NOT NULL,
    correct     INTEGER NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 1,
    answered_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, question_id)
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS orders (
    id          TEXT PRIMARY KEY,
    sku         TEXT NOT NULL,
    quantity    INTEGER NOT NULL,
    customer    TEXT NOT NULL,
    total       REAL NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

db.run("CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer)");

// ---------------------------------------------------------------------------
// Seed a little data so the SQL playground has something to query.
// ---------------------------------------------------------------------------
const seedCount = db
  .query<{ n: number }, []>("SELECT count(*) AS n FROM orders")
  .get()!.n;

if (seedCount === 0) {
  const insert = db.prepare(
    `INSERT INTO orders (id, sku, quantity, customer, total, created_at)
     VALUES ($id, $sku, $qty, $cust, $total, datetime('now', $offset))`,
  );

  const skus = ["KEYBOARD-87", "MOUSE-PRO", "MONITOR-27", "DOCK-TB4", "CABLE-USB-C"];
  const customers = ["acme", "globex", "initech", "umbrella"];
  const prices: Record<string, number> = {
    "KEYBOARD-87": 129.0,
    "MOUSE-PRO": 79.5,
    "MONITOR-27": 349.0,
    "DOCK-TB4": 219.9,
    "CABLE-USB-C": 14.25,
  };

  // A transaction — atomic, and much faster than 40 separate commits.
  const seed = db.transaction(() => {
    for (let i = 0; i < 40; i++) {
      const sku = skus[i % skus.length]!;
      const qty = (i % 4) + 1;
      insert.run({
        $id: `ord_${String(i + 1).padStart(3, "0")}`,
        $sku: sku,
        $qty: qty,
        $cust: customers[i % customers.length]!,
        $total: Number((prices[sku]! * qty).toFixed(2)),
        $offset: `-${i} days`,
      });
    }
  });
  seed();
}

// ---------------------------------------------------------------------------
// Progress queries (prepared once, reused — the point of prepared statements)
// ---------------------------------------------------------------------------
const upsertAnswer = db.prepare(`
  INSERT INTO answers (user_id, lesson_id, question_id, correct, attempts)
  VALUES ($user, $lesson, $question, $correct, 1)
  ON CONFLICT (user_id, question_id) DO UPDATE SET
    correct     = max(answers.correct, excluded.correct),
    attempts    = answers.attempts + 1,
    answered_at = datetime('now')
`);

const selectProgress = db.query<
  { lesson_id: string; question_id: string; correct: number; attempts: number },
  [string]
>("SELECT lesson_id, question_id, correct, attempts FROM answers WHERE user_id = ?");

const deleteProgress = db.prepare("DELETE FROM answers WHERE user_id = ?");

export interface AnswerRecord {
  lessonId: string;
  questionId: string;
  correct: boolean;
  attempts: number;
}

export function recordAnswer(
  userId: string,
  lessonId: string,
  questionId: string,
  correct: boolean,
): void {
  upsertAnswer.run({
    $user: userId,
    $lesson: lessonId,
    $question: questionId,
    $correct: correct ? 1 : 0,
  });
}

export function loadProgress(userId: string): AnswerRecord[] {
  return selectProgress.all(userId).map((r) => ({
    lessonId: r.lesson_id,
    questionId: r.question_id,
    correct: r.correct === 1,
    attempts: r.attempts,
  }));
}

export function resetProgress(userId: string): void {
  deleteProgress.run(userId);
}

export function closeDb(): void {
  db.close();
}
