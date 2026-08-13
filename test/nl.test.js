const test = require('node:test');
const assert = require('node:assert');
const nl = require('../src/nl');

// Phrase table: [message, expected intent, expected place, expected time]
const POSITIVE = [
  // police_near
  ['any police?', 'police_near'],
  ['police near me', 'police_near'],
  ['cops around?', 'police_near'],
  ['speed traps?', 'police_near'],
  ['are there any cops out there right now?', 'police_near'],
  ['hey can you check for police please', 'police_near'],
  ['whats the police situation', 'police_near'],
  ['any pulizija', 'police_near'],
  // police_toward
  ['any police toward Mosta', 'police_toward', 'Mosta'],
  ['any police on the way to Marsaxlokk', 'police_toward', 'Marsaxlokk'],
  ['cops to Valletta?', 'police_toward', 'Valletta'],
  ['any cops heading to Birkirkara?', 'police_toward', 'Birkirkara'],
  ['do you know if there are any speed traps towards the airport', 'police_toward', 'the airport'],
  // eta
  ['how long to Mosta', 'eta', 'Mosta'],
  ['how long does it take to get to Rabat?', 'eta', 'Rabat'],
  ['how far is it to Sliema', 'eta', 'Sliema'],
  ['time to Gudja', 'eta', 'Gudja'],
  ['eta to Qormi', 'eta', 'Qormi'],
  ['when should I leave for Valletta to arrive at 18:00', 'eta', 'Valletta', '18:00'],
  ['when should i leave for Zurrieq by 6pm', 'eta', 'Zurrieq', '6pm'],
  ['how long to Attard at 6:30 pm?', 'eta', 'Attard', '6:30pm'],
  ['Valletta by 6pm?', 'eta', 'Valletta', '6pm'],
  ['Mellieha by 1800', 'eta', 'Mellieha', '1800'],
  // jams
  ['any accidents?', 'accidents'],
  ['been any crashes', 'accidents'],
  ['has there been an accident', 'accidents'],
  ['anyone crashed?', 'accidents'],
  ['traffic?', 'jams'],
  ["how's traffic", 'jams'],
  ['any jams', 'jams'],
  ['is it bad out', 'jams'],
  ['is the traffic bad right now?', 'jams'],
  ['road report', 'jams'],
  // closures
  ['roads closed?', 'closures'],
  ['any closures', 'closures'],
  ['are the roads closed', 'closures'],
  ['any roadworks?', 'closures'],
  // hotspots
  ['usual traps', 'hotspots'],
  ['where do police usually sit', 'hotspots'],
  ['hotspots', 'hotspots'],
  ['where do the cops hide?', 'hotspots'],
  ['common police locations', 'hotspots'],
];

for (const [text, intent, place, time] of POSITIVE) {
  test(`parse: "${text}" -> ${intent}`, () => {
    const got = nl.parse(text);
    assert.ok(got, 'expected a match, got null');
    assert.equal(got.intent, intent);
    if (place) assert.equal(got.place, place);
    else assert.equal(got.place, undefined);
    if (time) assert.equal(got.time, time);
    else assert.equal(got.time, undefined);
  });
}

// A false positive spends an API request on someone's shopping list, so these must be silent.
const NEGATIVE = [
  'buy milk',
  'police academy movie was great',
  'the app crashed again',
  'my computer keeps crashing',
  'bongu kif inti',
  'grazzi hafna',
  'mela ejja',
  'https://example.com/some/page',
  'www.google.com',
  'i saw a police car yesterday',
  'the traffic light is broken',
  'call mum',
  'dinner by 8pm',
  'what time is the meeting',
  'did you watch the game last night',
  '6pm',
  'ok',
  'buy milk by 6pm',
  'my brother is a policeman',
  'lets meet at the police station',
  // these four all parsed as places until the eta patterns demanded a real connector
  'how long is the movie',
  'how long have you been here',
  'when should i leave the party',
  'time to go home',
];

for (const text of NEGATIVE) {
  test(`parse: "${text}" -> null`, () => {
    assert.equal(nl.parse(text), null);
  });
}

test('parse ignores commands, empty input, pastes and essays', () => {
  assert.equal(nl.parse('/police'), null);
  assert.equal(nl.parse('/eta Valletta at 18:00'), null); // the recursion guard
  assert.equal(nl.parse(''), null);
  assert.equal(nl.parse('   '), null);
  assert.equal(nl.parse(null), null);
  assert.equal(nl.parse('any police?\nbuy milk'), null); // multi-line = a list
  assert.equal(nl.parse(`any police ${'x'.repeat(130)}`), null);
});

test('places are stripped of quotes and punctuation', () => {
  assert.equal(nl.parse('how long to "St Julians"?').place, 'St Julians');
  assert.equal(nl.parse('cops to Ta Qali!!').place, 'Ta Qali');
});

test('toCommand maps every intent to a "/" command', () => {
  assert.equal(nl.toCommand({ intent: 'police_near' }), '/police');
  assert.equal(nl.toCommand({ intent: 'police_toward', place: 'Mosta' }), '/eta Mosta');
  assert.equal(nl.toCommand({ intent: 'eta', place: 'Valletta' }), '/eta Valletta');
  assert.equal(nl.toCommand({ intent: 'eta', place: 'Valletta', time: '18:00' }), '/eta Valletta at 18:00');
  assert.equal(nl.toCommand({ intent: 'jams' }), '/jams');
  assert.equal(nl.toCommand({ intent: 'closures' }), '/closures');
  assert.equal(nl.toCommand({ intent: 'hotspots' }), '/hotspots');
  assert.equal(nl.toCommand(null), null);
  assert.equal(nl.toCommand({ intent: 'nonsense' }), null);
});

test('every parse result synthesizes a command that cannot re-enter the parser', () => {
  for (const [text] of POSITIVE) {
    const cmd = nl.toCommand(nl.parse(text));
    assert.ok(cmd && cmd.startsWith('/'), `"${text}" produced ${cmd}`);
    assert.equal(nl.parse(cmd), null);
  }
});

test('mentionsTraffic gates the "didn\'t catch that" nudge', () => {
  assert.ok(nl.mentionsTraffic('is the police thing working'));
  assert.ok(nl.mentionsTraffic('traffic to work??'));
  assert.equal(nl.mentionsTraffic('buy milk'), false);
  assert.equal(nl.mentionsTraffic('bongu'), false);
});
