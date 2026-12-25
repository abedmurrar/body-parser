/*!
 * body-parser
 * Copyright(c) 2014-2015 Douglas Christopher Wilson
 * MIT Licensed
 */

'use strict'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type bodyParser = require('../../index')
import type Read = require('../read')

/**
 * Module dependencies.
 *
 * Loaded with `require` and typed with `typeof import(...)`, so the compiled
 * output calls them directly, with no interop helpers in between.
 */

const debug = (require('debug') as typeof import('debug'))('body-parser:raw')
const read = require('../read') as typeof import('../read')
const { normalizeOptions, passthrough } = require('../utils') as typeof import('../utils')

/**
 * Module exports.
 *
 * `export =` compiles to `module.exports = raw` alone, which tsc puts at the
 * end of the file, with no `__esModule` marker, as in 2.4.0; nothing runs
 * while the module loads that could read it earlier.
 */

export = raw

/**
 * Create a middleware to parse raw bodies.
 *
 * @param {Object} [options]
 * @returns {Function}
 * @public
 */
function raw(options?: bodyParser.Options): Read.NextHandleFunction {
  const normalizedOptions = normalizeOptions(options, 'application/octet-stream')

  const readOptions = {
    ...normalizedOptions,
    // Skip charset validation and parse the body as is
    skipCharset: true
  }

  return function rawParser(req: IncomingMessage, res: ServerResponse, next: Read.NextFunction): void {
    read(req, res, next, passthrough, debug, readOptions)
  }
}
