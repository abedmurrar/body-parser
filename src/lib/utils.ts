'use strict'

import type { IncomingMessage } from 'node:http'
import type bodyParser = require('../index')

/**
 * Module dependencies.
 *
 * Loaded with `require` and typed with `typeof import(...)`, so the compiled
 * output calls them directly, with no interop helpers in between.
 */

const bytes = require('bytes') as typeof import('bytes')
const typeis = require('type-is') as typeof import('type-is')

/**
 * What normalizeOptions() returns.
 * @private
 */
interface NormalizedOptions {
  inflate: boolean
  limit: number
  verify: NonNullable<bodyParser.Options['verify']> | false
  defaultCharset: string
  shouldParse: (req: IncomingMessage) => unknown
}

/**
 * Module exports.
 *
 * `export =` compiles to `module.exports = { normalizeOptions, passthrough }`,
 * which tsc puts at the end of the file, with no `__esModule` marker, as in
 * 2.4.0; both are function declarations, so the object holds the same
 * functions there. Node's `import` takes the names it lists from that object
 * literal (cjs-module-lexer), as in 2.4.0.
 */
export = {
  normalizeOptions,
  passthrough
}

/**
 * Get the simple type checker.
 *
 * @param {string | string[]} type
 * @returns {Function}
 * @private
 */
function typeChecker(type: string | string[]): (req: IncomingMessage) => boolean {
  return function checkType(req: IncomingMessage): boolean {
    // @types/type-is (1.6) has no overload for `string | string[]`; type-is 2
    // takes either
    return Boolean(typeis(req, type as string[]))
  }
}

/**
 * Normalizes the common options for all parsers.
 *
 * @param {Object} options options to normalize
 * @param {string | string[] | Function} defaultType default content type(s) or a function to determine it
 * @returns {Object}
 * @private
 */
function normalizeOptions(
  // (every parser but raw() takes a defaultCharset)
  options: (bodyParser.Options & { defaultCharset?: string | undefined }) | undefined,
  defaultType: string | string[] | ((req: IncomingMessage) => unknown)
): NormalizedOptions {
  if (!defaultType) {
    // Parsers must define a default content type
    throw new TypeError('defaultType must be provided')
  }

  const inflate = options?.inflate !== false
  const limit =
    typeof options?.limit === 'undefined' || options?.limit === null
      ? 102400 // 100kb default
      : bytes.parse(options.limit)
  const type = options?.type || defaultType
  const verify = options?.verify || false
  const defaultCharset = options?.defaultCharset || 'utf-8'

  if (limit === null) {
    throw new TypeError(`option limit "${String((options as bodyParser.Options).limit)}" is invalid`)
  }

  if (verify !== false && typeof verify !== 'function') {
    throw new TypeError('option verify must be function')
  }

  // create the appropriate type checking function
  const shouldParse = typeof type !== 'function' ? typeChecker(type) : type

  return {
    inflate,
    limit,
    verify,
    defaultCharset,
    shouldParse
  }
}

/**
 * Passthrough function that returns input unchanged.
 * Used by parsers that don't need to transform the data.
 *
 * @param {*} value
 * @returns {*}
 * @private
 */
function passthrough<T>(value: T): T {
  return value
}
