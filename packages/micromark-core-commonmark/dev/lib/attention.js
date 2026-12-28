/**
 * @import {
 *   Code,
 *   Construct,
 *   Event,
 *   Point,
 *   Resolver,
 *   State,
 *   TokenizeContext,
 *   Tokenizer,
 *   Token
 * } from 'micromark-util-types'
 */

import {ok as assert} from 'devlop'
import {push, splice} from 'micromark-util-chunked'
import {classifyCharacter} from 'micromark-util-classify-character'
import {resolveAll} from 'micromark-util-resolve-all'
import {codes, constants, types} from 'micromark-util-symbol'

/** @type {Construct} */
export const attention = {
  name: 'attention',
  resolveAll: resolveAllAttention,
  tokenize: tokenizeAttention
}

/**
 * Take all events and resolve attention to emphasis or strong.
 *
 * @type {Resolver}
 */
// eslint-disable-next-line complexity
function resolveAllAttention(events, context) {
  /** @type {Array<Event>} */
  const left = []
  /** @type {Map<number, {openers: Array<number>, bottoms: Array<number>}>} */
  const stateByMarker = new Map()
  let read = 0

  // Walk through all events.
  while (read < events.length) {
    const enterEvent = events[read++]
    const closeToken = enterEvent[1]

    if (enterEvent[0] !== 'enter' || closeToken.type !== 'attentionSequence') {
      left.push(enterEvent)
      continue
    }

    const exitEvent = events[read++]
    const marker = context.sliceSerialize(closeToken).charCodeAt(0)
    let state = stateByMarker.get(marker)

    if (!state) {
      state = {openers: [], bottoms: [0, 0, 0, 0, 0, 0]}
      stateByMarker.set(marker, state)
    }

    let pushCloser = true

    while (closeToken._close) {
      const closeLength = closeToken.end.offset - closeToken.start.offset
      const bucket = (closeToken._open ? 3 : 0) + (closeLength % 3)
      const bottom = state.bottoms[bucket]
      let stackIndex = state.openers.length
      let matched = false

      while (stackIndex-- > bottom) {
        const open = state.openers[stackIndex]
        const openToken = left[open][1]
        const openLength = openToken.end.offset - openToken.start.offset

        // If the opening can close or the closing can open,
        // and the close size *is not* a multiple of three,
        // but the sum of the opening and closing size *is* multiple of three,
        // then don’t match.
        if (
          (openToken._close || closeToken._open) &&
          closeLength % 3 &&
          !((openLength + closeLength) % 3)
        ) {
          continue
        }

        // Number of markers to use from the sequence.
        const use = openLength > 1 && closeLength > 1 ? 2 : 1

        const start = {...openToken.end}
        const end = {...closeToken.start}
        movePoint(start, -use)
        movePoint(end, use)

        const openingSequence = {
          type: use > 1 ? types.strongSequence : types.emphasisSequence,
          start,
          end: {...openToken.end}
        }
        const closingSequence = {
          type: use > 1 ? types.strongSequence : types.emphasisSequence,
          start: {...closeToken.start},
          end
        }
        const text = {
          type: use > 1 ? types.strongText : types.emphasisText,
          start: {...openToken.end},
          end: {...closeToken.start}
        }
        const group = {
          type: use > 1 ? types.strong : types.emphasis,
          start: {...openingSequence.start},
          end: {...closingSequence.end}
        }

        openToken.end = {...openingSequence.start}
        closeToken.start = {...closingSequence.end}

        const keepOpener = openToken.end.offset > openToken.start.offset
        state.openers.length = keepOpener ? stackIndex + 1 : stackIndex

        let b = -1
        while (++b < 6) {
          state.bottoms[b] = Math.min(state.bottoms[b], stackIndex)
        }

        for (const [otherMarker, otherState] of stateByMarker) {
          if (otherMarker !== marker) {
            while (
              otherState.openers.length > 0 &&
              otherState.openers[otherState.openers.length - 1] > open
            ) {
              otherState.openers.pop()
            }

            let ob = -1
            while (++ob < 6) {
              otherState.bottoms[ob] = Math.min(
                otherState.bottoms[ob],
                otherState.openers.length
              )
            }
          }
        }

        // Always populated by defaults.
        assert(
          context.parser.constructs.insideSpan.null,
          'expected `insideSpan` to be populated'
        )

        const inner = resolveAll(
          context.parser.constructs.insideSpan.null,
          left.slice(open + 1),
          context
        )

        const openEnter = left[open - 1]
        const openExit = left[open]
        left.length = open - 1

        if (keepOpener) {
          left.push(openEnter, openExit)
        }

        left.push(
          ['enter', group, context],
          ['enter', openingSequence, context],
          ['exit', openingSequence, context],
          ['enter', text, context]
        )
        push(left, inner)
        left.push(
          ['exit', text, context],
          ['enter', closingSequence, context],
          ['exit', closingSequence, context],
          ['exit', group, context]
        )

        matched = true
        break
      }

      if (!matched) {
        state.bottoms[bucket] = state.openers.length
        break
      }

      if (!(closeToken.end.offset - closeToken.start.offset)) {
        pushCloser = false
        break
      }
    }

    if (pushCloser) {
      const exitIndex = left.length + 1
      left.push(enterEvent, exitEvent)
      if (closeToken._open) {
        state.openers.push(exitIndex)
      }
    }
  }

  // Remove remaining sequences.
  let index = -1

  while (++index < left.length) {
    if (left[index][1].type === 'attentionSequence') {
      left[index][1].type = 'data'
    }
  }

  splice(events, 0, events.length, left)
  return events
}

/**
 * @this {TokenizeContext}
 *   Context.
 * @type {Tokenizer}
 */
function tokenizeAttention(effects, ok) {
  const attentionMarkers = this.parser.constructs.attentionMarkers.null
  const previous = this.previous
  const before = classifyCharacter(previous)

  /** @type {NonNullable<Code>} */
  let marker

  return start

  /**
   * Before a sequence.
   *
   * ```markdown
   * > | **
   *     ^
   * ```
   *
   * @type {State}
   */
  function start(code) {
    assert(
      code === codes.asterisk || code === codes.underscore,
      'expected asterisk or underscore'
    )
    marker = code
    effects.enter('attentionSequence')
    return inside(code)
  }

  /**
   * In a sequence.
   *
   * ```markdown
   * > | **
   *     ^^
   * ```
   *
   * @type {State}
   */
  function inside(code) {
    if (code === marker) {
      effects.consume(code)
      return inside
    }

    const token = effects.exit('attentionSequence')

    // To do: next major: move this to resolver, just like `markdown-rs`.
    const after = classifyCharacter(code)

    // Always populated by defaults.
    assert(attentionMarkers, 'expected `attentionMarkers` to be populated')

    // Note: `*` and `_` are in `attentionMarkers` through core.
    // They are excluded here as the loosening is meant for markers registered
    // by *other* constructs (such as GFM strikethrough’s `~`).
    const open =
      !after ||
      (after === constants.characterGroupPunctuation && before) ||
      (attentionMarkers.includes(code) &&
        code !== codes.asterisk &&
        code !== codes.underscore)
    const close =
      !before ||
      (before === constants.characterGroupPunctuation && after) ||
      (attentionMarkers.includes(previous) &&
        previous !== codes.asterisk &&
        previous !== codes.underscore)

    token._open = Boolean(
      marker === codes.asterisk ? open : open && (before || !close)
    )
    token._close = Boolean(
      marker === codes.asterisk ? close : close && (after || !open)
    )
    return ok(code)
  }
}

/**
 * Move a point a bit.
 *
 * Note: `move` only works inside lines! It’s not possible to move past other
 * chunks (replacement characters, tabs, or line endings).
 *
 * @param {Point} point
 *   Point.
 * @param {number} offset
 *   Amount to move.
 * @returns {undefined}
 *   Nothing.
 */
function movePoint(point, offset) {
  point.column += offset
  point.offset += offset
  point._bufferIndex += offset
}
