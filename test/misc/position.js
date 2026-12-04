import assert from 'node:assert/strict'
import test from 'node:test'
import {parse, postprocess, preprocess} from 'micromark'

test('position', async function (t) {
  await t.test(
    'should end line endings before block quote prefixes w/ blank lines',
    async function () {
      assert.deepEqual(parseAndGetPositions('> a\n>\n> b', 'lineEnding'), [
        '1:4-2:1'
      ])
    }
  )

  await t.test(
    'should end line endings before block quote prefixes in fenced code',
    async function () {
      assert.deepEqual(
        parseAndGetPositions('> ```\n> a\n> ```', 'lineEnding'),
        ['1:6-2:1', '2:4-3:1']
      )
    }
  )

  await t.test(
    'should end line endings before block quote prefixes in html',
    async function () {
      assert.deepEqual(parseAndGetPositions('> <div>\n> a', 'lineEnding'), [
        '1:8-2:1'
      ])
    }
  )
})

/**
 * Parse `value`, get positions of tokens of `type`.
 *
 * @param {string} value
 *   Input.
 * @param {string} type
 *   Token type.
 * @returns {Array<string>}
 *   List of positions (`line:column-line:column`).
 */
function parseAndGetPositions(value, type) {
  const chunks = preprocess()(value, undefined, true)
  const events = postprocess(parse().document().write(chunks))
  /** @type {Array<string>} */
  const result = []

  for (const event of events) {
    const [kind, token] = event

    if (kind === 'enter' && token.type === type) {
      result.push(
        token.start.line +
          ':' +
          token.start.column +
          '-' +
          token.end.line +
          ':' +
          token.end.column
      )
    }
  }

  return result
}
