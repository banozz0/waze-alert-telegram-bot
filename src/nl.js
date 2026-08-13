// Plain-English understanding for the Telegram bot: turns "any cops toward Mosta?" into
// the command the user could have typed, which the bot then dispatches normally.
// Rule-based on purpose — this repo has zero runtime dependencies and makes no model calls.
//
// The bias here is deliberate: a missed question is free (the user just types the command),
// a false hit is not (each one can spend a Waze API request). So every pattern is anchored
// to the WHOLE message and every extracted place has to survive looksLikePlace().

const COPS = '(?:police|policemen?|cops?|coppers?|pulizija|speed ?traps?|speed ?cameras?|radars?|checkpoints?|traps?)';
// prepositions that can introduce a destination (longest first, for readability)
const TO = '(?:on (?:the|my) way to|on the road to|heading (?:to|for)|driving to|going to|en route to|between here and|towards?|near|around|to|by|at|in)';
// 18:00 · 6pm · 6:30pm · 1800 · 6 p.m.
const TIME = '(?:(?:[01]?\\d|2[0-3])(?:[:.][0-5]\\d)?\\s*(?:a\\.?m\\.?|p\\.?m\\.?)?|(?:[01]\\d|2[0-3])[0-5]\\d)';

// "…at 6pm" / "…to arrive by 18:00" — only at the very end, so the "at" in
// "any police at Mosta" stays a preposition instead of becoming a clock.
const TIME_TAIL = new RegExp(`\\s+(?:to\\s+(?:arrive|be\\s+there|get\\s+there|make\\s+it)\\s+)?(?:at|by|before|around|no\\s+later\\s+than)\\s+(${TIME})$`, 'i');

// Politeness and vocatives that carry no meaning — stripped so the patterns can stay anchored.
const LEAD = [
  /^(?:hey|hi|hello|yo|ok|okay|so|well|um|erm|pls|please|bot|dude|mate|bro|guys)[\s,!.]+/i,
  /^(?:can|could|would|will) (?:you|u|ya) (?:pls |please )?(?:tell me |check |see |look up )?(?:for )?(?:if |whether )?/i,
  /^(?:do|does|did) (?:you|u|anyone|anybody|any ?1) know (?:if |whether )?/i,
  /^(?:i )?(?:wanna|want to|need to|would like to) know (?:if |whether )?/i,
  /^(?:quick )?(?:question|q)[\s,:.-]+/i,
  /^(?:is|are) there (?:any )?/i,
  /^there (?:is|are) (?:any )?/i,
];
const TAIL = /[\s,]+(?:at the moment|right now|out there|anywhere|tonight|thanks|though|please|around|today|thanx|btw|out|now|pls|tho|thx|atm|rn)$/i;
const EDGE_PUNCT = /^[\s¿¡"'`([]+|[\s?!.…,;:"'`)\]]+$/g;

// A destination has to look like one. Cheap guards, but they're what stop
// "buy milk by 6pm" and "police near me" from being sent off as places.
const NOT_A_PLACE = /^(?:me|us|you|it|they|them|him|her|there|here|that|this|now|today|tonight|tomorrow|then|one|some|any|a|an|the|the area|my area|our area|the way|the road|the roads|the streets?|the city|the town|town|traffic|anywhere|somewhere|everywhere|home time|work time)$/i;
// (\b keeps these from eating real names — "go" does not match "Gozo")
const NOT_PLACE_LEAD = /^(?:buy|get|call|text|send|remind|pick|take|make|book|pay|finish|bring|order|cook|boil|bake|fry|clean|wash|email|ask|tell|watch|read|write|learn|study|fix|install|download|charge|feed|walk|wake|sleep|eat|drink|say|reply|answer|go|head|leave|meet|do|be)\b/i;

const RULES = [
  // hotspots first — its phrasings contain "police"/"traps" and would otherwise read as a live check
  {
    intent: 'hotspots',
    patterns: [
      '(?:the )?(?:usual|regular|common|known|typical|favou?rite) (?:traps?|spots?|places?|haunts?|hiding spots?|hot ?spots?|police spots?|cop spots?|police locations?)',
      '(?:any |the |show me (?:the )?|what are the |where are the )?(?:usual |common |known )?(?:police |cop |speed )?hot ?spots?',
      'where (?:do|does) (?:the )?{cops} (?:(?:usually|normally|typically|often|always|generally|like to) )?(?:sit|hide|park|wait|camp|hang ?out|set ?up|lurk)',
      'where (?:are|is) (?:the )?{cops} (?:usually|normally|typically|often|always)',
      '(?:common|frequent|usual) (?:police |cop |speed trap )?(?:locations?|spots?|places?)',
    ],
  },
  {
    intent: 'police_toward',
    place: true,
    patterns: [
      '(?:any |where are the |any sign of )?{cops} {to} (.+)',
      '(?:any )?{cops} (?:on|along) (?:the )?(?:way|road|route|drive) to (.+)',
      '(?:any )?{cops} (?:if|when) i (?:go|drive|head|am going|am driving) to (.+)',
      '(?:will there be |are there )?(?:any )?{cops} between here and (.+)',
      '{cops} check (?:to|towards?|for) (.+)',
    ],
  },
  {
    intent: 'police_near',
    patterns: [
      '(?:any |any sign of |where are the |whats the )?{cops}(?: (?:near ?by|near me|close by|around here|around|about|out|in the area|in town|on the roads?|ahead|anywhere|active|out there|situation))?',
      '(?:any )?{cops} (?:reports?|sightings?|activity)',
      '(?:check|any) (?:for )?{cops}',
      '(?:see|seen|spot|spotted) (?:any )?{cops}',
      '(?:is|are) (?:there )?(?:any )?{cops} (?:out|about|around|active|near ?by)',
      '(?:worry about|watch out for) (?:the )?{cops}',
    ],
  },
  {
    intent: 'eta',
    place: true,
    patterns: [
      // the "to/till/until" is required: without it, "how long is the movie" reads as a place
      'how (?:long|far)(?: is it| does it take| will it take| would it take)?(?: to| till| until)(?: get to| drive to| go to| reach| walk to)? (.+)',
      '(?:whats?|what is|hows) the eta (?:to|for) (.+)',
      'eta (?:to|for) (.+)',
      '(?:drive |travel |journey )?time to (.+)',
      'when (?:should|do|must|shall|will) i (?:need to )?(?:leave|set off|set out|head off|head out|head|start|depart|go)(?: for| to| towards?) (.+)',
      '(?:how long|whats the drive) (?:to|till|until) (.+)',
    ],
  },
  {
    intent: 'accidents',
    patterns: [
      '(?:any |any new |been any )?(?:car |road )?(?:accidents?|crashes|collisions?|pile ?ups?|smash ?ups?)',
      '(?:has|have) there been (?:an |any )?(?:accidents?|crashes|collisions?)',
      '(?:anyone|anybody) crash(?:ed)?',
      'accident (?:report|check|update)s?',
    ],
  },
  {
    intent: 'closures',
    patterns: [
      '(?:any )?(?:road ?)?closures?',
      '(?:any )?(?:roads?|streets?) closed',
      '(?:are|is) (?:any |the )?(?:roads?|streets?) closed',
      '(?:any )?(?:road ?works|road ?blocks?|diversions?)',
      '(?:any )?closed roads?',
      'whats closed',
    ],
  },
  {
    intent: 'jams',
    patterns: [
      '(?:any |much |bad |heavy )?(?:traffic|traffic jams?|jams?|congestion|gridlock|tailbacks?|queues?)',
      '(?:hows?|whats?) (?:the )?(?:traffic|roads?|congestion)',
      '(?:hows?|whats?) (?:the )?(?:traffic|roads?) (?:like|looking|today)',
      '(?:is|are) (?:it|the roads?|traffic|things) bad',
      '(?:is|are) (?:the )?(?:traffic|roads?) (?:bad|busy|heavy|moving|flowing|clear|ok|okay)',
      '(?:traffic|road) (?:update|report|check|status|situation|conditions)',
      '(?:is it|are things) (?:busy|jammed|backed up|moving)',
      'any (?:hold ?ups?|delays?|slow ?downs?)',
    ],
  },
];

// Words that make a message a plausible question for THIS bot — used only to decide
// whether an unparsed private message earns a "try /help" nudge instead of silence.
const TRAFFIC_WORDS = /\b(?:police|policemen?|cops?|coppers?|pulizija|speed ?traps?|speed ?cameras?|radars?|checkpoints?|traps?|hot ?spots?|traffic|jams?|congestion|gridlock|roads?|closed|closures?|road ?works|accidents?|crash|eta|route|drive|driving|commute)\b/i;

const COMPILED = RULES.map((r) => ({
  intent: r.intent,
  place: !!r.place,
  patterns: r.patterns.map((p) => new RegExp(`^${p.replace(/\{cops\}/g, COPS).replace(/\{to\}/g, TO)}$`, 'i')),
}));

// Strip filler until nothing changes, so "hey can you check if any police out there please"
// reduces to something the anchored patterns can actually match.
function tidy(text) {
  let s = text.replace(/['‘’ʼ]/g, '').replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  let prev;
  do {
    prev = s;
    s = s.replace(EDGE_PUNCT, '').replace(TAIL, '');
    for (const re of LEAD) s = s.replace(re, '');
    s = s.trim();
  } while (s !== prev);
  return s;
}

function cleanPlace(s) {
  return s.replace(EDGE_PUNCT, '').replace(/\s+/g, ' ').trim();
}

function looksLikePlace(s) {
  if (!s || s.length < 2 || s.length > 60) return false; // 60 = the same cap /route enforces
  if (s.split(' ').length > 6) return false;
  if (!/[a-z]/i.test(s)) return false;
  if (NOT_A_PLACE.test(s) || NOT_PLACE_LEAD.test(s)) return false;
  return true;
}

function normTime(s) {
  return s.toLowerCase().replace(/\s+/g, '').replace(/(\d)\.(\d)/, '$1:$2').replace(/\./g, '');
}

// Parse a free-text message. Returns { intent, place?, time? } or null when unsure.
function parse(text) {
  if (typeof text !== 'string') return null;
  const raw = text.trim();
  if (!raw || raw.length > 120) return null;          // a long message isn't a quick ask
  if (/[\r\n]/.test(raw)) return null;                // multi-line = a list or a paste
  if (/https?:\/\/|www\.|t\.me\/|@[a-z]/i.test(raw)) return null; // links and handles
  if (raw.startsWith('/')) return null;               // commands are dispatched, never parsed

  let s = tidy(raw);
  let time = null;
  const t = TIME_TAIL.exec(s);
  if (t) {
    time = normTime(t[1]);
    s = tidy(s.slice(0, t.index));
  }
  if (!s) return null;

  for (const rule of COMPILED) {
    for (const re of rule.patterns) {
      const m = re.exec(s);
      if (!m) continue;
      if (!rule.place) return { intent: rule.intent };
      const place = cleanPlace(m[1]);
      // not a real destination ("police near me") — keep looking rather than giving up
      if (!looksLikePlace(place)) continue;
      return time ? { intent: rule.intent, place, time } : { intent: rule.intent, place };
    }
  }

  // "Valletta by 6pm?" — a bare place plus a time. The weakest signal we act on, so it
  // also needs the place capitalised: that's what separates it from "dinner by 8pm".
  if (time && looksLikePlace(s) && s[0] !== s[0].toLowerCase()) return { intent: 'eta', place: s, time };
  return null;
}

// Intent -> the command the user could have typed. The bot re-dispatches this string,
// so every value must start with "/" — that's also what stops the parser recursing.
function toCommand(parsed) {
  if (!parsed) return null;
  switch (parsed.intent) {
    case 'police_near': return '/police';
    // no separate "police toward X" handler: /eta already lists the police on that route
    case 'police_toward': return `/eta ${parsed.place}`;
    case 'eta': return parsed.time ? `/eta ${parsed.place} at ${parsed.time}` : `/eta ${parsed.place}`;
    case 'jams': return '/jams';
    case 'accidents': return '/accidents';
    case 'closures': return '/closures';
    case 'hotspots': return '/hotspots';
    default: return null;
  }
}

// Is this message even about traffic? Only gates the "didn't catch that" nudge.
function mentionsTraffic(text) {
  return typeof text === 'string' && TRAFFIC_WORDS.test(text);
}

module.exports = { parse, toCommand, mentionsTraffic };
