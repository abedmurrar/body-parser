/*!
 * body-parser
 * Copyright(c) 2014-2015 Douglas Christopher Wilson
 * MIT Licensed
 */

'use strict'

import type { Buffer } from 'node:buffer'
import type * as http from 'node:http'
import type Read = require('./lib/read')

/**
 * @typedef {Object} Parsers
 * @property {Function} json JSON parser
 * @property {Function} raw Raw parser
 * @property {Function} text Text parser
 * @property {Function} urlencoded URL-encoded parser
 */

/**
 * Module exports.
 *
 * As in 2.4.0: `module.exports` is bodyParser(), and the parsers are set on
 * it through `exports`, so Node's `import`, which takes the names it lists
 * from the text of the file (cjs-module-lexer), finds them in the
 * `exports.json =` lines, as in 2.4.0. The `export =` at the end of the file,
 * which gives the module its types, compiles to `module.exports = bodyParser`
 * there, the same value again, and to no `__esModule` marker.
 * @type {Function & Parsers}
 */
exports = module.exports = bodyParser

/**
 * JSON parser.
 * @public
 */
exports.json = require('./lib/types/json') as typeof import('./lib/types/json')

/**
 * Raw parser.
 * @public
 */
exports.raw = require('./lib/types/raw') as typeof import('./lib/types/raw')

/**
 * Text parser.
 * @public
 */
exports.text = require('./lib/types/text') as typeof import('./lib/types/text')

/**
 * URL-encoded parser.
 * @public
 */
exports.urlencoded = require('./lib/types/urlencoded') as typeof import('./lib/types/urlencoded')

/**
 * Create a middleware to parse json and urlencoded bodies.
 *
 * (The first line is @types/body-parser's signature, which emits nothing;
 * the function itself takes no arguments and always throws, as in 2.4.0.)
 *
 * @deprecated
 * @public
 */
function bodyParser(
  options?: bodyParser.OptionsJson & bodyParser.OptionsText & bodyParser.OptionsUrlencoded
): Read.NextHandleFunction
function bodyParser(): never {
  throw new Error('The bodyParser() generic has been split into individual middleware to use instead.')
}

/**
 * The types this module exports, merged with the function (types only, so
 * nothing is emitted). They are @types/body-parser 2.2's (DefinitelyTyped,
 * MIT), so code typed against it compiles unchanged; the parsers are the
 * properties set above.
 * @public
 */

declare namespace bodyParser {
  const json: typeof import('./lib/types/json')
  const raw: typeof import('./lib/types/raw')
  const text: typeof import('./lib/types/text')
  const urlencoded: typeof import('./lib/types/urlencoded')

  interface BodyParser {
    /**
     * @deprecated Use the individual `json`/`raw`/`text`/`urlencoded` middlewares.
     * In body-parser 1.x this combined middleware is deprecated; in 2.x calling it throws
     * "The bodyParser() generic has been split into individual middleware to use instead."
     */
    (options?: OptionsJson & OptionsText & OptionsUrlencoded): Read.NextHandleFunction
    /**
     * Returns middleware that only parses json and only looks at requests
     * where the Content-Type header matches the type option.
     */
    json(options?: OptionsJson): Read.NextHandleFunction
    /**
     * Returns middleware that parses all bodies as a Buffer and only looks at requests
     * where the Content-Type header matches the type option.
     */
    raw(options?: Options): Read.NextHandleFunction

    /**
     * Returns middleware that parses all bodies as a string and only looks at requests
     * where the Content-Type header matches the type option.
     */
    text(options?: OptionsText): Read.NextHandleFunction
    /**
     * Returns middleware that only parses urlencoded bodies and only looks at requests
     * where the Content-Type header matches the type option
     */
    urlencoded(options?: OptionsUrlencoded): Read.NextHandleFunction
  }

  interface Options {
    /** When set to true, then deflated (compressed) bodies will be inflated; when false, deflated bodies are rejected. Defaults to true. */
    inflate?: boolean | undefined
    /**
     * Controls the maximum request body size. If this is a number,
     * then the value specifies the number of bytes; if it is a string,
     * the value is passed to the bytes library for parsing. Defaults to '100kb'.
     */
    limit?: number | string | undefined
    /**
     * The type option is used to determine what media type the middleware will parse
     */
    type?: string | string[] | ((req: http.IncomingMessage) => any) | undefined
    /**
     * The verify option, if supplied, is called as verify(req, res, buf, encoding),
     * where buf is a Buffer of the raw request body and encoding is the encoding of the request.
     */
    verify?(req: http.IncomingMessage, res: http.ServerResponse, buf: Buffer, encoding: string): void
  }

  interface OptionsJson extends Options {
    /**
     * The reviver option is passed directly to JSON.parse as the second argument.
     */
    reviver?(key: string, value: any): any
    /**
     * When set to `true`, will only accept arrays and objects;
     * when `false` will accept anything JSON.parse accepts. Defaults to `true`.
     */
    strict?: boolean | undefined
    /**
     * Specify the default character set for the json content if the charset
     * is not specified in the Content-Type header of the request.
     * Defaults to `utf-8`. Ignored by body-parser 1.x.
     */
    defaultCharset?: string | undefined
  }

  interface OptionsText extends Options {
    /**
     * Specify the default character set for the text content if the charset
     * is not specified in the Content-Type header of the request.
     * Defaults to `utf-8`.
     */
    defaultCharset?: string | undefined
  }

  interface OptionsUrlencoded extends Options {
    /**
     * The extended option allows to choose between parsing the URL-encoded data
     * with a simple parser (when `false`) or the qs library (when `true`).
     * Defaults to `false` in body-parser 2.x (`true` in 1.x).
     */
    extended?: boolean | undefined
    /**
     * The parameterLimit option controls the maximum number of parameters
     * that are allowed in the URL-encoded data. If a request contains more parameters than this value,
     * a 413 will be returned to the client. Defaults to 1000.
     */
    parameterLimit?: number | undefined
    /**
     * The maximum depth of nested objects the qs library will parse when `extended` is `true`.
     * Inputs nested deeper than this are rejected with a 400 error. Defaults to `32`.
     * Supported since body-parser 1.20.3.
     */
    depth?: number | undefined
    /**
     * The default charset to parse as, if not specified in the Content-Type header.
     * Must be either `utf-8` or `iso-8859-1`. Defaults to `utf-8`.
     * Since body-parser 2.0.
     */
    defaultCharset?: string | undefined
    /**
     * Whether to let the value of the `utf8` parameter take precedence as the charset selector.
     * It requires the form to contain a parameter named `utf8` with a value of `✓`. Defaults to `false`.
     * Since body-parser 2.0.
     */
    charsetSentinel?: boolean | undefined
    /**
     * Whether to decode numeric entities such as `&#9786;` when parsing an iso-8859-1 form.
     * Defaults to `false`. Since body-parser 2.0.
     */
    interpretNumericEntities?: boolean | undefined
  }
}

export = bodyParser
