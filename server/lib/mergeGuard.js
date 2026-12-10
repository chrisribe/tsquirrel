'use strict';

// Merge guard — decides whether an article really belongs to a story.
//
// Convergence clustering matches on shared bigrams, so generic phrases
// ("heavyweight title", "shuts down", "sold out", "supreme court") glue
// unrelated events together. The guard is two-step and cheap:
//   1. Proper-name overlap between the article title and the story's titles
//      (story title + already-attached source titles). Shared name => attach.
//   2. No shared name => one yes/no LLM call ("same specific news event?").
//      LLM says no, or the call fails => do NOT attach.

const MERGE_GUARD_MODEL = process.env.TSQ_MERGE_GUARD_MODEL || 'deepseek/deepseek-v4-flash';
const OPENROUTER_BASE_URL = (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');

// Capitalised words that are not names: headline-case filler, generic news
// nouns, titles/roles, weekdays and months.
const GENERIC_CAPS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with', 'as', 'into',
  'over', 'after', 'before', 'amid', 'about', 'against', 'up', 'down', 'out', 'off', 'not', 'no', 'new', 'via', 'vs', 'v',
  'is', 'are', 'was', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'can', 'could', 'may', 'might', 'should', 'would',
  'he', 'she', 'it', 'they', 'we', 'you', 'i', 'his', 'her', 'its', 'their', 'our', 'your', 'my', 'this', 'that', 'these', 'those',
  'who', 'what', 'why', 'how', 'when', 'where', 'which', 'here', 'there', 'all', 'more', 'most', 'some', 'any',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'first', 'second', 'third', 'last',
  'says', 'said', 'say', 'report', 'reports', 'update', 'live', 'breaking', 'news', 'latest', 'exclusive', 'watch', 'video',
  'analysis', 'opinion', 'explainer', 'review', 'interview', 'photos', 'today', 'tonight', 'week', 'year', 'years', 'day', 'days',
  'months', 'month', 'time', 'times', 'big', 'top', 'best', 'worst',
  'president', 'presidents', 'minister', 'prime', 'pm', 'ceo', 'chief', 'leader', 'king', 'queen', 'prince', 'princess',
  'mr', 'mrs', 'ms', 'dr', 'sir', 'judge', 'senator', 'governor', 'mayor', 'police', 'court', 'supreme', 'government', 'state',
  'city', 'official', 'officials', 'man', 'woman', 'men', 'women', 'boy', 'girl', 'child', 'children', 'family', 'people',
  'title', 'heavyweight', 'win', 'wins', 'world', 'cup', 'league', 'final', 'deal', 'war', 'election', 'vote', 'law', 'laws',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
]);

// Light normalisation so "Colombian"/"Colombia", "Trump's"/"Trump",
// "Belgians"/"Belgian" compare equal.
function normalizeName(word) {
  let w = String(word || '').toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]s$/, '').replace(/['’]$/, '');
  if (w.length > 5) {
    for (const suffix of ['ians', 'ian', 'ans', 'an', 'ese', 'ish']) {
      if (w.endsWith(suffix) && w.length - suffix.length >= 4) {
        w = w.slice(0, -suffix.length);
        break;
      }
    }
  }
  if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  // Drop trailing vowels so "Colombia" and "Colomb(ian)" meet at "colomb".
  while (w.length > 4 && /[aeiouy]$/.test(w)) w = w.slice(0, -1);
  return w;
}

function headlineWords(title) {
  return (String(title || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) || [])
    .map((w) => w.replace(/[.-]+$/, ''))
    .filter(Boolean);
}

// "Pereira Eyes Heavyweight Title After UFC 335 Win" capitalises every word,
// so capitals say nothing about names there.
function isTitleCase(title) {
  const words = headlineWords(title).filter((w) => w.length >= 4 && /^\p{L}/u.test(w));
  if (words.length < 3) return false;
  const caps = words.filter((w) => /^\p{Lu}/u.test(w)).length;
  return caps / words.length >= 0.75;
}

function isAcronymOrCode(word) {
  return /^\p{Lu}{2,}$/u.test(word) || (/\p{L}/u.test(word) && /\d/.test(word));
}

// Capitalised (or acronym / digit-code) words minus generic headline words.
function candidateNames(title) {
  const names = new Set();
  for (const word of headlineWords(title)) {
    if (!/^\p{Lu}/u.test(word) && !isAcronymOrCode(word)) continue;
    const lower = word.toLowerCase().replace(/['’]s$/, '');
    if (GENERIC_CAPS.has(lower)) continue;
    const norm = normalizeName(word);
    if (norm.length < 3 || GENERIC_CAPS.has(norm)) continue;
    names.add(norm);
  }
  return names;
}

// Proper-name tokens in a headline. In sentence-case headlines capitals mark
// names. In Title Case headlines we only trust acronyms/codes and words that
// some sentence-case headline in the comparison also capitalises
// (`trustedNames`). Being conservative here is cheap: a miss just falls
// through to the LLM check, while a false hit causes a bad merge.
function properNames(title, trustedNames = null) {
  if (!isTitleCase(title)) return candidateNames(title);
  const names = new Set();
  for (const word of headlineWords(title)) {
    const norm = normalizeName(word);
    if (norm.length < 3 || GENERIC_CAPS.has(norm) || GENERIC_CAPS.has(word.toLowerCase())) continue;
    if (isAcronymOrCode(word) || (trustedNames && trustedNames.has(norm) && /^\p{Lu}/u.test(word))) names.add(norm);
  }
  return names;
}

function sharedNames(articleTitle, storyTitles = []) {
  const all = [articleTitle, ...storyTitles];
  const trusted = new Set();
  for (const t of all) {
    if (!isTitleCase(t)) for (const n of candidateNames(t)) trusted.add(n);
  }
  const mine = properNames(articleTitle, trusted);
  const theirs = new Set();
  for (const t of storyTitles) for (const n of properNames(t, trusted)) theirs.add(n);
  return [...mine].filter((n) => theirs.has(n));
}

// Titles that describe several unrelated events in one story.
const GRAB_BAG_TITLE_PATTERNS = [
  /\btwo\b.*\bstories\b/i,
  /\btwo very different\b/i,
  /\bmultiple (cases|stories|incidents|events)\b/i,
  /\b(several|various|unrelated) (cases|stories|incidents|events)\b/i,
  /\bacross (the )?(uk|us|world|globe) and\b/i,
  /\b(roundup|round-up|mixed bag)\b/i,
];

function isGrabBagTitle(title) {
  const t = String(title || '');
  return GRAB_BAG_TITLE_PATTERNS.some((re) => re.test(t));
}

function openRouterKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  if (/openrouter/i.test(process.env.OPENAI_BASE_URL || '')) return process.env.OPENAI_API_KEY || null;
  return null;
}

// One cheap yes/no call. Returns { same_event: bool, cost } or throws.
async function askSameEvent(articleTitle, storyTitles, { fetchImpl = globalThis.fetch, timeoutMs = 20000 } = {}) {
  const key = openRouterKey();
  if (!key) throw new Error('OPENROUTER_API_KEY not set');
  const res = await fetchImpl(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: MERGE_GUARD_MODEL,
      temperature: 0,
      max_tokens: 30,
      reasoning: { enabled: false },
      usage: { include: true },
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You check news clustering. Answer whether the NEW headline reports the same specific news event '
            + '(same people/organisations, same incident or development) as the STORY headlines. Sharing a topic, '
            + 'a generic phrase, or a category is NOT enough. Return JSON only: {"same_event": true|false}',
        },
        {
          role: 'user',
          content: JSON.stringify({ story_headlines: storyTitles.slice(0, 6), new_headline: articleTitle }),
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
  const data = await res.json();
  const content = String(data?.choices?.[0]?.message?.content || '');
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('merge guard: no JSON in LLM reply');
  const parsed = JSON.parse(match[0]);
  if (typeof parsed.same_event !== 'boolean') throw new Error('merge guard: same_event missing');
  return { same_event: parsed.same_event, cost: Number(data?.usage?.cost) || 0 };
}

/**
 * Should `articleTitle` be attached to a story whose titles are `storyTitles`
 * (story title + titles of sources already attached)?
 * Returns { attach, reason, shared, cost }.
 */
async function decideAttach(articleTitle, storyTitles = [], { ask = askSameEvent, log = console.log } = {}) {
  const titles = storyTitles.filter((t) => String(t || '').trim());
  let decision;
  const shared = sharedNames(articleTitle, titles);
  if (titles.length === 0) {
    decision = { attach: true, reason: 'no_story_context', shared, cost: 0 };
  } else if (shared.length > 0) {
    decision = { attach: true, reason: 'name_overlap', shared, cost: 0 };
  } else {
    try {
      const { same_event, cost } = await ask(articleTitle, titles);
      decision = { attach: same_event, reason: same_event ? 'llm_same_event' : 'llm_different_event', shared, cost: cost || 0 };
    } catch (err) {
      decision = { attach: false, reason: `llm_error: ${err.message}`, shared, cost: 0 };
    }
  }
  log(`[MergeGuard] ${decision.attach ? 'ATTACH' : 'REJECT'} (${decision.reason}${shared.length ? `: ${shared.join(',')}` : ''}) "${articleTitle}" -> "${titles[0] || ''}"`);
  return decision;
}

module.exports = {
  properNames,
  isTitleCase,
  sharedNames,
  normalizeName,
  isGrabBagTitle,
  askSameEvent,
  decideAttach,
};
