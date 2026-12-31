'use strict'

// Added in the fork, not upstream's: cases body-parser 2.4.0's own suite
// doesn't reach, which the 100% coverage gate needs. Each checks 2.4.0's
// behaviour, and passes on the npm body-parser 2.4.0 too (BODY_PARSER=
// body-parser-2.4.0 runs this file against it).

const { afterEach, beforeEach, describe, it } = require('node:test')
const { Buffer } = require('node:buffer')
const assert = require('node:assert')
const http = require('node:http')
const { PassThrough } = require('node:stream')
const zlib = require('node:zlib')
const qs = require('qs')
const request = require('supertest')

const bodyParser = require(process.env.BODY_PARSER || '..')

describe('fork additions', function () {
  describe('json({ strict: false })', function () {
    it('should parse an empty body as {}', function (t, done) {
      request(createServer(bodyParser.json({ strict: false })))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('')
        .expect(200, '{}', done)
    })

    it('should 400 on malformed JSON, with the message of JSON.parse()', function (t, done) {
      let message
      try {
        JSON.parse('{"a":')
      } catch (e) {
        message = e.message
      }
      request(createServer(bodyParser.json({ strict: false })))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"a":')
        .expect(400, '[entity.parse.failed] ' + message + '|code:undefined|detail:undefined', done)
    })
  })

  describe('json({ reviver }) throwing', function () {
    it('should keep only the message and stack of the error it throws', function (t, done) {
      const parser = bodyParser.json({
        reviver: function () {
          throw Object.assign(new SyntaxError('reviver failed'), { code: 'E_REVIVER', detail: 1 })
        }
      })

      request(createServer(parser))
        .post('/')
        .set('Content-Type', 'application/json')
        .send('{"a":1}')
        .expect(400, '[entity.parse.failed] reviver failed|code:undefined|detail:undefined', done)
    })
  })

  describe('urlencoded() when qs.parse() throws something other than a RangeError', function () {
    let parse

    beforeEach(function () {
      parse = qs.parse
      qs.parse = function () {
        throw Object.assign(new TypeError('qs failed'), { code: 'E_QS' })
      }
    })

    afterEach(function () {
      qs.parse = parse
    })

    it('should pass the error on as a 400', function (t, done) {
      request(createServer(bodyParser.urlencoded({ extended: true })))
        .post('/')
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send('a=1')
        .expect(400, '[entity.parse.failed] qs failed|code:E_QS|detail:undefined', done)
    })
  })

  describe('an error from the decompression stream after the body is read', function () {
    // The stream is unpiped and destroyed once the body is read, so it emits
    // nothing more on its own; an error emitted on it anyway goes to the
    // listener read() adds, and doesn't throw.
    it('should be ignored', function (t, done) {
      const parser = bodyParser.json()
      let late

      const server = http.createServer(function (req, res) {
        let decoder
        const pipe = req.pipe
        req.pipe = function (destination) {
          decoder = destination
          return pipe.apply(this, arguments)
        }

        parser(req, res, function (err) {
          try {
            decoder.emit('error', new Error('late error'))
            late = 'ignored'
          } catch (e) {
            late = 'thrown: ' + e.message
          }
          res.statusCode = err ? err.status : 200
          res.end(err ? err.message : JSON.stringify(req.body))
        })
      })

      const test = request(server).post('/')
      test.set('Content-Type', 'application/json')
      test.set('Content-Encoding', 'gzip')
      test.write(zlib.gzipSync(Buffer.from('{"a":1}')))
      test.expect(200, '{"a":1}').end(function (err) {
        if (err) return done(err)
        assert.strictEqual(late, 'ignored')
        done()
      })
    })
  })

  describe('a compressed body in a stream that is not a request of Node.js', function () {
    // as in tests that call a parser without a server
    it('should be read, though it has no `complete`', function (t, done) {
      const headers = { 'content-type': 'application/json', 'content-encoding': 'gzip', 'transfer-encoding': 'chunked' }
      const req = Object.assign(new PassThrough(), { headers, method: 'POST', url: '/' })

      bodyParser.json()(req, {}, function (err) {
        if (err) return done(err)
        assert.deepStrictEqual(req.body, { a: 1 })
        done()
      })
      req.end(zlib.gzipSync('{"a":1}'))
    })
  })
})

function createServer(parser) {
  return http.createServer(function (req, res) {
    parser(req, res, function (err) {
      if (err) {
        res.statusCode = err.status
        res.end('[' + err.type + '] ' + err.message + '|code:' + err.code + '|detail:' + err.detail)
        return
      }

      res.statusCode = 200
      res.end(JSON.stringify(req.body))
    })
  })
}
