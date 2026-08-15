/**
 * Content model for the course.
 *
 * Note for the .NET reader: this file is the moral equivalent of a folder full of
 * POCOs / DTOs. In C# you'd write `public sealed record CompareBlock(...)`.
 * In TypeScript these types are *erased* at runtime — they exist only to make the
 * compiler yell at you. There is no `typeof CompareBlock` at runtime, no reflection,
 * no attributes. See module `types-and-dtos` for why that changes how you validate.
 */

export type Lang = "csharp" | "ts";

/** A prose paragraph. Supports a tiny markdown subset: **bold**, `code`, [text](url). */
export interface ProseBlock {
  kind: "prose";
  text: string;
}

/** A heading inside a lesson. */
export interface HeadingBlock {
  kind: "heading";
  text: string;
}

/** Bullet list. */
export interface ListBlock {
  kind: "list";
  ordered?: boolean;
  items: string[];
}

/** Single code sample. */
export interface CodeBlock {
  kind: "code";
  lang: Lang | "bash" | "json" | "text";
  title?: string;
  code: string;
}

/** The centrepiece: C# on the left, TypeScript on the right. */
export interface CompareBlock {
  kind: "compare";
  title: string;
  /** One-line summary of what actually differs. Shown between the panes. */
  verdict?: string;
  csharp: { label: string; code: string };
  ts: { label: string; code: string };
  /** Bullet points explaining the mapping. */
  notes?: string[];
}

export type CalloutKind = "tip" | "gotcha" | "trap" | "info" | "dotnet";

/** Highlighted aside. `gotcha`/`trap` are the ones that bite .NET devs. */
export interface CalloutBlock {
  kind: "callout";
  variant: CalloutKind;
  title: string;
  body: string;
}

/** Mapping table, e.g. .NET concept -> Node/Bun equivalent. */
export interface TableBlock {
  kind: "table";
  title?: string;
  headers: string[];
  rows: string[][];
}

/** An interactive widget backed by a real server endpoint. */
export interface LiveBlock {
  kind: "live";
  demo: DemoId;
  title: string;
  description: string;
}

/** Drag-free ordering exercise: predict the output order. */
export interface PredictBlock {
  kind: "predict";
  title: string;
  code: string;
  lang: Lang;
  /** Correct output lines, in order. */
  answer: string[];
  /** Shuffled pool the learner picks from (must contain every answer line). */
  pool: string[];
  explain: string;
}

export type Block =
  | ProseBlock
  | HeadingBlock
  | ListBlock
  | CodeBlock
  | CompareBlock
  | CalloutBlock
  | TableBlock
  | LiveBlock
  | PredictBlock;

export type DemoId =
  | "event-loop"
  | "controller"
  | "validation"
  | "queue"
  | "sqlite"
  | "streams"
  | "cancellation"
  | "workers";

export interface QuizQuestion {
  id: string;
  prompt: string;
  /** Optional code shown above the options. */
  code?: string;
  lang?: Lang;
  options: string[];
  /** Index into `options`. */
  answer: number;
  explain: string;
}

export interface Lesson {
  id: string;
  title: string;
  /** Shown under the title in the sidebar and header. */
  tagline: string;
  icon: string;
  minutes: number;
  blocks: Block[];
  quiz: QuizQuestion[];
}
