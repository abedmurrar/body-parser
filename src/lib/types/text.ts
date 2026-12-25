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

const debug = (require('debug') as typeof import('debug'))('body-parser:text')
const read = require('../read') as typeof import('../read')
const { normalizeOptions, passthrough } = require('../utils') as typeof import('../utils')

/**
 * Module exports.
 *
 * `export =` compiles to `module.exports = text` alone, which tsc puts at the
 * end of the file, with no `__esModule` marker, as in 2.4.0; nothing runs
 * while the module loads that could read it earlier.
 */

export = text

/**
 * Create a middleware to parse text bodies.
 *
 * @param {Object} [options]
 * @returns {Function}
 * @public
 */
function text(options?: bodyParser.OptionsText): Read.NextHandleFunction {
  const normalizedOptions = normalizeOptions(options, 'text/plain')

  return function textParser(req: IncomingMessage, res: ServerResponse, next: Read.NextFunction): void {
    read(req, res, next, passthrough, debug, normalizedOptions)
  }
}
