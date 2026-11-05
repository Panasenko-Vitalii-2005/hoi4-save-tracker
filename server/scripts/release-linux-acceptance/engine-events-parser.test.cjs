'use strict';
// Isolated, in-memory tests only. No release tools, filesystem, network or Docker.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {
  createEventDecoder, JsonNumber, EngineEventsDecodeError, MAX_LIMITS,
} = require('./engine-events-parser.cjs');

const limits = overrides => ({
  maxRecordBytes: 4096, maxTotalBytes: 32768, maxBufferedBytes: 4096,
  maxEvents: 32, ...overrides,
});
const decoder = overrides => createEventDecoder(limits(overrides));
const bytes = text => Buffer.from(text, 'utf8');
const eventLine = '{"Type":"container","Action":"start","Actor":{"ID":"00aBcD","Attributes":{"name":"fixture"}},"time":1762345678,"timeNano":1762345678123456789}\n';

function decode(chunks, overrides) {
  const d = decoder(overrides), result = [];
  for (const chunk of chunks) result.push(...d.push(chunk));
  assert.deepEqual(d.finish(), []);
  return result;
}
function expectFailure(d, input, code) {
  let failure;
  try { d.push(input); assert.fail('Expected decoding failure'); }
  catch (error) {
    assert(error instanceof EngineEventsDecodeError);
    assert.equal(error.code, code); failure = error;
    assert.equal(error.message, `Engine events decoder: ${code}`);
  }
  assert.throws(() => d.push(bytes('{}\n')), error => error === failure);
  assert.throws(() => d.finish(), error => error === failure);
  return failure;
}

test('one LF-framed event preserves raw text, identifiers and timestamp tokens', () => {
  const records = decode([bytes(eventLine)]), {raw, event} = records[0];
  assert.equal(records.length, 1);
  assert.equal(raw, eventLine.slice(0, -1));
  assert.equal(event.Actor.ID, '00aBcD');
  assert.equal(event.time.text, '1762345678');
  assert.equal(event.timeNano.text, '1762345678123456789');
  assert.equal(event.timeNano.toBigInt(), 1762345678123456789n);
  assert.equal(Object.getPrototypeOf(event), null);
});

test('all two-chunk boundaries produce the same event', () => {
  const wire = bytes(eventLine), expected = decode([wire]);
  for (let split = 0; split <= wire.length; split++) {
    assert.deepEqual(decode([wire.subarray(0, split), wire.subarray(split)]), expected);
  }
});

test('one-byte chunks, including split UTF-8 and LF boundaries, preserve Unicode', () => {
  const wire = bytes('{"Actor":{"ID":"Страна-🛠️-漢字","Attributes":{"n":"é","other":"é"}}}\n');
  const [record] = decode([...wire].map(byte => Buffer.from([byte])));
  assert.equal(record.event.Actor.ID, 'Страна-🛠️-漢字');
  assert.notEqual(record.event.Actor.Attributes.n, record.event.Actor.Attributes.other);
  assert.equal(record.raw, wire.subarray(0, -1).toString('utf8'));
});

test('multiple records and a partial next record work across chunks', () => {
  const d = decoder();
  assert.equal(d.push(bytes('{}\n{"ID":"a"}\n{"ID":')).length, 2);
  assert.equal(d.push(bytes('"b"}\n'))[0].event.ID, 'b');
  assert.deepEqual(d.finish(), []);
});

test('empty chunks and an empty stream are framing-only success', () => {
  const d = decoder();
  assert.deepEqual(d.push(Buffer.alloc(0)), []);
  assert.deepEqual(d.finish(), []);
});

test('space padding, escapes, nested objects, arrays and literals are preserved', () => {
  const wire = ' {"a":[true,false,null,{"quote":"\\\"","slash":"\\\\","control":"\\n\\t\\u0000\\u001b"}],"unicode":"\\uD83D\\uDE80"} \n';
  const [{raw, event}] = decode([bytes(wire)]);
  assert.equal(raw, wire.slice(0, -1));
  assert.equal(event.a[0], true); assert.equal(event.a[1], false); assert.equal(event.a[2], null);
  assert.equal(event.a[3].quote, '"'); assert.equal(event.a[3].slash, '\\');
  assert.equal(event.a[3].control, '\n\t\0\x1b');
  assert.equal(event.unicode, '🚀');
});

test('all numeric lexemes are lossless, even unknown fields and nested arrays', () => {
  const tokens = ['9007199254740993', '9223372036854775807', '18446744073709551615',
    '-9007199254740993', '-0', '0', '1.234567890123456789', '1e9999', '-2.50E-010'];
  const [{event}] = decode([bytes('{"n":[' + tokens.join(',') + '],"ID":"000123"}\n')]);
  assert.deepEqual(event.n.map(n => n.text), tokens);
  for (const value of event.n) {
    assert(value instanceof JsonNumber); assert(Object.isFrozen(value));
    assert.throws(() => Number(value), /Implicit event number conversion is disabled/);
    assert.throws(() => value + 1, /Implicit event number conversion is disabled/);
    assert.equal(String(value), value.text);
  }
  assert.equal(event.n[0].toBigInt(), 9007199254740993n);
  assert.equal(event.n[4].text, '-0');
  assert.throws(() => event.n[6].toBigInt(), /not an integer token/);
  assert.equal(event.ID, '000123');
});

test('JsonNumber rejects whitespace, control suffixes and non-JSON number aliases', () => {
  for (const text of ['1\n', '1\r', '1\u2028', '1\u2029', ' 1', '1 ', '\ufeff1', '1\0',
    '01', '+1', '0x10', 'NaN', 'Infinity', '1e', '1.', '', 1, null]) {
    assert.throws(() => new JsonNumber(text), {code: 'INVALID_JSON'});
  }
});

test('returned records are deeply immutable and do not retain input Buffer aliases', () => {
  const d = decoder(), input = bytes('{"a":[{"ID":"original"}]}\n');
  const records = d.push(input);
  input.fill(0);
  assert.equal(records[0].event.a[0].ID, 'original');
  assert.equal(records[0].raw, '{"a":[{"ID":"original"}]}');
  for (const object of [records, records[0], records[0].event, records[0].event.a, records[0].event.a[0]]) {
    assert(Object.isFrozen(object));
  }
  assert.throws(() => {records[0].event.a[0].ID = 'changed';}, TypeError);
  assert.deepEqual(d.finish(), []);
});

test('partial records copy input immediately and decoder buffers are independent', () => {
  const a = decoder(), b = decoder(), prefix = bytes('{"ID":"original');
  a.push(prefix); prefix.fill(0);
  b.push(bytes('{"ID":"other"}\n'));
  assert.equal(a.push(bytes('"}\n'))[0].event.ID, 'original');
  assert.deepEqual(a.finish(), []); assert.deepEqual(b.finish(), []);
});

test('prototype-looking keys remain inert data', () => {
  const [{event}] = decode([bytes('{"__proto__":{"polluted":true},"constructor":{"prototype":"x"}}\n')]);
  assert.equal(Object.getPrototypeOf(event), null);
  assert.equal(event.__proto__.polluted, true);
  assert.equal(event.constructor.prototype, 'x');
  assert.equal({}.polluted, undefined);
});

for (const text of ['\n', '{}\n\n', '[]\n', 'null\n', 'true\n', '1\n', '"x"\n', '\ufeff{}\n']) {
  test(`invalid object/record framing ${JSON.stringify(text)} is rejected`, () => {
    expectFailure(decoder(), bytes(text), 'INVALID_FRAMING');
  });
}

for (const text of ['{\n', '{}{}\n', '{"a":}\n', '{"a":1,}\n', '{"a":[1,]}\n',
  '{"a" 1}\n', '{a:1}\n', '{"a":tru}\n', '{"a":NaN}\n', '{"a":Infinity}\n',
  '{"a":01}\n', '{"a":+1}\n', '{"a":-}\n', '{"a":.1}\n', '{"a":1.}\n',
  '{"a":1e}\n', '{"a":1e+}\n', '{"a":"\\x41"}\n', '{"a":"\\u12"}\n',
  '{"a":"unterminated}\n', '{"a":1} trailing\n', '{"a":1,"a":2}\n',
  '{"a":1,"\\u0061":2}\n', '{"__proto__":1,"__proto__":2}\n']) {
  test(`malformed or ambiguous JSON ${JSON.stringify(text)} is rejected`, () => {
    expectFailure(decoder(), bytes(text), 'INVALID_JSON');
  });
}

test('every prohibited raw control byte is rejected, including CRLF, NUL and ESC', () => {
  for (const byte of [...Array.from({length: 32}, (_, i) => i).filter(i => i !== 10), 127]) {
    expectFailure(decoder(), Buffer.concat([bytes('{"secret":"'), Buffer.from([byte]), bytes('"}\n')]), 'CONTROL_BYTE');
  }
  expectFailure(decoder(), bytes('{}\r\n'), 'CONTROL_BYTE');
});

test('literal LF inside a string is not accepted as JSON data', () => {
  expectFailure(decoder(), bytes('{"a":"first\nsecond"}\n'), 'INVALID_JSON');
});

test('BOM is not stripped at any record boundary, but is preserved inside a string', () => {
  expectFailure(decoder(), bytes('{}\n\ufeff{}\n'), 'INVALID_FRAMING');
  assert.equal(decode([bytes('{"ID":"\ufeffid"}\n')])[0].event.ID, '\ufeffid');
});

for (const sequence of [[0xc0,0xaf], [0xc1,0xbf], [0xe0,0x80,0xaf], [0xed,0xa0,0x80],
  [0xf4,0x90,0x80,0x80], [0xf5,0x80,0x80,0x80], [0x80], [0xff], [0xc2]]) {
  test(`invalid UTF-8 ${sequence.map(n => n.toString(16)).join('-')} fails without replacement`, () => {
    const input = Buffer.concat([bytes('{"a":"'), Buffer.from(sequence), bytes('"}\n')]);
    expectFailure(decoder(), input, 'INVALID_UTF8');
  });
}

for (const escaped of ['\\ud800', '\\udfff', '\\ud800x', '\\ud800\\ud800', '\\udfff\\ud800']) {
  test(`unpaired escaped surrogate ${escaped} is rejected`, () => {
    expectFailure(decoder(), bytes('{"a":"' + escaped + '"}\n'), 'INVALID_UNICODE');
  });
}

test('unpaired escaped surrogates in keys are also rejected', () => {
  expectFailure(decoder(), bytes('{"\\ud800":1}\n'), 'INVALID_UNICODE');
});

for (const text of ['{}', '{"a":', '{"a":"unfinished', '{}\n{}', '{}\n ']) {
  test(`unfinished trailing record ${JSON.stringify(text)} fails at finish`, () => {
    const d = decoder(); d.push(bytes(text));
    let failure;
    assert.throws(() => d.finish(), error => {
      failure = error; return error instanceof EngineEventsDecodeError && error.code === 'INCOMPLETE_RECORD';
    });
    assert.throws(() => d.push(bytes('\n')), error => error === failure);
    assert.throws(() => d.finish(), error => error === failure);
  });
}

test('a split UTF-8 sequence at EOF is incomplete, never silently replaced', () => {
  const d = decoder(); d.push(Buffer.concat([bytes('{"ID":"'), Buffer.from([0xf0,0x9f])]));
  assert.throws(() => d.finish(), {code: 'INCOMPLETE_RECORD'});
});

test('record limit is measured in bytes, excludes LF and works across pushes', () => {
  const record = bytes('{"ID":"🛠"}');
  assert.equal(decode([Buffer.concat([record, bytes('\n')])], {maxRecordBytes: record.length}).length, 1);
  expectFailure(decoder({maxRecordBytes: record.length - 1}), Buffer.concat([record, bytes('\n')]), 'RECORD_LIMIT');
  const d = decoder({maxRecordBytes: 2}); d.push(bytes('{}'));
  expectFailure(d, bytes(' '), 'RECORD_LIMIT');
});

test('buffer limit cannot be bypassed by a complete record in one large chunk', () => {
  expectFailure(decoder({maxBufferedBytes: 2}), bytes('{"a":1}\n'), 'BUFFER_LIMIT');
  const d = decoder({maxBufferedBytes: 2}); d.push(bytes('{'));
  expectFailure(d, bytes('"a":1}\n'), 'BUFFER_LIMIT');
  assert.equal(decode([bytes('{}\n{}\n')], {maxBufferedBytes: 2}).length, 2);
});

test('total input limit includes LF and is cumulative, not reset per event', () => {
  assert.equal(decode([bytes('{}\n{}\n')], {maxTotalBytes: 6}).length, 2);
  expectFailure(decoder({maxTotalBytes: 2}), bytes('{}\n'), 'TOTAL_LIMIT');
  const d = decoder({maxTotalBytes: 5}); assert.equal(d.push(bytes('{}\n')).length, 1);
  expectFailure(d, bytes('{}\n'), 'TOTAL_LIMIT');
});

test('an over-budget chunk is rejected before any of its records are returned', () => {
  expectFailure(decoder({maxTotalBytes: 3}), bytes('{}\n{}\n'), 'TOTAL_LIMIT');
});

test('event limit is cumulative and cannot be bypassed with an empty record', () => {
  assert.equal(decode([bytes('{}\n{}\n')], {maxEvents: 2}).length, 2);
  expectFailure(decoder({maxEvents: 1}), bytes('{}\n{}\n'), 'EVENT_LIMIT');
  const d = decoder({maxEvents: 1}); d.push(bytes('{}\n'));
  expectFailure(d, bytes('{}\n'), 'EVENT_LIMIT');
  expectFailure(decoder({maxEvents: 1}), bytes('{}\n\n'), 'INVALID_FRAMING');
});

test('nesting and value limits bound structural work independently of byte limits', () => {
  assert.equal(decode([bytes('{"a":{}}\n')], {maxDepth: 2}).length, 1);
  expectFailure(decoder({maxDepth: 1}), bytes('{"a":{}}\n'), 'DEPTH_LIMIT');
  expectFailure(decoder({maxDepth: 2}), bytes('{"a":[[]]}\n'), 'DEPTH_LIMIT');
  assert.equal(decode([bytes('{"a":1}\n')], {maxValuesPerRecord: 2}).length, 1);
  expectFailure(decoder({maxValuesPerRecord: 2}), bytes('{"a":[1]}\n'), 'VALUE_LIMIT');
  assert.equal(decode([bytes('{}\n{}\n')], {maxValuesPerRecord: 1}).length, 2);
});

test('deep adversarial input is rejected before exhausting the JavaScript stack', () => {
  expectFailure(decoder(), bytes('{"a":' + '['.repeat(1000) + '0' + ']'.repeat(1000) + '}\n'), 'DEPTH_LIMIT');
});

test('invalid chunk types poison the decoder without revealing their values', () => {
  for (const input of ['synthetic-secret', new Uint8Array([123,125,10]), null, {}, 1, Object.create(Buffer.prototype)]) {
    const error = expectFailure(decoder(), input, 'INVALID_CHUNK');
    assert(!error.stack.includes('synthetic-secret'));
  }
});

test('spoofed Buffer length cannot evade cumulative byte limits or change framing', () => {
  const input = bytes('{}\n');
  Object.defineProperty(input, 'length', {value: -1000});
  expectFailure(decoder({maxTotalBytes: 2}), input, 'TOTAL_LIMIT');
  assert.equal(decode([input], {maxTotalBytes: 3}).length, 1);
});

test('earlier successful records do not permit recovery after any later failure', () => {
  const d = decoder(); assert.equal(d.push(bytes('{}\n')).length, 1);
  const error = expectFailure(d, bytes('{"secret":"do-not-log",}\n'), 'INVALID_JSON');
  assert(!error.message.includes('do-not-log')); assert(!error.stack.includes('do-not-log'));
  assert(Object.isFrozen(error));
});

test('finish closes the decoder; a closed decoder cannot restart', () => {
  const d = decoder(); d.finish();
  expectFailure(d, bytes('{}\n'), 'DECODER_CLOSED');
  const other = decoder(); other.finish();
  assert.throws(() => other.finish(), {code: 'DECODER_CLOSED'});
});

test('limit options are explicit, finite, copied and capped', () => {
  for (const key of ['maxRecordBytes', 'maxTotalBytes', 'maxBufferedBytes', 'maxEvents']) {
    const missing = limits(); delete missing[key];
    assert.throws(() => createEventDecoder(missing), {code: 'INVALID_LIMITS'});
  }
  for (const key of Object.keys(MAX_LIMITS)) {
    for (const value of [0, -1, 0.5, NaN, Infinity, '1', null, undefined, MAX_LIMITS[key] + 1]) {
      assert.throws(() => createEventDecoder(limits({[key]: value})), {code: 'INVALID_LIMITS'});
    }
  }
  for (const options of [undefined, null, [], {}, {...limits(), unknown: 1}]) {
    assert.throws(() => createEventDecoder(options), {code: 'INVALID_LIMITS'});
  }
  const options = limits({maxEvents: 1}), d = createEventDecoder(options);
  options.maxEvents = 100;
  expectFailure(d, bytes('{}\n{}\n'), 'EVENT_LIMIT');
});

test('option access errors and forged error codes never expose input', () => {
  const options = limits();
  Object.defineProperty(options, 'maxEvents', {get() {throw new Error('synthetic-secret');}});
  assert.throws(() => createEventDecoder(options), error => error.code === 'INVALID_LIMITS' && !error.stack.includes('synthetic-secret'));
  const error = new EngineEventsDecodeError('synthetic-secret');
  assert.equal(error.code, 'DECODE_FAILED'); assert(!error.stack.includes('synthetic-secret'));
});

test('deterministic chunking stress preserves a sequence without hidden retention', () => {
  const expected = Array.from({length: 20}, (_, i) => ({ID: `000${i}`, timeNano: `${9223372036854775807n + BigInt(i)}`}));
  const wire = bytes(expected.map(e => `{"ID":"${e.ID}","timeNano":${e.timeNano},"name":"🚀"}\n`).join(''));
  for (let seed = 1; seed <= 20; seed++) {
    const chunks = []; let offset = 0, state = seed;
    while (offset < wire.length) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const size = state % 23 + 1;
      chunks.push(wire.subarray(offset, offset + size)); offset += size;
    }
    assert.deepEqual(decode(chunks).map(({event}) => ({ID: event.ID, timeNano: event.timeNano.text})), expected);
  }
});

test('deterministic generated JSON objects agree with the independent JSON serializer', () => {
  let state = 12345;
  const next = n => { state = (state * 1664525 + 1013904223) >>> 0; return state % n; };
  const strings = ['plain', 'quote"slash\\', '\n\t\0\x1b', 'Страна🚀', 'é', '\u0085\u2028\u2029', '\ufeff'];
  function generate(depth) {
    const kind = next(depth ? 7 : 5);
    if (kind === 0) return null;
    if (kind === 1) return !!next(2);
    if (kind === 2) return strings[next(strings.length)];
    if (kind === 3) return next(1000000) - 500000;
    if (kind === 4) return (next(20000) - 10000) / 8;
    if (kind === 5) return Array.from({length: next(5)}, () => generate(depth - 1));
    const result = {};
    for (let i = next(5); i > 0; i--) result[`key-${i}-${strings[next(strings.length)]}`] = generate(depth - 1);
    return result;
  }
  function compare(actual, expected) {
    if (typeof expected === 'number') {
      assert(actual instanceof JsonNumber); assert.equal(actual.text, JSON.stringify(expected));
    } else if (Array.isArray(expected)) {
      assert(Array.isArray(actual)); assert.equal(actual.length, expected.length);
      expected.forEach((value, i) => compare(actual[i], value));
    } else if (expected && typeof expected === 'object') {
      assert.equal(Object.getPrototypeOf(actual), null);
      assert.deepEqual(Object.keys(actual), Object.keys(expected));
      for (const key of Object.keys(expected)) compare(actual[key], expected[key]);
    } else assert.equal(actual, expected);
  }
  for (let i = 0; i < 200; i++) {
    const expected = {extension: generate(4)}, wire = bytes(JSON.stringify(expected) + '\n');
    const split = next(wire.length + 1);
    const [record] = decode([wire.subarray(0, split), wire.subarray(split)]);
    compare(record.event, expected);
    assert.equal(record.raw, wire.subarray(0, -1).toString('utf8'));
  }
});
