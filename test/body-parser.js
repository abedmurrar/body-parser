'use strict'

// body-parser 2.4.0's test/body-parser.js, on node:test.

const { describe, it } = require('node:test')
const assert = require('node:assert')

const bodyParser = require('..')

describe('bodyParser()', function () {
  it('should throw an error', function () {
    assert.throws(bodyParser, /bodyParser\(\) generic has been split/)
  })
})
