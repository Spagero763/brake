// Writes what the proof section shows from the output of a test run, so the page reports
// results and not a count of source lines.
//
//   tsx scripts/proof.ts [cargo test output] [replay check output]
//
// The first file is the saved output of `cargo test` (or BRAKE_TEST_OUTPUT, or
// app/test-output.local). The replay checks are run here unless a saved output is given
// (second argument, or BRAKE_REPLAY_OUTPUT). It reads the program and SDK directories and
// writes only its own file.
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Binary, Proof, Run, Suite } from '../src/data/proof-shapes.ts'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const OUT = fileURLToPath(new URL('../src/data/generated/proof.json', import.meta.url))
const FIXTURES = join(ROOT, 'programs/brake/tests/fixtures')
const CARGO_OUTPUT = process.argv[2] ?? process.env.BRAKE_TEST_OUTPUT ?? fileURLToPath(new URL('../test-output.local', import.meta.url))
const REPLAY_OUTPUT = process.argv[3] ?? process.env.BRAKE_REPLAY_OUTPUT ?? null

const git = (command: string) => execSync(`git ${command}`, { cwd: ROOT, encoding: 'utf8' }).trim()
const head = () => git('rev-parse --short HEAD')
const dirty = () => git('status --porcelain -- programs sdk').length > 0

/** A line the output may carry above the results, such as `command: cargo test`. */
const stated = (text: string, key: string): string | null => text.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1].trim() ?? null

/** The suites of a `cargo test` output: each `Running` line names one, and its `test result` line closes it. */
function cargoSuites(text: string): Suite[] {
  const suites: Suite[] = []
  let file: string | null = null
  let failures = new Set<string>()
  let listing = false
  for (const line of text.split(/\r?\n/)) {
    const running = line.match(/^\s*Running (?:unittests )?(\S+)/) ?? line.match(/^\s*(Doc-tests) /)
    if (running) {
      file = running[1] === 'Doc-tests' ? 'doc tests' : `programs/brake/${running[1]}`
      failures = new Set()
      listing = false
      continue
    }
    const failed = line.match(/^test (\S+) \.\.\. FAILED/)
    if (failed) failures.add(failed[1])
    // cargo lists what failed again, indented, under `failures:`
    if (line.trim() === 'failures:') listing = true
    else if (listing && /^ {4}\S+$/.test(line)) failures.add(line.trim())
    else if (listing && line.trim() !== '') listing = false

    const result = line.match(/^test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/)
    if (result && file) {
      suites.push({ file, kind: 'program', passed: Number(result[1]), failed: Number(result[2]), ignored: Number(result[3]), failures: [...failures] })
      file = null
    }
  }
  return suites.filter((suite) => suite.passed + suite.failed + suite.ignored > 0)
}

/** The replay checks print `ok  name` for each one that holds and stop at the first that does not. */
function replayChecks(): { suite: Suite; at: string; ran: boolean } {
  let text: string
  let stopped = false
  let at = new Date()
  if (REPLAY_OUTPUT) {
    text = readFileSync(REPLAY_OUTPUT, 'utf8')
    at = statSync(REPLAY_OUTPUT).mtime
    stopped = !/\d+ checks passed/.test(text)
  } else {
    try {
      text = execSync('pnpm test:replay', { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string }
      text = `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`
      stopped = true
    }
  }
  const passed = text.match(/^ok {2}/gm)?.length ?? 0
  const why = stopped ? (text.match(/^(?:AssertionError|Error)[^\n]*/m)?.[0] ?? 'the run stopped before the end') : null
  return {
    suite: { file: 'sdk/src/replay.test.ts', kind: 'engine', passed, failed: stopped ? 1 : 0, ignored: 0, failures: why ? [why] : [] },
    at: at.toISOString(),
    ran: !REPLAY_OUTPUT,
  }
}

if (!existsSync(CARGO_OUTPUT)) {
  console.error(`No test output at ${CARGO_OUTPUT}. Save the output of cargo test there, or pass its path. The proof file was left as it was.`)
  process.exit(1)
}

const output = readFileSync(CARGO_OUTPUT, 'utf8')
const program = cargoSuites(output)
if (program.length === 0) {
  console.error(`${CARGO_OUTPUT} holds no test results. The proof file was left as it was.`)
  process.exit(1)
}
const named = stated(output, 'commit')
const checks = replayChecks()

function walk(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

const files = existsSync(FIXTURES) ? walk(FIXTURES) : []
const found: Binary[] = files
  .filter((path) => path.endsWith('.so'))
  .sort()
  .map((path) => {
    const bytes = readFileSync(path)
    const [venue, file] = relative(FIXTURES, path).split(/[\\/]/)
    return { venue, file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  })

// the binaries are not committed, so a tree without them keeps the last ones measured
const before: Proof | null = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null
const binaries = found.length > 0 ? found : (before?.binaries ?? [])

const snapshots = files
  .filter((path) => /manifest/.test(path))
  .sort()
  .map((path) => {
    const lines = readFileSync(path, 'utf8').split('\n')
    const clock = lines.find((line) => line.startsWith('clock '))?.split(' ')
    return {
      venue: relative(FIXTURES, path).split(/[\\/]/)[0],
      accounts: lines.filter((line) => line.startsWith('account ')).length,
      slot: clock ? Number(clock[1]) : null,
      time: clock ? Number(clock[2]) : null,
    }
  })

// the README states the size of the random walks; the figure is taken from its sentence, not typed here
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8').match(/([\d,]+) walks and ([\d.]+) million steps/)
const walks = readme ? { walks: Number(readme[1].replace(/,/g, '')), steps: Math.round(Number(readme[2]) * 1_000_000) } : null

const programRun: Run = {
  command: stated(output, 'command'),
  at: statSync(CARGO_OUTPUT).mtime.toISOString(),
  commit: named ? named.slice(0, 7) : head(),
  commitAssumed: !named,
  uncommitted: dirty(),
  build: stated(output, 'brake\\.so sha256'),
}

const engineRun: Run = {
  command: 'pnpm test:replay',
  at: checks.at,
  commit: head(),
  commitAssumed: !checks.ran,
  uncommitted: dirty(),
  build: null,
}

const proof: Proof = {
  repository: git('remote get-url origin').replace(/\.git$/, ''),
  program: programRun,
  engine: engineRun,
  suites: [...program, checks.suite],
  walks,
  binaries,
  snapshots,
}

writeFileSync(OUT, `${JSON.stringify(proof, null, 2)}\n`)
const sum = (of: (suite: Suite) => number) => proof.suites.reduce((total, suite) => total + of(suite), 0)
console.log(
  `${sum((suite) => suite.passed)} passed and ${sum((suite) => suite.failed)} failed in ${proof.suites.length} suites, ` +
    `program run on ${programRun.commit}${programRun.commitAssumed ? ' (assumed)' : ''}, ${binaries.length} binaries`,
)
