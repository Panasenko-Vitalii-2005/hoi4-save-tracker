'use strict';

const {TextDecoder} = require('node:util');
const typedArrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'length').get;

// Pure framing/JSON decoding only. This module cannot establish event coverage,
// Docker provenance, schema validity, or an E4/acceptance result.
//
// createEventDecoder requires maxRecordBytes, maxTotalBytes, maxBufferedBytes,
// and maxEvents. maxDepth and maxValuesPerRecord are optional structural limits.
// Records are UTF-8 JSON objects terminated by exactly one LF. Blank records,
// CRLF, BOM prefixes, raw C0 controls (except the framing LF), and DEL fail closed.
// JSON space padding and escaped control characters inside strings are data.
// Record/buffer limits exclude LF; total input includes every byte, including LF.
// maxBufferedBytes bounds the owned byte buffer, not caller-owned input/output
// or exact JS heap usage. Returned data is bounded by total bytes/event counts;
// nesting/value caps additionally bound each decoded object graph.
//
// push(Buffer) returns a frozen array of {raw, event}; raw excludes only the LF.
// Objects have null prototypes; all decoded values are immutable. Every JSON
// number is a JsonNumber containing its exact token, never a JavaScript Number.
// finish() returns an empty array only when no unterminated record remains.
// Empty input is valid framing, not proof of an observed stream. Consumers must
// require successful finish(): earlier records do not certify a later-failed
// stream. No results from a failing push call are returned.

const MAX_LIMITS = Object.freeze({
  maxRecordBytes: 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxBufferedBytes: 1024 * 1024,
  maxEvents: 16384,
  maxDepth: 64,
  maxValuesPerRecord: 65536,
});
const ERROR_CODES = new Set([
  'INVALID_LIMITS', 'INVALID_CHUNK', 'DECODER_CLOSED', 'TOTAL_LIMIT',
  'RECORD_LIMIT', 'BUFFER_LIMIT', 'EVENT_LIMIT', 'INVALID_FRAMING',
  'CONTROL_BYTE', 'INVALID_UTF8', 'INVALID_JSON', 'INVALID_UNICODE',
  'DEPTH_LIMIT', 'VALUE_LIMIT', 'INCOMPLETE_RECORD', 'DECODE_FAILED',
]);

class EngineEventsDecodeError extends Error {
  constructor(code) {
    const safeCode = ERROR_CODES.has(code) ? code : 'DECODE_FAILED';
    super(`Engine events decoder: ${safeCode}`);
    this.name = 'EngineEventsDecodeError';
    this.code = safeCode;
    Object.freeze(this);
  }
}
function reject(code) { throw new EngineEventsDecodeError(code); }

class JsonNumber {
  constructor(text) {
    if (typeof text !== 'string' || text.length > MAX_LIMITS.maxRecordBytes) reject('INVALID_JSON');
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.exec(text);
    // JS $ may match before a final line terminator; require the entire token.
    if (!match || match[0].length !== text.length) reject('INVALID_JSON');
    this.text = text;
    Object.freeze(this);
  }
  toString() { return this.text; }
  toBigInt() {
    if (/[.eE]/.test(this.text)) throw new TypeError('Event number is not an integer token');
    return BigInt(this.text);
  }
  [Symbol.toPrimitive](hint) {
    if (hint === 'string') return this.text;
    throw new TypeError('Implicit event number conversion is disabled');
  }
}
Object.freeze(JsonNumber.prototype);
Object.freeze(JsonNumber);

function limitsFrom(options) {
  const required = ['maxRecordBytes', 'maxTotalBytes', 'maxBufferedBytes', 'maxEvents'];
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => !Object.hasOwn(MAX_LIMITS, key)) ||
      required.some(key => !Object.hasOwn(options, key))) reject('INVALID_LIMITS');
  const limits = {};
  for (const key of Object.keys(MAX_LIMITS)) {
    const value = Object.hasOwn(options, key) ? options[key] : key === 'maxDepth' ? 32 : 16384;
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIMITS[key]) reject('INVALID_LIMITS');
    limits[key] = value;
  }
  return Object.freeze(limits);
}

function validSurrogates(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

// Only string tokens are passed to JSON.parse. Numeric tokens never pass through
// JSON.parse/Number, including unknown future fields and numbers inside arrays.
function parseRecord(source, limits) {
  let position = 0, values = 0;
  const space = () => { while (source[position] === ' ') position++; };
  const digit = c => c >= '0' && c <= '9';
  function string() {
    const start = position++;
    while (position < source.length) {
      const c = source[position++];
      if (c === '\\') { position++; continue; }
      if (c === '"') {
        let value;
        try { value = JSON.parse(source.slice(start, position)); }
        catch { reject('INVALID_JSON'); }
        if (!validSurrogates(value)) reject('INVALID_UNICODE');
        return value;
      }
    }
    reject('INVALID_JSON');
  }
  function number() {
    const start = position;
    if (source[position] === '-') position++;
    if (source[position] === '0') position++;
    else {
      if (!(source[position] >= '1' && source[position] <= '9')) reject('INVALID_JSON');
      while (digit(source[position])) position++;
    }
    if (source[position] === '.') {
      position++;
      if (!digit(source[position])) reject('INVALID_JSON');
      while (digit(source[position])) position++;
    }
    if (source[position] === 'e' || source[position] === 'E') {
      position++;
      if (source[position] === '+' || source[position] === '-') position++;
      if (!digit(source[position])) reject('INVALID_JSON');
      while (digit(source[position])) position++;
    }
    return new JsonNumber(source.slice(start, position));
  }
  function value(depth) {
    if (++values > limits.maxValuesPerRecord) reject('VALUE_LIMIT');
    space();
    const c = source[position];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      if (depth >= limits.maxDepth) reject('DEPTH_LIMIT');
      const object = c === '{', result = object ? Object.create(null) : [];
      const end = object ? '}' : ']';
      position++; space();
      if (source[position] === end) { position++; return Object.freeze(result); }
      while (true) {
        let key;
        if (object) {
          if (source[position] !== '"') reject('INVALID_JSON');
          key = string(); space();
          if (Object.hasOwn(result, key) || source[position++] !== ':') reject('INVALID_JSON');
        }
        const item = value(depth + 1);
        if (object) result[key] = item;
        else result.push(item);
        space();
        if (source[position] === end) { position++; return Object.freeze(result); }
        if (source[position++] !== ',') reject('INVALID_JSON');
        space();
      }
    }
    for (const [token, literal] of [['true', true], ['false', false], ['null', null]]) {
      if (source.startsWith(token, position)) { position += token.length; return literal; }
    }
    if (c === '-' || digit(c)) return number();
    reject('INVALID_JSON');
  }
  space();
  if (source[position] !== '{') reject('INVALID_FRAMING');
  const event = value(0);
  space();
  if (position !== source.length) reject('INVALID_JSON');
  return event;
}

function createEventDecoder(options) {
  let limits;
  try { limits = limitsFrom(options); }
  catch { reject('INVALID_LIMITS'); }
  // Decode complete record bytes so a UTF-8 sequence may span any push boundary.
  // ignoreBOM preserves U+FEFF: a prefix cannot be silently stripped as framing.
  const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  let buffer = null, used = 0, total = 0, events = 0, finished = false, failure = null;
  function fail(code) {
    if (!failure) {
      failure = new EngineEventsDecodeError(code);
      if (buffer) buffer.fill(0);
      buffer = null; used = 0;
    }
    throw failure;
  }
  function requireOpen() {
    if (failure) throw failure;
    if (finished) fail('DECODER_CLOSED');
  }
  return Object.freeze({
    push(chunk) {
      requireOpen();
      try {
        if (!Buffer.isBuffer(chunk)) fail('INVALID_CHUNK');
        // An own/subclass .length property must not bypass byte accounting.
        let length;
        try { length = typedArrayLength.call(chunk); }
        catch { fail('INVALID_CHUNK'); }
        if (length > limits.maxTotalBytes - total) fail('TOTAL_LIMIT');
        total += length;
        const records = [];
        for (let i = 0; i < length; i++) {
          const byte = chunk[i];
          if (byte === 0x0a) {
            if (used === 0) fail('INVALID_FRAMING');
            if (events >= limits.maxEvents) fail('EVENT_LIMIT');
            let raw;
            try { raw = utf8.decode(buffer.subarray(0, used)); }
            catch { fail('INVALID_UTF8'); }
            const event = parseRecord(raw, limits);
            records.push(Object.freeze({raw, event})); events++;
            buffer.fill(0, 0, used); used = 0;
          } else {
            if (byte < 0x20 || byte === 0x7f) fail('CONTROL_BYTE');
            if (used >= limits.maxRecordBytes) fail('RECORD_LIMIT');
            if (used >= limits.maxBufferedBytes) fail('BUFFER_LIMIT');
            if (!buffer) buffer = Buffer.alloc(limits.maxBufferedBytes);
            buffer[used++] = byte;
          }
        }
        return Object.freeze(records);
      } catch (error) {
        fail(error instanceof EngineEventsDecodeError ? error.code : 'DECODE_FAILED');
      }
    },
    finish() {
      requireOpen();
      if (used !== 0) fail('INCOMPLETE_RECORD');
      finished = true;
      buffer = null;
      return Object.freeze([]);
    },
  });
}

module.exports = {createEventDecoder, JsonNumber, EngineEventsDecodeError, MAX_LIMITS};
