// The hand-written index.d.ts and the implementation's types must describe
// the same module: each is assignable to the other.
import bodyParser = require('..')
import type implementation = require('../src/index')
import type { IncomingMessage, ServerResponse } from 'node:http'

type Implementation = typeof implementation

const declared: typeof bodyParser = null as unknown as Implementation
const implemented: Implementation = bodyParser
void declared
void implemented

// the namespace's types and the source's are the same types
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const sameBodyParser: Same<bodyParser.BodyParser, implementation.BodyParser> = true
const sameOptions: Same<bodyParser.Options, implementation.Options> = true
const sameJson: Same<bodyParser.OptionsJson, implementation.OptionsJson> = true
const sameText: Same<bodyParser.OptionsText, implementation.OptionsText> = true
const sameUrlencoded: Same<bodyParser.OptionsUrlencoded, implementation.OptionsUrlencoded> = true
const sameParsers: Same<
  Pick<typeof bodyParser, 'json' | 'raw' | 'text' | 'urlencoded'>,
  Pick<Implementation, 'json' | 'raw' | 'text' | 'urlencoded'>
> = true
void [sameBodyParser, sameOptions, sameJson, sameText, sameUrlencoded, sameParsers]

// what users of @types/body-parser 2.2 write
declare const req: IncomingMessage
declare const res: ServerResponse

const jsonParser = bodyParser.json({
  limit: '1mb',
  strict: false,
  type: ['application/json', 'application/*+json'],
  reviver(key, value) {
    return key === 'date' ? new Date(value) : value
  },
  verify(request, response, buf, encoding) {
    void [request.headers, response.statusCode, buf.length, encoding.toUpperCase()]
  }
})
jsonParser(req, res, (err) => void err)
bodyParser.raw({ type: () => true, inflate: false })(req, res, () => {})
bodyParser.text({ defaultCharset: 'iso-8859-1', limit: 1024 })(req, res, () => {})
bodyParser.urlencoded({ extended: true, parameterLimit: 10, depth: 5, charsetSentinel: true })(req, res, () => {})
const parsers: bodyParser.BodyParser = bodyParser
void parsers

// @ts-expect-error limit is a number or a string
bodyParser.json({ limit: true })
// @ts-expect-error extended is a boolean
bodyParser.urlencoded({ extended: 'yes' })
