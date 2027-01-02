'use strict';

/* In which order entries are shown. Knows nothing of the page. */

(() => {
  const words = (value) => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const splitCamel = (value) => value.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  const padded = (value) => ` ${words(value)} `;

  /** Whether it stands for a whole repository: it comes before the plugins in it. */
  const isWhole = (entry) => entry.id === entry.repo;
  const byStars = (entries) => [...entries].sort((a, b) => b.stars - a.stars || a.repo.localeCompare(b.repo) || isWhole(b) - isWhole(a) || a.title.localeCompare(b.title));

  /** The first entry of each repository, then the second of each, and so on. */
  function takeTurns(entries) {
    const rounds = [];
    const turns = new Map();
    for (const entry of entries) {
      const turn = turns.get(entry.repo) || 0;
      turns.set(entry.repo, turn + 1);
      (rounds[turn] ||= []).push(entry);
    }
    return rounds.flat();
  }

  const NOT_PLURAL = new Set(['has', 'ios', 'its', 'news', 'was']);

  /** The word, its plural, and what it may be the plural of. */
  function forms(word) {
    if (!/^[a-z0-9]+$/.test(word)) return [word];
    const all = [word, `${word}s`];
    if (/(s|x|z|ch|sh)$/.test(word)) all.push(`${word}es`);
    if (/[^aeiou]y$/.test(word)) all.push(`${word.slice(0, -1)}ies`);
    if (word.length > 2 && /[^s]s$/.test(word) && !NOT_PLURAL.has(word)) {
      all.push(word.slice(0, -1));
      if (/(s|x|z|ch|sh)es$/.test(word)) all.push(word.slice(0, -2));
      if (/ies$/.test(word)) all.push(`${word.slice(0, -3)}y`);
    }
    return all;
  }

  const EXACT_TITLE = 100;
  const FIELDS = ['title', 'tags', 'source', 'about'];
  const FIELD_STEP = 3;
  const WHOLE_WORD = 2;
  const WORD_START = 1;
  const SIDE_BY_SIDE = 0.5;

  function indexOf(entry) {
    const texts = {
      title: entry.title,
      tags: entry.tags.join(' '),
      source: [entry.author, entry.repo, entry.name].join(' '),
      about: [entry.summary || entry.description || '', entry.category || ''].join(' '),
    };
    return {
      entry,
      title: words(entry.title).split(' '),
      fields: FIELDS.map((field) => ({ whole: padded(texts[field]), parts: padded(splitCamel(texts[field])) })),
    };
  }

  function termOf(word) {
    const spaced = /^[a-z0-9]+$/.test(word);
    return { forms: forms(word), whole: forms(word).map((form) => ` ${form} `), start: spaced ? ` ${word}` : word };
  }

  function inField({ whole, parts }, term) {
    if (term.whole.some((form) => whole.includes(form))) return WHOLE_WORD;
    return whole.includes(term.start) || term.whole.some((form) => parts.includes(form)) || parts.includes(term.start) ? WORD_START : 0;
  }

  /** How well the entry fits: 0 when a word is nowhere in it. */
  function fit({ title, fields }, terms, phrase) {
    if (title.length === terms.length && terms.every((term, at) => term.forms.includes(title[at]))) return EXACT_TITLE;
    let sum = 0;
    for (const term of terms) {
      let best = 0;
      for (let at = 0; at < fields.length && !best; at += 1) {
        const found = inField(fields[at], term);
        if (found) best = (fields.length - at) * FIELD_STEP + found;
      }
      if (!best) return 0;
      sum += best;
    }
    const together = phrase && fields.some(({ whole }) => phrase.test(whole));
    return sum / terms.length + (together ? SIDE_BY_SIDE : 0);
  }

  /** Answers a search with the entries that have all its words, the best match first. Stars break ties. */
  function searchIn(entries) {
    const indexed = byStars(entries).map(indexOf);
    return (search) => {
      const terms = words(search).split(' ').filter(Boolean).map(termOf);
      if (!terms.length) return indexed.map(({ entry }) => entry);
      const phrase = terms.length > 1 && new RegExp(` ${terms.map((term) => `(?:${term.forms.join('|')})`).join(' ')} `, 'u');
      return indexed
        .map((one) => ({ entry: one.entry, fit: fit(one, terms, phrase) }))
        .filter((one) => one.fit)
        .sort((a, b) => b.fit - a.fit)
        .map((one) => one.entry);
    };
  }

  globalThis.RANK = { byStars, takeTurns, searchIn, words };
})();
