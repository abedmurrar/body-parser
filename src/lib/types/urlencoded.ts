/*!
 * body-parser
 * Copyright(c) 2014 Jonathan Ong
 * Copyright(c) 2014-2015 Douglas Christopher Wilson
 * MIT Licensed
 */

'use strict'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { IParseOptions } from 'qs'
import type bodyParser = require('../../index')
import type Read = require('../read')

/**
 * Module dependencies.
 *
 * Loaded with `require` and typed with `typeof import(...)`, so the compiled
 * output calls them directly, with no interop helpers in between.
 * @private
 */

const createError = require('http-errors') as typeof import('http-errors')
const debug = (require('debug') as typeof import('debug'))('body-parser:urlencoded')
const read = require('../read') as typeof import('../read')
const qs = require('qs') as typeof import('qs')
const { normalizeOptions } = require('../utils') as typeof import('../utils')

/**
 * Module exports.
 *
 * `export =` compiles to `module.exports = urlencoded` alone, which tsc puts
 * at the end of the file, with no `__esModule` marker, as in 2.4.0; nothing
 * runs while the module loads that could read it earlier.
 */

export = urlencoded

/**
 * Create a middleware to parse urlencoded bodies.
 *
 * @param {Object} [options]
 * @returns {Function}
 * @public
 */
function urlencoded(options?: bodyParser.OptionsUrlencoded): Read.NextHandleFunction {
  const normalizedOptions = normalizeOptions(options, 'application/x-www-form-urlencoded')

  if (normalizedOptions.defaultCharset !== 'utf-8' && normalizedOptions.defaultCharset !== 'iso-8859-1') {
    throw new TypeError('option defaultCharset must be either utf-8 or iso-8859-1')
  }

  // create the appropriate query parser
  const parse = createQueryParser(options)

  const readOptions = {
    ...normalizedOptions,
    // assert charset
    isValidCharset: (charset: string) => charset === 'utf-8' || charset === 'iso-8859-1'
  }

  return function urlencodedParser(req: IncomingMessage, res: ServerResponse, next: Read.NextFunction): void {
    read(req, res, next, parse, debug, readOptions)
  }
}

/**
 * Get the extended query parser.
 *
 * @param {Object} options
 * @returns {Function}
 * @private
 */
function createQueryParser(
  options: bodyParser.OptionsUrlencoded | undefined
): (body: string, encoding: string) => unknown {
  const extended = Boolean(options?.extended)
  let parameterLimit = options?.parameterLimit !== undefined ? options?.parameterLimit : 1000
  const charsetSentinel = options?.charsetSentinel
  const interpretNumericEntities = options?.interpretNumericEntities
  const depth = extended ? (options?.depth !== undefined ? options?.depth : 32) : 0

  if (isNaN(parameterLimit) || parameterLimit < 1) {
    throw new TypeError('option parameterLimit must be a positive number')
  }

  if (isNaN(depth) || depth < 0) {
    throw new TypeError('option depth must be a zero or a positive number')
  }

  // Not in body-parser 2.4.0, where `| 0` alone made most larger numbers negative,
  // such as Number.MAX_SAFE_INTEGER, and so refused every body. No string has
  // room for so many parameters (expressjs/body-parser#785, open upstream)
  parameterLimit = parameterLimit > 0x7fffffff ? Infinity : parameterLimit | 0

  return function parse(body: string, encoding: string): unknown {
    if (!body.length) return {}

    const paramCount = parameterCount(body, parameterLimit)

    if (paramCount === undefined) {
      debug('too many parameters')
      throw createError(413, 'too many parameters', {
        type: 'parameters.too.many'
      })
    }

    const arrayLimit = extended ? Math.max(100, paramCount) : paramCount

    // Not in body-parser 2.4.0: the debug calls every request makes are
    // behind debug.enabled, so their arguments aren't built with DEBUG off
    if (debug.enabled) debug('parse ' + (extended ? 'extended ' : '') + 'urlencoding')
    try {
      return qs.parse(body, {
        allowPrototypes: true,
        arrayLimit,
        depth,
        charsetSentinel,
        interpretNumericEntities,
        // (read() has checked the charset: utf-8 or iso-8859-1)
        charset: encoding as IParseOptions['charset'],
        parameterLimit,
        strictDepth: true
      })
    } catch (err) {
      if (err instanceof RangeError) {
        throw createError(400, 'The input exceeded the depth', {
          type: 'querystring.parse.rangeError'
        })
      } else {
        throw err
      }
    }
  }
}

/**
 * Count the number of parameters, stopping once limit reached
 *
 * @param {string} body
 * @param {number} limit
 * @returns {number|undefined} Returns undefined if limit exceeded
 * @private
 */
function parameterCount(body: string, limit: number): number | undefined {
  let count = 0
  let index = -1
  do {
    count++
    if (count > limit) return undefined // Early exit if limit exceeded
    index = body.indexOf('&', index + 1)
  } while (index !== -1)
  return count
}
