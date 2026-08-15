import type { Lesson } from "./types.ts";
import { runtime } from "./01-runtime.ts";
import { tooling } from "./02-tooling.ts";
import { types } from "./03-types.ts";
import { controllers } from "./04-controllers.ts";
import { di } from "./05-di.ts";
import { async } from "./06-async.ts";
import { queues } from "./07-queues.ts";
import { data } from "./08-data.ts";
import { testing } from "./09-testing.ts";
import { production } from "./10-production.ts";

/** Ordered course outline. The array order is the curriculum order. */
export const lessons: readonly Lesson[] = [
  runtime,
  tooling,
  types,
  controllers,
  di,
  async,
  queues,
  data,
  testing,
  production,
];

export const lessonById = new Map(lessons.map((l) => [l.id, l]));

export const totalQuestions = lessons.reduce((n, l) => n + l.quiz.length, 0);

export type { Lesson };
