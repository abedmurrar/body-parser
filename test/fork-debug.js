'use strict'

// Added in the fork, not upstream's: the debug calls every request makes
// are behind `debug.enabled`, so a request with DEBUG off doesn't build
// their arguments. With a namespace enabled, including after the parser
// was made, the lines are body-parser 2.4.0's.

const { describe, it } = require('node:test')
const assert = require('node:assert')
const http = require('node:http')
const util = require('node:util')
const debug = require('debug')
const request = require('supertest')

const bodyParser = require('..')

// Sends one request through the parser with the body-parser namespaces
// enabled or not, and returns the lines logged, without their dates.
async function logged(parser, type, body, enabled) {
  const server = http.createServer(function (req, res) {
    parser(req, res, function (err) {
      res.statusCode = err ? err.status || 500 : 200
      res.end(err ? err.message : JSON.stringify(req.body))
    })
  })

  const previous = debug.disable()
  const log = debug.log
  const lines = []
  debug.log = function () {
    lines.push(util.format.apply(util, arguments).replace(/^\S+ /, ''))
  }
  if (enabled) debug.enable('body-parser:*')

  try {
    await request(server).post('/').set('Content-Type', type).send(body).expect(200)
  } finally {
    debug.disable()
    if (previous) debug.enable(previous)
    debug.log = log
  }

  return lines
}

describe('debug lines (fork)', function () {
  it('logs each step of json() when enabled after it was made', async function () {
    assert.deepStrictEqual(await logged(bodyParser.json(), 'application/json', '{"a":1}', true), [
      'body-parser:json content-type "application/json"',
      'body-parser:json content-encoding "identity"',
      'body-parser:json read body',
      'body-parser:json parse body',
      'body-parser:json parse json'
    ])
  })

  it('logs the same for json({ strict: false })', async function () {
    assert.deepStrictEqual(await logged(bodyParser.json({ strict: false }), 'application/json', '1', true), [
      'body-parser:json content-type "application/json"',
      'body-parser:json content-encoding "identity"',
      'body-parser:json read body',
      'body-parser:json parse body',
      'body-parser:json parse json'
    ])
  })

  it('names the urlencoded parser it used', async function () {
    const type = 'application/x-www-form-urlencoded'
    assert.deepStrictEqual((await logged(bodyParser.urlencoded(), type, 'a=1', true)).slice(-1), [
      'body-parser:urlencoded parse urlencoding'
    ])
    assert.deepStrictEqual((await logged(bodyParser.urlencoded({ extended: true }), type, 'a=1', true)).slice(-1), [
      'body-parser:urlencoded parse extended urlencoding'
    ])
  })

  it('logs nothing when no namespace is enabled', async function () {
    assert.deepStrictEqual(await logged(bodyParser.json(), 'application/json', '{"a":1}', false), [])
    assert.deepStrictEqual(await logged(bodyParser.json({ strict: false }), 'application/json', '1', false), [])
    assert.deepStrictEqual(
      await logged(bodyParser.urlencoded({ extended: true }), 'application/x-www-form-urlencoded', 'a=1', false),
      []
    )
  })
})
