'use strict';

// CE2 "story card": tappable status card generated from a story's Deep Dive.
// Data: server/config/story-cards/<storyId>.json (written by scripts/quality_gate/generate_story_card.py).
// Flag: TSQ_STORY_CARD = off (default) | preview (only with ?card=1) | on (every story that has a card file).
// Rollback = unset the env var. No DB tables involved.

const fs = require('node:fs');
const path = require('node:path');

const CARD_DIR = process.env.TSQ_STORY_CARD_DIR || path.join(__dirname, '..', 'config', 'story-cards');

function storyCardMode() {
  const v = String(process.env.TSQ_STORY_CARD || 'off').trim().toLowerCase();
  return ['on', 'preview'].includes(v) ? v : 'off';
}

function isValidCard(card) {
  if (!card || !Array.isArray(card.boxes) || card.boxes.length < 3 || card.boxes.length > 6) return false;
  return card.boxes.every((b) => b && b.label && b.value && b.question && b.answer);
}

function loadStoryCard(storyId) {
  const id = Number.parseInt(storyId, 10);
  if (!Number.isFinite(id) || id <= 0) return null;
  try {
    const card = JSON.parse(fs.readFileSync(path.join(CARD_DIR, `${id}.json`), 'utf8'));
    if (Number(card.story_id) !== id || !isValidCard(card)) return null;
    if (card.countdown) {
      const d = new Date(`${card.countdown.date}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.getTime() < Date.now()) card.countdown = null; // expired → hide
    }
    // Layout: regular boxes pair up in 2 columns, wide boxes go last; an odd regular box becomes wide.
    const regular = card.boxes.filter((b) => !b.wide);
    const wide = card.boxes.filter((b) => b.wide);
    if (regular.length % 2 === 1) wide.unshift({ ...regular.pop(), wide: true });
    card.boxes = [...regular, ...wide];
    const byId = new Map((card.sources || []).map((s) => [Number(s.article_id), s]));
    card.boxes = card.boxes.map((b) => ({
      ...b,
      sourceNames: [...new Set((b.article_ids || []).map((a) => byId.get(Number(a))?.name).filter(Boolean))],
    }));
    return card;
  } catch {
    return null;
  }
}

// Returns { card, preview } or null. preview=true means the page must be noindexed.
function resolveStoryCard(storyId, query = {}) {
  const mode = storyCardMode();
  if (mode === 'off') return null;
  const wantsPreview = ['1', 'true', 'on'].includes(String(query.card || '').toLowerCase());
  if (mode === 'preview' && !wantsPreview) return null;
  const card = loadStoryCard(storyId);
  if (!card) return null;
  return { card, preview: mode === 'preview' };
}

module.exports = { resolveStoryCard, loadStoryCard, storyCardMode };
