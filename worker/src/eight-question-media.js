import COVERAGE from './eight_question_media.json';
import PICS from './pictures.json';
import { cleanMedia } from './media.js';

const media = COVERAGE.media.map(([t, u]) => cleanMedia({ t, u }));
const excluded = new Set(['custom_1795086658817', 'custom_cars']);
const reviews = Object.entries(COVERAGE.questions)
  .filter(([slug]) => !excluded.has(slug))
  .map(([slug, cards]) => [
    slug,
    new Map(cards.map(([uid, digest, question, answer, fixedText, previousMedia, audio]) =>
      [uid, { digest, question, answer, fixedText, previousMedia, audio }]))
  ]);

function fingerprint(question, answer) {
  const text = String(question || '') + '\0' + String(answer || '');
  let digest = 2166136261;
  for (let i = 0; i < text.length; i++) {
    digest = Math.imul(digest ^ text.charCodeAt(i), 16777619);
  }
  return digest >>> 0;
}

export function addShippedQuestionMedia(stored, rawQuestions) {
  for (const [slug, byId] of reviews) {
    const cards = Object.hasOwn(stored, slug) ? stored[slug] : rawQuestions(slug);
    if (!Array.isArray(cards) || !cards.length) continue;

    let changed = false;
    const updated = cards.map((card) => {
      const review = byId.get(card?.uid);
      if (!review || fingerprint(card.q, card.a) !== review.digest) return card;

      const seeded = Object.hasOwn(PICS, card.uid) ? PICS[card.uid] : [];
      // Only replace a saved URL if it is the exact one retired by this correction.
      const replaceQuestion = review.previousMedia?.qm && card.qm?.u === review.previousMedia.qm;
      const replaceAnswer = review.previousMedia?.am && card.am?.u === review.previousMedia.am;
      const qm = !card.noQm && (!card.qm || replaceQuestion) && !card.img && !card.video && !seeded[0] && media[review.question];
      const am = !card.noAm && (!card.am || replaceAnswer) && !seeded[1] && media[review.answer];
      const questionAudio = media[review.audio?.[0]];
      const answerAudio = media[review.audio?.[1]];
      const hasQuestionAudio = questionAudio?.t === 'audio' && card.qm?.t !== 'audio';
      const hasAnswerAudio = answerAudio?.t === 'audio' && card.am?.t !== 'audio';
      const extraAudio = hasQuestionAudio || hasAnswerAudio ? {
        ...(hasQuestionAudio ? { question: questionAudio } : {}),
        ...(hasAnswerAudio ? { answer: answerAudio } : {})
      } : null;
      if (!qm && !am && !replaceQuestion && !replaceAnswer && !review.fixedText && !extraAudio) return card;

      changed = true;
      const updatedCard = {
        ...card,
        ...(review.fixedText ? { q: review.fixedText } : {}),
        ...(qm ? { qm: { ...qm } } : {}),
        ...(am ? { am: { ...am } } : {}),
        ...(extraAudio ? { extraAudio } : {})
      };
      if (replaceQuestion && !qm) delete updatedCard.qm;
      if (replaceAnswer && !am) delete updatedCard.am;
      return updatedCard;
    });
    if (changed) stored[slug] = updated;
  }
}
