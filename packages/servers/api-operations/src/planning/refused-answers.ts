import { interleave, isUnder, type JsonObject } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { AnswerRefusal, type Question, type RefusedAnswer } from "./types.js";

const { errors, refs, texts } = planningConfig;
const names = refs.replies;

export function refusedAnswers(answers: readonly RefusedAnswer[], reply: JsonObject): AnswerRefusal {
  const message = answers.map(({ refs: named, says }) => interleave(errors.answers_refused.parts, [named.join(texts.list_separator), says.endsWith(texts.sentence_end) ? says : says + texts.sentence_end])).join(texts.sentence_separator);
  const facts = Object.fromEntries(answers.filter((answer) => Object.keys(answer.facts).length > 0).map((answer) => [answer.refs.join(texts.list_separator), answer.facts]));
  return new AnswerRefusal(errors.answers_refused.code, message, answers[0]!, { ...(Object.keys(facts).length ? { [names.refused_answers]: facts } : {}), [names.reply]: reply });
}

export function answerRefusal(answer: RefusedAnswer): AnswerRefusal {
  return refusedAnswers([answer], {});
}

export function standing(refused: readonly AnswerRefusal[]): readonly RefusedAnswer[] {
  const wrong = new Set(refused.flatMap(({ answer }) => answer.refs));
  const all = refused.map(({ answer }) => answer);
  const own = all.filter(({ rests_on: other }) => other === undefined || !wrong.has(other));
  return own.length ? own : all;
}

export function opensUnder(key: string, refused: readonly AnswerRefusal[]): boolean {
  return refused.some(({ answer }) => answer.refs.some((ref) => isUnder(key, ref) || key.startsWith(ref + refs.separator)));
}

export function openQuestions(questions: readonly Question[], refused: readonly RefusedAnswer[]): readonly Question[] {
  const wrong = refused.flatMap((answer) => answer.refs);
  return questions.filter((question) => !wrong.some((ref) => isUnder(question.ref, ref)));
}
