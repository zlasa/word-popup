const API = 'https://api.dictionaryapi.dev/api/v2/entries/en/';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const ACCENTS = ['US', 'UK', 'AU', 'CA'];
const cache = new Map();
const commonsUrls = new Map();
let creatingOffscreen = null;

class LookupError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message?.type) {
    case 'lookup':
      lookup(message.word).then(sendResponse);
      return true;
    case 'play':
      play(message.audio).catch(() => speak(message.word));
      sendResponse({ ok: true });
      return false;
    case 'speak':
      speak(message.word);
      sendResponse({ ok: true });
      return false;
    default:
      return false;
  }
});

function lookup(word) {
  const key = word.toLowerCase();
  if (!cache.has(key)) {
    if (cache.size > 500) cache.clear();
    cache.set(
      key,
      findEntry(key).catch(error => {
        cache.delete(key);
        return { ok: false, error: error.code ?? 'network' };
      }),
    );
  }
  return cache.get(key);
}

async function findEntry(word) {
  for (const candidate of candidates(word)) {
    const entries = await fetchEntries(candidate);
    if (entries) return { ok: true, entry: normalize(entries) };
  }
  return { ok: false, error: 'not_found' };
}

async function fetchEntries(word) {
  const response = await fetch(API + encodeURIComponent(word));
  if (response.status === 404) return null;
  if (response.status === 429) throw new LookupError('rate_limited');
  if (!response.ok) throw new LookupError('network');
  return response.json();
}

function candidates(word) {
  const list = [word];
  const add = form => {
    if (form.length > 1 && !list.includes(form)) list.push(form);
  };
  const undouble = stem =>
    /([b-df-hj-np-tv-z])\1$/.test(stem) ? stem.slice(0, -1) : stem;
  if (word.endsWith("'s")) add(word.slice(0, -2));
  if (word.endsWith('ies')) add(`${word.slice(0, -3)}y`);
  if (word.endsWith('es')) add(word.slice(0, -2));
  if (word.endsWith('s')) add(word.slice(0, -1));
  if (word.endsWith('ied')) add(`${word.slice(0, -3)}y`);
  if (word.endsWith('ed')) {
    add(undouble(word.slice(0, -2)));
    add(word.slice(0, -1));
  }
  if (word.endsWith('ing')) {
    add(undouble(word.slice(0, -3)));
    add(`${word.slice(0, -3)}e`);
  }
  return list.slice(0, 4);
}

function normalize(entries) {
  const meanings = [];
  for (const entry of entries) {
    for (const meaning of entry.meanings ?? []) {
      let group = meanings.find(m => m.partOfSpeech === meaning.partOfSpeech);
      if (!group) {
        group = { partOfSpeech: meaning.partOfSpeech, definitions: [] };
        meanings.push(group);
      }
      for (const d of meaning.definitions ?? []) {
        group.definitions.push({
          definition: d.definition,
          example: d.example ?? null,
        });
      }
    }
  }

  const phonetics = entries.flatMap(entry => entry.phonetics ?? []);
  const audio = [];
  for (const p of phonetics) {
    const url = p.audio?.startsWith('//') ? `https:${p.audio}` : p.audio;
    if (!url?.startsWith('https://') || audio.some(a => a.url === url)) {
      continue;
    }
    const accent = url.match(/-(us|uk|au|ca)\.mp3$/i)?.[1].toUpperCase() ?? '';
    const commonsId = p.sourceUrl?.match(/[?&]curid=(\d+)/)?.[1] ?? null;
    audio.push({ url, commonsId, accent, ipa: p.text ?? '' });
  }
  audio.sort((a, b) => rank(a.accent) - rank(b.accent));

  const ipas = new Set(
    [entries[0].phonetic, ...phonetics.map(p => p.text)].filter(Boolean),
  );

  return {
    word: entries[0].word,
    phonetic: [...ipas].slice(0, 2).join(' · '),
    meanings: meanings.slice(0, 4).map(m => ({
      ...m,
      definitions: m.definitions.slice(0, 3),
    })),
    audio: audio.slice(0, 3),
    sourceUrl:
      entries
        .flatMap(entry => entry.sourceUrls ?? [])
        .find(url => url.startsWith('https://')) ?? null,
  };
}

function rank(accent) {
  const index = ACCENTS.indexOf(accent);
  return index === -1 ? ACCENTS.length : index;
}

function speak(word) {
  if (!word) return;
  chrome.tts.stop();
  chrome.tts.speak(word, { lang: 'en-US', rate: 0.9 });
}

async function play(audio) {
  const sources = [];
  if (/^\d+$/.test(audio?.commonsId ?? '')) {
    sources.push(await commonsFileUrl(audio.commonsId).catch(() => null));
  }
  sources.push(audio?.url);
  await ensureOffscreen();
  for (const url of sources) {
    if (!url?.startsWith('https://')) continue;
    const result = await chrome.runtime.sendMessage({
      type: 'offscreen-play',
      url,
    });
    if (result?.ok) return;
  }
  throw new Error('Playback failed');
}

async function commonsFileUrl(pageId) {
  if (!commonsUrls.has(pageId)) {
    const params = new URLSearchParams({
      action: 'query',
      pageids: pageId,
      prop: 'imageinfo',
      iiprop: 'url',
      format: 'json',
      formatversion: '2',
    });
    const response = await fetch(`${COMMONS_API}?${params}`, {
      headers: { 'Api-User-Agent': 'WordPopupDictionary/1.0' },
    });
    if (!response.ok) return null;
    const data = await response.json();
    const url = data.query?.pages?.[0]?.imageinfo?.[0]?.url?.split('?')[0];
    commonsUrls.set(
      pageId,
      url?.startsWith('https://upload.wikimedia.org/') ? url : null,
    );
  }
  return commonsUrls.get(pageId);
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  if (contexts.length > 0) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play word pronunciations',
    })
    .catch(error => {
      if (!String(error?.message).includes('single offscreen')) throw error;
    })
    .finally(() => {
      creatingOffscreen = null;
    });
  await creatingOffscreen;
}
