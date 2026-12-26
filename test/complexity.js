/**
 * @import {Event} from 'micromark-util-types'
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import {createMeter, findSuperlinear} from './util/complexity.js'

// The meter must exist before the code it measures is loaded.
const meter = await createMeter(function (url) {
  return url.includes('/packages/micromark')
}, blame)
const {compile, parse, postprocess, preprocess} = await import('micromark')
const {types} = await import('micromark-util-symbol')
const {commonmark} = await import('commonmark.json')

/**
 * Functions known to do more than linear work, with an input that shows it
 * and where it is tracked.
 * Remove them when they are fixed: the test fails when one is listed but not
 * found.
 */
const known = [
  // `a* ` repeated: GH-275.
  'micromark-core-commonmark/dev/lib/attention.js:resolveAllAttention',
  'micromark-core-commonmark/dev/lib/attention.js:resolveAllAttention via Array#splice',
  // ``` ``\ ``` repeated.
  'micromark-core-commonmark/dev/lib/code-text.js:data',
  // `<![CDATA[`, `<!a`, or `<?` repeated.
  'micromark-core-commonmark/dev/lib/html-text.js:cdata',
  'micromark-core-commonmark/dev/lib/html-text.js:declaration',
  'micromark-core-commonmark/dev/lib/html-text.js:instruction',
  // `a <!-- b\n` repeated: GH-274.
  'micromark-core-commonmark/dev/lib/html-text.js:comment',
  // `[` repeated, then `]` repeated: GH-281.
  'micromark-core-commonmark/dev/lib/label-end.js:start via String#replace',
  // `> a\n\n` or `a\n=\n` repeated: GH-246, GH-263.
  'micromark-util-edit-map/dev/index.js:consume',
  'micromark-util-edit-map/dev/index.js:consume via Array#slice',
  // `* ` repeated, then `> ` repeated.
  'micromark/dev/lib/compile.js:prepareList',
  // `> a\n`, then `a\n` repeated: GH-265.
  'micromark/dev/lib/initialize/document.js:writeToChild',
  // `a&b\n` repeated: GH-278.
  'micromark/dev/lib/initialize/text.js:resolveAllText via Array#splice'
]

/**
 * Check whether a function can be blamed: shared helpers that everything
 * calls cannot.
 *
 * @param {string} key
 *   Function (`url:name`).
 * @returns {boolean}
 *   Whether `key` can be blamed.
 */
function blame(key) {
  return !/create-tokenizer|micromark-util-(?:character|chunked|normalize-identifier)/.test(
    key
  )
}

/**
 * Token types that are replaced by others before parsing is done.
 */
const unreachable = new Set([
  'chunkContent',
  'chunkDocument',
  'chunkFlow',
  'chunkString',
  'chunkText',
  'labelEnd',
  'labelImage',
  'labelLink'
])

/**
 * Small pieces of markdown.
 * Every ordered pair of them is checked, and each inside every wrapper.
 */
const fragments = [
  'a',
  ' ',
  '\t',
  '\n',
  '\n\n',
  '  \n',
  '\\',
  '\\\n',
  '*',
  '_',
  '**a',
  '*a*',
  '**a**',
  '\\*',
  '`',
  '``',
  '[',
  ']',
  '![',
  '(',
  ')',
  '](',
  '[a]',
  '[a](<b> "c")',
  '[a](b)',
  '![a](b)',
  '\n[a]: <b> "c"\n',
  '\n[a]: b\n',
  '"',
  '<',
  '>',
  '> ',
  '<a',
  '<a b="c">',
  '</a>',
  '<!--',
  '-->',
  '<?',
  '<!a',
  '<![CDATA[',
  ']]>',
  '\n<div>\n',
  '\n<pre>\n',
  '<a@b.c>',
  '<ab:c>',
  '&',
  '&amp;',
  '&#1;',
  '&#x1;',
  '#',
  '\n# a #\n',
  '\na\n===\n',
  '\n---\n',
  '* ',
  '\n- ',
  '\n1. ',
  ' '.repeat(4),
  '\n    a\n',
  '\n        a\n',
  '\n```a b\n',
  '\n~~~\n'
]

/**
 * Things to put fragments in, so that constructs nest in each other.
 *
 * @type {ReadonlyArray<[open: string, close: string]>}
 */
const wrappers = [
  ['*', '*'],
  ['**', '**'],
  ['*a', 'a*'],
  ['**a', 'a**'],
  ['[', '](a)'],
  ['![', '](a)'],
  ['[a](b', ')'],
  ['[a](b "', '")'],
  ['[a](\n  ', '\n  )'],
  ['\n[\\*]: b\n\n[a][', ']\n'],
  ['\n[a]: b\n\n![', '][]\n'],
  ['\n[', ']: b\n'],
  ['\n[a]: b', '\n'],
  ['\n[a]: b "', '"\n'],
  ['\n   [a]:\n   b\n   "', '"\n'],
  ['\n# ', '\n'],
  ['\n', '\n===\n'],
  ['\n   ', '\n   ---\n'],
  ['\n> ', '\n'],
  ['\n- ', '\n'],
  ['\n1. ', '\n'],
  ['\n- a\n\n  ', '\n'],
  ['\n1. a\n\n   ', '\n'],
  ['\n- a\n  ', '\n'],
  ['\n- ', '\n  ===\n'],
  ['\n- 1. ', '\n'],
  ['\n> 1. ', '\n>    a\n'],
  ['\n- a\n  > ', '\n  > a\n'],
  ['\n> ```\n> ', '\n'],
  ['\n> <div>\n> ', '\n\n'],
  ['\n  ```\n  ', '\n  ```\n'],
  ['\n- ```\n  ', '\n  ```\n'],
  ['<a b="', '">']
]

/**
 * Token types (`a`), nesting (`a>b`), and adjacency (`a+b`) in inputs made
 * from fragments, in all checked inputs, and in the examples of the spec.
 */
const coverage = {
  /** @type {Set<string>} */
  fragments: new Set(),
  /** @type {Set<string>} */
  all: new Set(),
  /** @type {Set<string>} */
  spec: new Set()
}

/** @type {Map<string, [growth: number, example: string]>} */
const found = new Map()

test('complexity', async function (t) {
  for (const d of commonmark) {
    cover(events(d.markdown), coverage.spec)
  }

  // Run everything a few times first, as counts settle after that.
  const warm = fragments.join('')
  for (let index = 0; index < 3; index++) {
    await meter(() => run(warm))
  }

  await t.test('should do linear work', async function () {
    for (const a of fragments) {
      for (const b of fragments) {
        await check('repeat', [a, b], coverage.fragments, a + b)

        if (a !== b) {
          await check('sandwich', [a, b], coverage.fragments, a, b)
        }
      }

      for (const [open, close] of wrappers) {
        await check(
          'wrap',
          [open, a, close],
          coverage.fragments,
          open + a + close
        )
      }
    }

    for (const d of commonmark) {
      await check('spec', [d.markdown], coverage.all, d.markdown)
    }

    assert.deepEqual(
      [...found].filter(([d]) => !known.includes(d)),
      [],
      'should do linear work, except in known functions'
    )
    assert.deepEqual(
      known.filter((d) => !found.has(d)),
      [],
      'should not list functions that are fixed as known'
    )
  })

  await t.test('should cover all token types w/ fragments', async function () {
    assert.deepEqual(
      Object.keys(types).filter(function (d) {
        return !coverage.fragments.has(d) && !unreachable.has(d)
      }),
      []
    )
  })

  await t.test(
    'should cover all nesting in the spec w/ fragments',
    async function () {
      assert.deepEqual(
        [...coverage.spec].filter(function (d) {
          return d.includes('>') && !coverage.fragments.has(d)
        }),
        []
      )
    }
  )

  await t.test('should cover all adjacency in the spec', async function () {
    assert.deepEqual(
      [...coverage.spec].filter(function (d) {
        return !coverage.fragments.has(d) && !coverage.all.has(d)
      }),
      []
    )
  })
})

/**
 * Check one pattern: `head` repeated, optionally followed by `tail` repeated.
 *
 * @param {string} shape
 *   Name of shape.
 * @param {ReadonlyArray<string>} parts
 *   Parts the pattern is made of, for the report.
 * @param {Set<string>} seen
 *   Where to track what the pattern covers.
 * @param {string} head
 *   Text to repeat.
 * @param {string | undefined} [tail]
 *   Text to repeat after `head` (optional).
 * @returns {Promise<undefined>}
 *   Nothing.
 */
async function check(shape, parts, seen, head, tail) {
  let first = true
  const verdict = await findSuperlinear(
    meter,
    function (input) {
      const result = events(input)

      // Looking at events is not measured, but takes time, so only do it
      // for the smallest input.
      if (first) {
        cover(result, seen)
        first = false
      }

      compile()(result)
    },
    function (size) {
      return tail
        ? head.repeat(Math.ceil(size / 2 / head.length)) +
            tail.repeat(Math.ceil(size / 2 / tail.length))
        : head.repeat(Math.ceil(size / head.length))
    },
    {blame}
  )

  if (verdict) {
    const culprit = verdict.culprit.replace(/^.*\/packages\//, '')
    const worst = found.get(culprit)

    if (!worst || worst[0] < verdict.growth) {
      found.set(culprit, [verdict.growth, shape + ' ' + JSON.stringify(parts)])
    }
  }
}

/**
 * @param {ReadonlyArray<Event>} events
 *   Events.
 * @param {Set<string>} seen
 *   Where to track token types, nesting, and adjacency.
 * @returns {undefined}
 *   Nothing.
 */
function cover(events, seen) {
  /** @type {Array<string>} */
  const stack = []
  /** @type {string | undefined} */
  let previous

  for (const [kind, token] of events) {
    if (kind === 'enter') {
      const parent = stack.at(-1)
      seen.add(token.type)
      if (parent) {
        seen.add(parent + '>' + token.type)
      }

      if (previous) {
        seen.add(previous + '+' + token.type)
      }

      stack.push(token.type)
    } else {
      stack.pop()
      previous = token.type
    }
  }
}

/**
 * @param {string} input
 *   Markdown.
 * @returns {Array<Event>}
 *   Events.
 */
function events(input) {
  return postprocess(
    parse()
      .document()
      .write(preprocess()(input, undefined, true))
  )
}

/**
 * @param {string} input
 *   Markdown.
 * @returns {undefined}
 *   Nothing.
 */
function run(input) {
  compile()(events(input))
}
