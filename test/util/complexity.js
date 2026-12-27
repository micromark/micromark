/**
 * @typedef Verdict
 *   Result of checking one input pattern.
 * @property {string} culprit
 *   Function (`url:name`) whose work grew most beyond linear;
 *   `url:name via Array#splice` when that work was done by a builtin it
 *   called, and `unknown` when no function could be blamed.
 * @property {number} growth
 *   Growth of work per byte over the last doubling (`1` is linear).
 * @property {number} size
 *   Input size (in bytes) that the last measurement was made at.
 *
 * @typedef Options
 *   Configuration.
 * @property {((key: string) => boolean) | undefined} [blame]
 *   Check whether a function (`url:name`) can be the culprit (default: all);
 *   useful to skip shared helpers that everything calls.
 * @property {number | undefined} [start=256]
 *   Smallest input size in bytes.
 * @property {number | undefined} [limit=16384]
 *   Largest input size in bytes.
 * @property {number | undefined} [suspect=1.03]
 *   Growth of work per byte, per doubling, above which bigger inputs are
 *   tried.
 * @property {number | undefined} [fail=1.1]
 *   Growth of work per byte, at the last doubling, above which the pattern is
 *   reported;
 *   `O(n log n)` is `1.08` there with the default sizes.
 * @property {number | undefined} [certain=1.5]
 *   Growth of work per byte, at any doubling, above which the pattern is
 *   reported without trying bigger inputs;
 *   `O(n ** 2)` approaches `2`.
 */

import inspector from 'node:inspector/promises'

// `Array.prototype` is typed as `any`.
const arrayPrototype = /** @type {object} */ (Reflect.getPrototypeOf([]))

/**
 * Builtins that do work proportional to what they are given, with how to
 * turn a call into an amount of work: the number of elements or characters
 * that are moved, copied, or looked at.
 *
 * @type {ReadonlyArray<[prototype: object, name: string, cost: (self: {length: number}, parameters: ReadonlyArray<unknown>, result: unknown) => number]>}
 */
const builtins = [
  [arrayPrototype, 'concat', resultLength],
  [arrayPrototype, 'join', resultLength],
  [arrayPrototype, 'shift', selfLength],
  [arrayPrototype, 'slice', resultLength],
  [arrayPrototype, 'splice', spliceCost],
  [arrayPrototype, 'unshift', selfLength],
  [String.prototype, 'replace', selfLength],
  [String.prototype, 'replaceAll', selfLength],
  [String.prototype, 'slice', resultLength],
  [String.prototype, 'substring', resultLength],
  [String.prototype, 'toLowerCase', selfLength],
  [String.prototype, 'toUpperCase', selfLength]
]

/**
 * Create a meter that counts work done in certain files.
 *
 * Work is the number of times blocks of code ran, as counted by V8,
 * plus the number of elements and characters handled by builtins such as
 * `splice` and `slice`.
 * That number depends on the input and not on the machine,
 * so there are no timings and no flaky thresholds.
 * Work done inside other builtins (such as regular expressions) is not seen.
 *
 * Must be called before the code to measure is imported.
 * Does not work together with `NODE_V8_COVERAGE` (so not under `c8`).
 * Wraps builtins for as long as the process lives.
 *
 * @param {(url: string) => boolean} include
 *   Check whether a file is measured.
 * @param {((url: string) => boolean) | undefined} [blame]
 *   Check whether functions in a file can be named as the caller of a builtin
 *   (default: all); useful to skip shared helpers.
 * @returns {Promise<(run: () => undefined, trace?: boolean | undefined) => Promise<Map<string, number>>>}
 *   Function that runs `run` and resolves to work per function;
 *   work in builtins is keyed as `builtin:name`, or when `trace` is on (which
 *   is slow) as `url:function via name` for the function that called it.
 */
export async function createMeter(include, blame) {
  /** @type {Map<string, number> | undefined} */
  let work
  let tracing = false
  const session = new inspector.Session()
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.startPreciseCoverage', {
    callCount: true,
    detailed: true
  })

  for (const [prototype, name, cost] of builtins) {
    const methods =
      /** @type {Record<string, (...parameters: Array<unknown>) => unknown>} */ (
        prototype
      )
    const original = methods[name]
    const label =
      (prototype === arrayPrototype ? 'Array' : 'String') + '#' + name

    /**
     * @this {{length: number}}
     * @param {Array<unknown>} parameters
     * @returns {unknown}
     */
    methods[name] = function (...parameters) {
      const result = Reflect.apply(original, this, parameters)

      if (work) {
        const current = work
        // Turn off while tracking, as that uses builtins too.
        work = undefined
        const key = (tracing ? caller() + ' via ' : 'builtin:') + label
        current.set(
          key,
          (current.get(key) || 0) + cost(this, parameters, result)
        )
        work = current
      }

      return result
    }
  }

  return async function (run, trace) {
    /** @type {Map<string, number>} */
    const result = new Map()
    // Taking also resets.
    await session.post('Profiler.takePreciseCoverage')
    tracing = trace || false
    work = result

    try {
      run()
    } finally {
      work = undefined
    }

    const coverage = await session.post('Profiler.takePreciseCoverage')

    for (const script of coverage.result) {
      if (!include(script.url)) {
        continue
      }

      for (const d of script.functions) {
        let count = 0
        for (const range of d.ranges) {
          count += range.count
        }

        if (count === 0) {
          continue
        }

        const key = script.url + ':' + d.functionName
        result.set(key, (result.get(key) || 0) + count)
      }
    }

    return result
  }

  /**
   * @returns {string}
   *   Closest measured function (`url:name`) on the stack.
   */
  function caller() {
    const lines = (new Error('x').stack || '').split('\n')

    for (const line of lines) {
      const match = /^\s*at (?:async )?(?:new )?(\S+) \((.+):\d+:\d+\)$/.exec(
        line
      )

      if (match && include(match[2]) && (!blame || blame(match[2]))) {
        return match[2] + ':' + match[1].split('.').pop()
      }
    }

    return 'unknown'
  }
}

/**
 * @param {{length: number}} self
 *   Context object.
 * @returns {number}
 *   Size of the thing called on.
 */
function selfLength(self) {
  return self.length
}

/**
 * @param {{length: number}} _
 *   Context object.
 * @param {ReadonlyArray<unknown>} _1
 *   Parameters.
 * @param {unknown} result
 *   Result.
 * @returns {number}
 *   Size of the result.
 */
function resultLength(_, _1, result) {
  // Only used for builtins that return strings or arrays.
  return /** @type {{length: number}} */ (result).length
}

/**
 * @param {{length: number}} self
 *   Array, after splicing.
 * @param {ReadonlyArray<unknown>} parameters
 *   Parameters.
 * @param {unknown} result
 *   Removed elements.
 * @returns {number}
 *   Number of elements removed, added, and moved.
 */
function spliceCost(self, parameters, result) {
  const removed = /** @type {ReadonlyArray<unknown>} */ (result).length
  const added = Math.max(parameters.length - 2, 0)
  const before = self.length - added + removed
  const start = Number(parameters[0]) || 0
  const from = start < 0 ? Math.max(before + start, 0) : Math.min(start, before)
  return before - from + added
}

/**
 * Check whether work grows faster than input.
 *
 * Doubles the input, starting small, for as long as work per byte keeps
 * growing, and reports when that growth is big, speeds up, or is still there
 * at the largest size.
 *
 * @param {Awaited<ReturnType<typeof createMeter>>} meter
 *   Meter.
 * @param {(input: string) => undefined} run
 *   Code to measure.
 * @param {(size: number) => string} generate
 *   Generate an input of about `size` bytes.
 * @param {Readonly<Options> | undefined} [options]
 *   Configuration (optional).
 * @returns {Promise<Verdict | undefined>}
 *   Verdict if work grows faster than input, nothing otherwise.
 */
export async function findSuperlinear(meter, run, generate, options) {
  const settings = options || {}
  const limit = settings.limit || 16_384
  const suspect = settings.suspect || 1.03
  const fail = settings.fail || 1.1
  const certain = settings.certain || 1.5
  let size = settings.start || 256
  let input = generate(size)
  let work = await meter(() => run(input))
  let growth = Infinity

  while (size < limit) {
    const previousWork = work
    const previousInput = input
    const previousGrowth = growth
    size *= 2
    input = generate(size)
    work = await meter(() => run(input))
    growth =
      total(work) / input.length / (total(previousWork) / previousInput.length)

    if (growth < suspect) {
      return
    }

    // Stop early when growth is clear or speeds up: with `O(n log n)`, it
    // slows down.
    if (
      growth > certain ||
      (growth > fail && (size >= limit || growth > previousGrowth))
    ) {
      const scale = input.length / previousInput.length
      let culprit = most(work, function (key, count) {
        const expected = scale * (previousWork.get(key) || 0)
        return settings.blame && !settings.blame(key) ? 0 : count - expected
      })

      // Find who called the builtin.
      if (culprit.startsWith('builtin:')) {
        const via = ' via ' + culprit.slice(8)
        culprit = most(await meter(() => run(input), true), function (key, d) {
          return key.endsWith(via) ? d : 0
        })
      }

      return {culprit: culprit || 'unknown', growth, size: input.length}
    }
  }
}

/**
 * @param {Map<string, number>} work
 *   Work per function.
 * @param {(key: string, count: number) => number} score
 *   Score a function.
 * @returns {string}
 *   Function with the highest score above `0`, if any.
 */
function most(work, score) {
  let result = ''
  let highest = 0

  for (const [key, count] of work) {
    const value = score(key, count)

    if (value > highest) {
      highest = value
      result = key
    }
  }

  return result
}

/**
 * @param {Map<string, number>} work
 *   Work per function.
 * @returns {number}
 *   Total work.
 */
function total(work) {
  let sum = 0
  for (const count of work.values()) {
    sum += count
  }

  return sum
}
