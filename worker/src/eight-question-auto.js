// Question pictures picked by scripts/auto_question_media.py (Arabic Wikipedia article named in the question,
// never the answer). Only fills questions that still have no question picture of any kind.
import AUTO from './eight_question_auto.json';
import PICS from './pictures.json';

function fingerprint(question, answer) {
  const text = String(question || '') + '\0' + String(answer || '');
  let digest = 2166136261;
  for (let i = 0; i < text.length; i++) digest = Math.imul(digest ^ text.charCodeAt(i), 16777619);
  return digest >>> 0;
}

export function addAutoQuestionMedia(stored, rawQuestions) {
  for (const [slug, byUid] of Object.entries(AUTO.items || {})) {
    const cards = Object.hasOwn(stored, slug) ? stored[slug] : rawQuestions(slug);
    if (!Array.isArray(cards) || !cards.length) continue;
    let changed = false;
    const updated = cards.map((card) => {
      const hit = card && byUid[card.uid];
      if (!hit || card.noQm || card.img || card.video || card.photo || (PICS[card.uid] || [])[0]) return card;
      // Replace only the exact retired placeholder; preserve other editor-selected images.
      if (card.qm && !(hit[2] && card.qm.t === 'image' && card.qm.u === hit[2])) return card;
      if (fingerprint(card.q, card.a) !== hit[0]) return card;
      changed = true;
      return { ...card, qm: { t: 'image', u: hit[1] } };
    });
    if (changed) stored[slug] = updated;
  }
}
