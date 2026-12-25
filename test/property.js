'use strict'

// The fork must behave exactly as body-parser 2.4.0 does. `reference` is the
// npm package itself, installed as body-parser-2.4.0, on the same bytes,
// content-type, debug, http-errors, iconv-lite, on-finished, qs, raw-body
// and type-is.
//
// Each case builds a parser twice, once with each module, from the same
// spec, and sends the same request through each on a real HTTP server, from
// a raw socket; the two observations must be equal:
//
//   * The parser: json(), raw(), text() or urlencoded(), with options
//     missing, null, a primitive, or an object read through a Proxy that
//     logs every read (so the options are read in the same order): limits
//     (numbers, `bytes` strings, junk), inflate, strict, reviver, type (a
//     string, an array, a function), verify (one that passes, throws, throws
//     an error with a status or a type, or isn't a function),
//     defaultCharset, extended, parameterLimit, depth, charsetSentinel and
//     interpretNumericEntities, with valid and invalid values. Recorded:
//     what the parser function throws, and the middleware's name and length.
//   * The request: its method; a body (JSON, valid or not, strict-mode
//     violations, whitespace; urlencoded with many parameters, arrays,
//     nesting, charset sentinels, numeric entities; any text; random bytes;
//     sometimes over 100kb) in utf-8, latin1, utf-16 (either order, with a
//     byte-order mark or not); a Content-Type (missing, with any charset
//     and other parameters, any case, invalid); a Content-Encoding
//     (identity, gzip, deflate, br, zstd, unknown ones, and compressed
//     bodies that are corrupted, truncated or have bytes after them); a
//     Content-Length that matches, is missing (chunked), is longer than the
//     body (the client then closes its side) or shorter (with bytes after
//     it); and before the parser runs, a req.body already set, the request
//     read already, or the parser run twice.
//   * The answer: how next() was called (how many times, with how many
//     arguments, and the error: its class, name, message, stack's first
//     line, and every own property, such as status, statusCode, expose,
//     type, charset, encoding, limit, length, received, expected and body),
//     what the middleware throws, req.body (deeply, with prototypes), every
//     call of type(), verify() and reviver(), every debug() message, the
//     response the client gets, and any process warning.
//
// Also the export (its shape and property descriptors, and each file's)
// and the names `import` sees for each file.
//
// fast-check picks the cases with a fixed seed (PROPERTY_SEED to change it;
// PROPERTY_RUNS for the number of runs), so every run checks the same ones.

const { after, before, describe, it } = require('node:test')
const assert = require('node:assert')
const { Buffer } = require('node:buffer')
const { execFileSync } = require('node:child_process')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const zlib = require('node:zlib')
const createDebug = require('debug')
const fc = require('fast-check')
const iconv = require('iconv-lite')
const fork = require('..')
const reference = require('body-parser-2.4.0')

const SEED = Number(process.env.PROPERTY_SEED) || 2040
const RUNS = Number(process.env.PROPERTY_RUNS) || 800
// a case that never settles fails the test instead of stalling the run
const TIMEOUT = { timeout: 300000 }

const forkRoot = path.dirname(require.resolve('..'))
const referenceRoot = path.dirname(require.resolve('body-parser-2.4.0'))
const FILES = [
  'index.js',
  'lib/read.js',
  'lib/utils.js',
  'lib/types/json.js',
  'lib/types/raw.js',
  'lib/types/text.js',
  'lib/types/urlencoded.js'
]

const hasZstd = typeof zlib.zstdCompressSync === 'function'

// --- debug() and warnings ----------------------------------------------------

// every debug() message of body-parser's namespaces, without colors or times
let debugLog = null
createDebug.enable('body-parser:*')
createDebug.formatArgs = function () {}
createDebug.log = function (...args) {
  if (debugLog) debugLog.push([this.namespace, ...args])
}

let warnings = null
process.on('warning', function (warning) {
  if (warnings) warnings.push([warning.name, warning.code, warning.message])
})

// --- describing values -------------------------------------------------------

function protoName(value) {
  const proto = Object.getPrototypeOf(value)
  if (proto === null) return 'null'
  if (proto === Object.prototype) return 'Object'
  if (proto === Array.prototype) return 'Array'
  return proto.constructor ? 'other:' + proto.constructor.name : 'other'
}

function describeValue(value, depth = 0) {
  if (value === null) return null
  switch (typeof value) {
    case 'undefined':
      return { undefined: true }
    case 'number':
      return { number: Object.is(value, -0) ? '-0' : String(value) }
    case 'string':
    case 'boolean':
      return value
    case 'bigint':
    case 'symbol':
      return { [typeof value]: String(value) }
    case 'function':
      return { function: value.name, length: value.length }
  }
  if (depth > 60) return { deep: true }
  if (Buffer.isBuffer(value)) return { buffer: value.toString('hex') }
  if (value instanceof Error) return describeError(value)
  if (value instanceof Date) return { date: String(value.getTime()) }
  const out = { proto: protoName(value), own: [] }
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    out.own.push([
      String(key),
      desc.enumerable,
      'value' in desc ? describeValue(desc.value, depth + 1) : { accessor: true }
    ])
  }
  return out
}

function describeError(err) {
  if (!(err instanceof Error)) return { thrown: describeValue(err) }
  const chain = []
  for (let p = Object.getPrototypeOf(err); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    chain.push(Object.hasOwn(p, 'constructor') ? p.constructor.name : '?')
  }
  const own = []
  for (const key of Reflect.ownKeys(err).sort((a, b) => String(a).localeCompare(String(b)))) {
    const desc = Object.getOwnPropertyDescriptor(err, key)
    if (key === 'stack') {
      own.push(['stack', desc.enumerable, typeof err.stack === 'string' ? err.stack.split('\n')[0] : err.stack])
      continue
    }
    own.push([String(key), desc.enumerable, 'value' in desc ? describeValue(desc.value, 1) : { accessor: true }])
  }
  return {
    class: err.constructor.name,
    chain,
    name: err.name,
    message: err.message,
    status: err.status,
    statusCode: err.statusCode,
    expose: err.expose,
    type: err.type,
    own
  }
}

// --- the servers -------------------------------------------------------------

// One server per module; each request carries the case's handler in
// `current`, set just before it is sent.
const current = new Map()
const servers = new Map()

function startServer(lib) {
  const server = http.createServer(function (req, res) {
    current.get(lib)(req, res)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

before(async function () {
  for (const lib of [fork, reference]) servers.set(lib, await startServer(lib))
})

after(function () {
  for (const server of servers.values()) server.close()
})

// The request as bytes, sent on a raw socket, so the Content-Length and the
// body can disagree. The response is read until the server closes.
function buildRequest(spec) {
  const body = spec.bytes
  const head = [spec.method + ' / HTTP/1.1', 'Host: localhost', 'Connection: close']
  if (spec.contentType !== undefined) head.push('Content-Type: ' + spec.contentType)
  if (spec.contentEncoding !== undefined) head.push('Content-Encoding: ' + spec.contentEncoding)
  const parts = []
  switch (spec.length) {
    case 'none':
      break
    case 'chunked': {
      head.push('Transfer-Encoding: chunked')
      const third = Math.ceil(body.length / 3) || 1
      for (let i = 0; i < body.length; i += third) {
        const chunk = body.subarray(i, i + third)
        parts.push(Buffer.from(chunk.length.toString(16) + '\r\n'), chunk, Buffer.from('\r\n'))
      }
      parts.push(Buffer.from('0\r\n\r\n'))
      break
    }
    case 'longer':
      head.push('Content-Length: ' + (body.length + spec.lengthDelta))
      parts.push(body)
      break
    case 'shorter':
      head.push('Content-Length: ' + Math.max(0, body.length - spec.lengthDelta))
      parts.push(body)
      break
    default:
      head.push('Content-Length: ' + body.length)
      parts.push(body)
  }
  return Buffer.concat([Buffer.from(head.join('\r\n') + '\r\n\r\n', 'latin1'), ...parts])
}

function send(lib, spec) {
  const { port } = servers.get(lib).address()
  return new Promise((resolve) => {
    const chunks = []
    let error = null
    const socket = net.connect(port, '127.0.0.1', function () {
      // with a longer Content-Length, the client closes its side after the
      // body, so the server sees the request end early
      if (spec.length === 'longer') socket.end(buildRequest(spec))
      else socket.write(buildRequest(spec))
    })
    socket.on('data', (chunk) => chunks.push(chunk))
    socket.on('error', (err) => {
      error = err.code
    })
    socket.on('close', function () {
      const text = Buffer.concat(chunks).toString('latin1')
      resolve({ error, response: text.replace(/\r\nDate: [^\r]*/, '') })
    })
  })
}

// --- building a case ---------------------------------------------------------

class VerifyError extends Error {}

function buildOptions(spec, log) {
  if (spec === undefined || spec === null || typeof spec !== 'object') return spec
  const target = {}
  for (const [key, value] of spec) {
    if (key === 'type' && value && value.fn) {
      target.type = function type(req) {
        log.push(['type()', req.method, req.headers['content-type'], arguments.length])
        if (value.fn === 'throws') throw new TypeError('type failed')
        return value.fn === 'truthy' ? 'yes' : value.fn === 'json' ? /json/.test(req.headers['content-type']) : value.fn
      }
    } else if (key === 'verify' && value && value.fn) {
      target.verify = function verify(req, res, buf, encoding) {
        log.push([
          'verify()',
          req instanceof http.IncomingMessage,
          res instanceof http.ServerResponse,
          describeValue(buf),
          encoding,
          arguments.length
        ])
        if (value.fn === 'pass') return
        if (value.fn === 'throws') throw new VerifyError('verify failed')
        if (value.fn === 'status') throw Object.assign(new VerifyError('verify status'), { status: value.status })
        if (value.fn === 'type') throw Object.assign(new VerifyError('verify type'), { type: 'my.type', extra: 1 })
        if (value.fn === 'string') throw 'verify string'
        if (buf.length > 3) throw new VerifyError('too long')
      }
    } else if (key === 'reviver' && value && value.fn) {
      target.reviver = function reviver(k, v) {
        log.push(['reviver()', k, describeValue(v), arguments.length])
        if (value.fn === 'throws' && k === 'bad') {
          throw Object.assign(new SyntaxError('reviver failed'), { code: 'E_REVIVER' })
        }
        if (value.fn === 'double' && typeof v === 'number') return v * 2
        if (value.fn === 'drop' && k === 'a') return undefined
        return v
      }
    } else {
      target[key] = value
    }
  }
  return new Proxy(target, {
    get(t, key, receiver) {
      log.push(['get', String(key)])
      return Reflect.get(t, key, receiver)
    },
    has(t, key) {
      log.push(['has', String(key)])
      return Reflect.has(t, key)
    },
    ownKeys(t) {
      log.push(['ownKeys'])
      return Reflect.ownKeys(t)
    },
    getOwnPropertyDescriptor(t, key) {
      log.push(['getOwnPropertyDescriptor', String(key)])
      return Reflect.getOwnPropertyDescriptor(t, key)
    }
  })
}

function observe(lib, spec) {
  const log = []
  const result = { log }
  debugLog = []
  warnings = []
  let middleware
  try {
    middleware = lib[spec.parser](buildOptions(spec.options, log))
  } catch (err) {
    result.threw = describeError(err)
    result.debug = debugLog
    debugLog = null
    return Promise.resolve(result)
  }
  result.middleware = { name: middleware.name, length: middleware.length }
  result.calls = []

  return new Promise(function (resolve) {
    let settled = false
    let clientDone = null
    let serverDone = false
    let requestClosed = false
    let timer = null

    function finish() {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // a moment for any later next() call
      setTimeout(function () {
        result.debug = debugLog
        result.warnings = warnings
        debugLog = null
        warnings = null
        if (spec.length !== 'shorter') result.client = clientDone
        resolve(result)
      }, 5)
    }

    function check() {
      if (!clientDone) return
      if (serverDone) return finish()
      if (requestClosed && !timer) timer = setTimeout(finish, 40)
    }

    // a case that never settles: what was seen so far
    const cap = setTimeout(finish, 3000)
    cap.unref()

    current.set(lib, function handle(req, res) {
      req.on('close', function () {
        requestClosed = true
        check()
      })

      function respond(err) {
        if (res.headersSent) return
        res.statusCode = err ? (typeof err.status === 'number' ? err.status : 500) : 200
        res.end(JSON.stringify(err ? { type: err.type, message: err.message } : describeValue(req.body)))
      }

      function run(step) {
        try {
          middleware(req, res, function next(err) {
            result.calls.push({
              step,
              args: arguments.length,
              err: err === undefined ? 'undefined' : describeError(err),
              hasBody: 'body' in req,
              body: describeValue(req.body)
            })
            if (spec.precondition === 'twice' && step === 1 && !err) return run(2)
            serverDone = true
            respond(err)
            check()
          })
        } catch (err) {
          result.calls.push({ step, threw: describeError(err) })
          serverDone = true
          respond(err)
          check()
        }
      }

      if (spec.precondition === 'presetBody') req.body = { preset: true }
      if (spec.precondition === 'consumed') {
        req.resume()
        req.on('end', () => run(1))
      } else {
        run(1)
      }
    })

    send(lib, spec).then(function (client) {
      clientDone = client
      check()
    })
  })
}

// A compressed request that ends before its Content-Length: body-parser
// 2.4.0's decoder never heard of the early close, so its middleware never
// called next(), unless the decoder had already failed on the bytes or (for
// brotli) finished. The fork's decoder hears of it (upstream's unreleased
// fix, upstream PR 781), so the request is aborted, as an uncompressed one
// that ends early always was: one call, with a request.aborted error, where
// 2.4.0 made none or one. Which comes first when the decoder could also
// finish or fail is timing. Its debug lines stop where 2.4.0's parse lines
// would start, and the rest must still match.
const DECODED = ['gzip', 'x-gzip', 'deflate', 'br', 'zstd']

function abortedWhileDecoding(spec, ours, theirs) {
  const header = String(spec.encoding.header || '').toLowerCase()
  return (
    spec.length === 'longer' &&
    DECODED.includes(header) &&
    // options that throw make no middleware, so no calls
    Array.isArray(theirs.calls) &&
    Array.isArray(ours.calls) &&
    theirs.calls.length <= 1 &&
    ours.calls.length === 1 &&
    ours.calls[0].step === 1 &&
    ours.calls[0].err !== undefined &&
    ours.calls[0].err.type === 'request.aborted' &&
    ours.calls[0].err.status === 400
  )
}

async function same(spec) {
  const ours = await observe(fork, spec)
  const theirs = await observe(reference, spec)
  if (abortedWhileDecoding(spec, ours, theirs)) {
    // the fork stops before 2.4.0's parse lines, if 2.4.0 got that far
    assert.deepStrictEqual(ours.debug, theirs.debug.slice(0, ours.debug.length))
    assert.deepStrictEqual({ ...ours, calls: theirs.calls, debug: theirs.debug }, theirs)
    return
  }
  assert.deepStrictEqual(ours, theirs)
}

// --- the cases ---------------------------------------------------------------

const JSON_BODIES = [
  '{"user":"tobi"}',
  ' {"a":1}',
  '\n[1,2]',
  '\t\r\n {"a": true}',
  ' \u00a0{"a":1}',
  'true',
  ' true',
  '"str"',
  '1',
  'null',
  '{:',
  '{"user"',
  '',
  ' ',
  '  \t\r\n',
  '{"a":1}x',
  '{"__proto__":{"x":1},"a":1}',
  '{"constructor":{"prototype":{"x":1}}}',
  '\ufeff{"a":1}',
  '[]',
  '{}',
  '{"a":[1,{"b":null}],"bad":2}',
  '{"bad":1}',
  'undefined',
  "{'a':1}",
  '#',
  '###',
  'x#y',
  '{"a":"\\ud800"}',
  '{"a":"é☃"}',
  '[1,2,3,{"a":-0}]',
  '{"a":1e400}'
]

const URLENCODED_BODIES = [
  'user=tobi',
  'a=1&b=2',
  '',
  'a',
  'a=',
  '=1',
  '&&&',
  'a=1&a=2',
  'a[]=1&a[]=2',
  'a[0]=x&a[1]=y',
  'a[b][c][d]=1',
  'a[b]=1&a=2',
  '__proto__[x]=1',
  'hasOwnProperty=1&toString=2',
  'constructor[prototype][x]=1',
  'utf8=%E2%9C%93&a=%C3%A9',
  'utf8=%26%2310003%3B&a=%E9',
  'a=%E9&b=%C3%A9',
  'a=&#9786;',
  'a=%26%239786%3B',
  'a=%zz&b=%',
  'a+b=c+d',
  'a=1;b=2',
  'a.b=1',
  'a[100]=x',
  'a[1000]=x',
  'a[]=1&a[b]=2'
]

const charString = fc.string({ unit: fc.constantFrom('a', 'b', '=', '&', '[', ']', '%', '2', '0', 'é', ' ', '+', '.') })

const deepBody = fc.integer({ min: 0, max: 40 }).map((n) => 'a' + '[b]'.repeat(n) + '=1')
const manyParams = fc
  .integer({ min: 0, max: 1100 })
  .map((n) => Array.from({ length: n }, (_, i) => 'p' + i + '=' + (i % 7)).join('&'))
const manyArray = fc.integer({ min: 0, max: 130 }).map((n) => Array.from({ length: n }, () => 'a[]=1').join('&'))

const jsonString = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...JSON_BODIES) },
  { weight: 2, arbitrary: fc.json() },
  {
    weight: 1,
    arbitrary: fc
      .tuple(fc.constantFrom('', ' ', '\n', '\t', ' \r\n'), fc.jsonValue())
      .map(([ws, v]) => ws + JSON.stringify(v))
  }
)

const urlencodedString = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...URLENCODED_BODIES) },
  { weight: 2, arbitrary: charString },
  { weight: 1, arbitrary: deepBody },
  { weight: 1, arbitrary: manyParams },
  { weight: 1, arbitrary: manyArray }
)

const anyString = fc.oneof(jsonString, urlencodedString, fc.string({ unit: 'binary', maxLength: 40 }))

// mostly the parser's own kind of body
const SOURCE = {
  json: fc.oneof({ weight: 4, arbitrary: jsonString }, { weight: 1, arbitrary: anyString }),
  urlencoded: fc.oneof({ weight: 4, arbitrary: urlencodedString }, { weight: 1, arbitrary: anyString }),
  text: anyString,
  raw: anyString
}

function encodeBody(text, charset) {
  switch (charset) {
    case 'latin1':
      return Buffer.from(text, 'latin1')
    case 'utf16le':
      return Buffer.from(text, 'utf16le')
    case 'utf16le-bom':
      return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
    case 'utf16be-bom':
      return iconv.encode(text, 'utf-16be', { addBOM: true })
    case 'utf16be':
      return iconv.encode(text, 'utf-16be')
    default:
      return Buffer.from(text, 'utf8')
  }
}

function plainBytes(parser) {
  return fc.oneof(
    {
      weight: 12,
      arbitrary: fc
        .tuple(
          SOURCE[parser],
          fc.constantFrom('utf8', 'utf8', 'utf8', 'utf8', 'latin1', 'utf16le', 'utf16le-bom', 'utf16be', 'utf16be-bom')
        )
        .map(([text, charset]) => encodeBody(text, charset))
    },
    { weight: 1, arbitrary: fc.uint8Array({ maxLength: 64 }).map((a) => Buffer.from(a)) },
    // over 100kb, the default limit
    { weight: 1, arbitrary: fc.constant(Buffer.from('{"a":"' + 'x'.repeat(103000) + '"}')) }
  )
}

const COMPRESS = {
  gzip: (b) => zlib.gzipSync(b),
  deflate: (b) => zlib.deflateSync(b),
  br: (b) => zlib.brotliCompressSync(b),
  zstd: (b) => (hasZstd ? zlib.zstdCompressSync(b) : b)
}

const encodingSpec = fc.oneof(
  { weight: 5, arbitrary: fc.constant({ header: undefined, compress: 'none', damage: 'none' }) },
  {
    weight: 3,
    arbitrary: fc.record({
      header: fc.constantFrom(
        undefined,
        '',
        'identity',
        'IDENTITY',
        'gzip',
        'gzip',
        'Gzip',
        'deflate',
        'deflate',
        'br',
        'zstd',
        'compress',
        'gzip, deflate',
        'x-gzip'
      ),
      // what is done to the bytes: compressed as the header says, or not,
      // then left alone, corrupted, truncated, or followed by more bytes
      compress: fc.constantFrom('gzip', 'deflate', 'br', 'zstd', 'header', 'header', 'header', 'header', 'none'),
      damage: fc.constantFrom('none', 'none', 'none', 'none', 'flip', 'truncate', 'trailing')
    })
  }
)

function applyEncoding(bytes, enc) {
  const algorithm = enc.compress === 'header' ? (enc.header || '').toLowerCase() : enc.compress
  let out = COMPRESS[algorithm] ? COMPRESS[algorithm](bytes) : bytes
  if (enc.damage === 'flip' && out.length > 4) {
    out = Buffer.from(out)
    const i = Math.floor(out.length / 2)
    out[i] ^= 0xff
    out[i + 1] ^= 0x55
  } else if (enc.damage === 'truncate') {
    out = out.subarray(0, Math.floor(out.length / 2))
  } else if (enc.damage === 'trailing') {
    out = Buffer.concat([out, Buffer.from([0x00]), Buffer.alloc(64, 0x58)])
  }
  return out
}

const TYPES = {
  json: 'application/json',
  raw: 'application/octet-stream',
  text: 'text/plain',
  urlencoded: 'application/x-www-form-urlencoded'
}

const anyType = fc.constantFrom(
  'application/json',
  'application/vnd.api+json',
  'text/plain',
  'text/html',
  'application/x-www-form-urlencoded',
  'application/octet-stream',
  'Application/JSON',
  'TEXT/PLAIN',
  'application/*',
  'image/png',
  'multipart/form-data',
  'json',
  '',
  'application/json, text/plain',
  'application/ json'
)

const charsetParam = fc.oneof(
  { weight: 8, arbitrary: fc.constantFrom('', '; charset=utf-8') },
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      '; charset=UTF-8',
      '; charset="utf-8"',
      '; charset=utf8',
      '; charset=latin1',
      '; charset=iso-8859-1',
      '; charset=ISO-8859-1',
      '; charset=utf-16',
      '; charset=utf-16le',
      '; charset=utf-16be',
      '; charset=ucs-2',
      '; charset=koi8-r',
      '; charset=win1252',
      '; charset=x-bogus',
      '; charset=utf-999',
      '; charset=',
      '; charset',
      '; foo=bar',
      '; foo=bar; charset=utf-8',
      ';charset=utf-8',
      '; Charset=UTF-8',
      '; charset=us-ascii',
      '; charset=binary',
      '; charset=hex',
      '; charset=base64',
      '; charset=utf-32',
      '; charset=utf-7',
      '; charset=utf-8; charset=latin1'
    )
  }
)

function contentType(parser) {
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant(undefined) },
    // mostly the parser's own type
    { weight: 8, arbitrary: charsetParam.map((params) => TYPES[parser] + params) },
    { weight: 2, arbitrary: fc.tuple(anyType, charsetParam).map(([type, params]) => type + params) }
  )
}

function weighted(valid, junk) {
  return fc.oneof({ weight: 4, arbitrary: valid }, { weight: 1, arbitrary: junk })
}

const junk = fc.constantFrom(undefined, null, true, false, 0, 1, -1, '', 'yes', {}, [])

const limitValue = weighted(
  fc.oneof(
    fc.constantFrom(undefined, null, 0, 1, 10, 100, 1000, 102400, 1.5),
    fc.constantFrom('1kb', '10b', '1mb', '100', ' 5 kb', '0.5kb', '1 gb', '100kb', '20B'),
    fc.integer({ min: 0, max: 2000 })
  ),
  fc.constantFrom(-1, NaN, Infinity, 'abc', '', '-1kb', true, false, {}, [], [5])
)

const optionEntry = fc.oneof(
  fc.tuple(fc.constant('limit'), limitValue),
  fc.tuple(fc.constant('inflate'), weighted(fc.boolean(), junk)),
  fc.tuple(fc.constant('strict'), weighted(fc.boolean(), junk)),
  fc.tuple(
    fc.constant('reviver'),
    weighted(
      fc.constantFrom({ fn: 'log' }, { fn: 'double' }, { fn: 'throws' }, { fn: 'drop' }),
      fc.constantFrom(undefined, null, 'x', 1)
    )
  ),
  fc.tuple(
    fc.constant('type'),
    weighted(
      fc.oneof(
        fc.constantFrom(
          'application/json',
          'json',
          '*/*',
          'text/*',
          'application/*+json',
          'urlencoded',
          'bin',
          'text/plain',
          'application/octet-stream',
          ['json', 'text/plain'],
          ['application/x-www-form-urlencoded', '+json'],
          'image/png'
        ),
        fc.constantFrom({ fn: true }, { fn: false }, { fn: 'truthy' }, { fn: 'json' }, { fn: 'throws' }, { fn: 0 })
      ),
      fc.constantFrom([], '', 0, false, 'not a type', undefined)
    )
  ),
  fc.tuple(
    fc.constant('verify'),
    weighted(
      fc.constantFrom(
        { fn: 'pass' },
        { fn: 'throws' },
        { fn: 'type' },
        { fn: 'string' },
        { fn: 'short' },
        { fn: 'status', status: 400 },
        { fn: 'status', status: 402 },
        { fn: 'status', status: 500 },
        { fn: 'status', status: 'bogus' }
      ),
      fc.constantFrom(undefined, null, false, 0, '', 'yes', 1, true, {})
    )
  ),
  fc.tuple(
    fc.constant('defaultCharset'),
    weighted(
      fc.constantFrom(undefined, 'utf-8', 'iso-8859-1'),
      fc.constantFrom('latin1', 'utf-16le', 'utf-16', 'bogus', '', 'UTF-8', 'koi8-r', null, 0)
    )
  ),
  fc.tuple(fc.constant('extended'), weighted(fc.boolean(), junk)),
  fc.tuple(
    fc.constant('parameterLimit'),
    weighted(
      fc.constantFrom(undefined, 1, 2, 3, 5, 10, 1000, 1001, Infinity, 2.7, '5'),
      fc.constantFrom(0, -1, NaN, 'abc', null, true, '')
    )
  ),
  fc.tuple(
    fc.constant('depth'),
    weighted(fc.constantFrom(undefined, 0, 1, 2, 5, 32, 33, Infinity, 1.5, '2'), fc.constantFrom(-1, NaN, 'abc', null))
  ),
  fc.tuple(fc.constant('charsetSentinel'), weighted(fc.boolean(), junk)),
  fc.tuple(fc.constant('interpretNumericEntities'), weighted(fc.boolean(), junk))
)

const optionsSpec = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom(undefined, null, 'options', 0, true) },
  { weight: 10, arbitrary: fc.uniqueArray(optionEntry, { selector: (entry) => entry[0], maxLength: 6 }) }
)

const caseSpec = fc.constantFrom('json', 'raw', 'text', 'urlencoded').chain(function (parser) {
  return fc
    .record({
      options: optionsSpec,
      method: fc.constantFrom('POST', 'POST', 'POST', 'POST', 'PUT', 'GET', 'DELETE'),
      plain: plainBytes(parser),
      encoding: encodingSpec,
      contentType: contentType(parser),
      length: fc.oneof(
        { weight: 12, arbitrary: fc.constant('exact') },
        { weight: 4, arbitrary: fc.constantFrom('chunked', 'longer', 'shorter', 'none') }
      ),
      lengthDelta: fc.integer({ min: 1, max: 12 }),
      precondition: fc.constantFrom('normal', 'normal', 'normal', 'normal', 'normal', 'presetBody', 'consumed', 'twice')
    })
    .map(function (spec) {
      const bytes = spec.length === 'none' ? Buffer.alloc(0) : applyEncoding(spec.plain, spec.encoding)
      return {
        parser,
        options: spec.options,
        method: spec.method,
        contentType: spec.contentType,
        contentEncoding: spec.encoding.header,
        encoding: spec.encoding,
        length: spec.length,
        lengthDelta: spec.lengthDelta,
        precondition: spec.precondition,
        bytes
      }
    })
})

// requests each parser reads: its own type, with valid options (verify and
// reviver included), so most reach parse()
const VALID_OPTIONS = {
  json: ['limit', 'inflate', 'strict', 'reviver', 'type', 'verify', 'defaultCharset'],
  raw: ['limit', 'inflate', 'type', 'verify'],
  text: ['limit', 'inflate', 'type', 'verify', 'defaultCharset'],
  urlencoded: [
    'limit',
    'inflate',
    'type',
    'verify',
    'defaultCharset',
    'extended',
    'parameterLimit',
    'depth',
    'charsetSentinel',
    'interpretNumericEntities'
  ]
}

const validValue = {
  limit: fc.constantFrom(undefined, 20, 100, 1000, '1kb', '100kb', '50b'),
  inflate: fc.boolean(),
  strict: fc.boolean(),
  reviver: fc.constantFrom({ fn: 'log' }, { fn: 'double' }, { fn: 'throws' }, { fn: 'drop' }),
  type: fc.constantFrom(undefined, '*/*', { fn: true }, { fn: 'json' }),
  verify: fc.constantFrom(
    { fn: 'pass' },
    { fn: 'throws' },
    { fn: 'type' },
    { fn: 'short' },
    { fn: 'status', status: 400 }
  ),
  defaultCharset: fc.constantFrom('utf-8', 'iso-8859-1'),
  extended: fc.boolean(),
  parameterLimit: fc.constantFrom(1, 2, 3, 5, 1000, Infinity, 2.7),
  depth: fc.constantFrom(0, 1, 2, 5, 32, Infinity),
  charsetSentinel: fc.boolean(),
  interpretNumericEntities: fc.boolean()
}

const readCaseSpec = fc.constantFrom('json', 'raw', 'text', 'urlencoded').chain(function (parser) {
  return fc
    .record({
      options: fc
        .subarray(VALID_OPTIONS[parser])
        .chain((keys) => fc.tuple(...keys.map((k) => validValue[k].map((v) => [k, v])))),
      plain: fc.tuple(SOURCE[parser], fc.constantFrom('utf8', 'utf8', 'utf8', 'latin1')),
      charset: fc.constantFrom('', '', '; charset=utf-8', '; charset=iso-8859-1', '; charset=utf-16'),
      encoding: fc.constantFrom(undefined, undefined, 'gzip', 'deflate', 'br'),
      length: fc.constantFrom('exact', 'exact', 'chunked')
    })
    .map(function (spec) {
      const encoding = { header: spec.encoding, compress: 'header', damage: 'none' }
      return {
        parser,
        options: spec.options,
        method: 'POST',
        contentType: TYPES[parser] + spec.charset,
        contentEncoding: spec.encoding,
        encoding,
        length: spec.length,
        lengthDelta: 1,
        precondition: 'normal',
        bytes: applyEncoding(encodeBody(spec.plain[0], spec.plain[1]), encoding)
      }
    })
})

// --- the properties ----------------------------------------------------------

describe('property: the same as body-parser 2.4.0', function () {
  it('the parsers and their middleware, on random options and requests', TIMEOUT, async function () {
    await fc.assert(fc.asyncProperty(caseSpec, same), { numRuns: RUNS, seed: SEED })
  })

  it('requests each parser reads, with valid options', TIMEOUT, async function () {
    await fc.assert(fc.asyncProperty(readCaseSpec, same), { numRuns: Math.ceil(RUNS / 2), seed: SEED })
  })

  it('every Content-Encoding and charset, with each parser and the default options', TIMEOUT, async function () {
    const encodings = [undefined, 'identity', 'gzip', 'deflate', 'br', 'zstd', 'compress']
    const charsets = ['', '; charset=utf-8', '; charset=latin1', '; charset=utf-16', '; charset=x-bogus']
    for (const parser of Object.keys(TYPES)) {
      for (const header of encodings) {
        for (const charset of charsets) {
          const encoding = { header, compress: 'header', damage: 'none' }
          await same({
            parser,
            options: undefined,
            method: 'POST',
            contentType: TYPES[parser] + charset,
            contentEncoding: header,
            encoding,
            length: 'exact',
            lengthDelta: 1,
            precondition: 'normal',
            bytes: applyEncoding(Buffer.from(parser === 'json' ? '{"a":"é"}' : 'a=%C3%A9&b=é'), encoding)
          })
        }
      }
    }
  })

  it('urlencoded() at its depth, parameterLimit and arrayLimit limits', TIMEOUT, async function () {
    const bodies = []
    for (const n of [0, 1, 2, 31, 32, 33]) bodies.push('a' + '[b]'.repeat(n) + '=1')
    for (const n of [1, 2, 3, 100, 101, 1000, 1001]) {
      bodies.push(Array.from({ length: n }, (_, i) => 'p' + i + '=1').join('&'))
      bodies.push(Array.from({ length: n }, () => 'a[]=1').join('&'))
    }
    const optionSets = [undefined]
    for (const extended of [false, true]) {
      for (const depth of [undefined, 1, 32]) {
        for (const parameterLimit of [undefined, 2, 1000]) {
          const options = [['extended', extended]]
          if (depth !== undefined) options.push(['depth', depth])
          if (parameterLimit !== undefined) options.push(['parameterLimit', parameterLimit])
          optionSets.push(options)
        }
      }
    }
    for (const options of optionSets) {
      for (const body of bodies) {
        await same({
          parser: 'urlencoded',
          options,
          method: 'POST',
          contentType: TYPES.urlencoded,
          contentEncoding: undefined,
          encoding: { header: undefined, compress: 'none', damage: 'none' },
          length: 'exact',
          lengthDelta: 1,
          precondition: 'normal',
          bytes: Buffer.from(body)
        })
      }
    }
  })

  it('options the parsers throw for', TIMEOUT, async function () {
    const bad = [
      ['limit', 'abc'],
      ['limit', true],
      ['limit', {}],
      ['verify', 'yes'],
      ['verify', 1],
      ['defaultCharset', 'latin1'],
      ['parameterLimit', 0],
      ['parameterLimit', 'abc'],
      ['parameterLimit', null],
      ['depth', -1],
      ['depth', 'abc']
    ]
    for (const parser of ['json', 'raw', 'text', 'urlencoded']) {
      for (const [key, value] of bad) {
        for (const extended of [undefined, true]) {
          const options = [[key, value]]
          if (extended) options.push(['extended', true])
          await same({
            parser,
            options,
            method: 'POST',
            contentType: 'application/json',
            contentEncoding: undefined,
            encoding: { header: undefined, compress: 'none', damage: 'none' },
            length: 'exact',
            lengthDelta: 1,
            precondition: 'normal',
            bytes: Buffer.from('{}')
          })
        }
      }
    }
  })

  it('the export: the same shape and property descriptors, in each file', function () {
    function describeExport(value) {
      const out = { type: typeof value }
      if (typeof value === 'function') {
        out.name = value.name
        out.length = value.length
        out.prototype = value.prototype && Object.getOwnPropertyNames(value.prototype)
      }
      out.own = Reflect.ownKeys(value).map(function (key) {
        const desc = Object.getOwnPropertyDescriptor(value, key)
        const v = desc.value
        return [
          String(key),
          desc.writable,
          desc.enumerable,
          desc.configurable,
          typeof v === 'function' ? { function: v.name, length: v.length } : describeValue(v)
        ]
      })
      return out
    }
    for (const file of FILES) {
      assert.deepStrictEqual(
        describeExport(require(path.join(forkRoot, file))),
        describeExport(require(path.join(referenceRoot, file))),
        file
      )
    }
    // the deprecated bodyParser() throws, with any arguments
    for (const args of [[], [{}], [{ extended: true }]]) {
      assert.deepStrictEqual(
        describeError(captureThrow(() => fork(...args))),
        describeError(captureThrow(() => reference(...args)))
      )
    }
    // the subpaths package.json exports
    assert.deepStrictEqual(require('../package.json').exports, require('body-parser-2.4.0/package.json').exports)
  })
})

function captureThrow(fn) {
  try {
    fn()
  } catch (err) {
    return err
  }
  return undefined
}

describe('property: what `import` sees, as body-parser 2.4.0', function () {
  // Node's own import, in a child process: the names it lists come from
  // cjs-module-lexer reading the compiled file, so an `__esModule` marker or
  // an export it can't see changes them
  it('the same names in each file, and default is module.exports', function () {
    const script = [
      "import { createRequire } from 'node:module'",
      "import { pathToFileURL } from 'node:url'",
      'const require = createRequire(import.meta.url)',
      'const out = []',
      'for (const file of process.argv.slice(1)) {',
      '  const ns = await import(pathToFileURL(file).href)',
      '  out.push({ names: Object.keys(ns), same: ns.default === require(file) })',
      '}',
      'console.log(JSON.stringify(out))'
    ].join('\n')
    function names(root) {
      return JSON.parse(
        execFileSync(
          process.execPath,
          ['--input-type=module', '-e', script, ...FILES.map((file) => path.join(root, file))],
          { encoding: 'utf8' }
        )
      )
    }
    const ours = names(forkRoot)
    const theirs = names(referenceRoot)
    assert.deepStrictEqual(ours, theirs)
    for (const entry of ours) assert.strictEqual(entry.same, true)
  })
})
