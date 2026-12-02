// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// One program answers a whole set (10 puzzles) in a single run. Each puzzle is
// solved by exact line solving (dynamic programming over block placements),
// probing at the root, and depth-first search with propagation at every node.
// The search branches on a whole line: it picks the line with the fewest
// consistent placements and tries each of them in turn, which settles many
// cells per branch. All budgets are counted in work units (line solves and
// placement counts), never in wall-clock time, so two runs on the same set
// write byte-identical output.
//
// Usage (local): MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
// In the sandbox: node /bot/main.ts reads /input and writes /output.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle input
// ---------------------------------------------------------------------------

// puzzle.txt: "<width> <height>", then one clue line per row (top to bottom),
// then one per column (left to right). A clue line is block lengths separated
// by one space, or "0" for an empty line.
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Scratch buffers (reused: no allocation inside the hot loop)
// ---------------------------------------------------------------------------

function makeScratch(puzzle) {
  const L = Math.max(puzzle.width, puzzle.height);
  let K = 0;
  for (const c of [...puzzle.rows, ...puzzle.cols]) K = Math.max(K, c.length);
  const S = L + 1;
  return {
    L,
    K,
    S,
    fwd: new Uint8Array((K + 1) * S),
    bwd: new Uint8Array((K + 1) * (S + 1)),
    cnt: new Float64Array((K + 1) * S),
    emptyBefore: new Int32Array(L + 1),
    filledBefore: new Int32Array(L + 1),
    canEmpty: new Uint8Array(L),
    fillMark: new Int32Array(L + 1),
    rowBuf: new Int8Array(puzzle.width),
    rowOut: new Int8Array(puzzle.width),
    colBuf: new Int8Array(puzzle.height),
    colOut: new Int8Array(puzzle.height),
    placeBuf: new Int8Array(L),
    rowDirty: new Uint8Array(puzzle.height),
    colDirty: new Uint8Array(puzzle.width),
    // Cells propagate set, in order, since the call began. probeRoot uses
    // this to find the cells a trial determined without scanning the grid.
    changed: [],
  };
}

// ---------------------------------------------------------------------------
// Exact line solver
// ---------------------------------------------------------------------------
//
// solveLine(line, clue, out, sc) writes into `out` every cell that every
// placement of the blocks consistent with the known cells agrees on, and
// answers false when no placement fits at all.
//
// Feasibility is computed with two passes. fwd[j][i] says the first j blocks
// fit inside cells [0, i); bwd[j][i] says blocks j..k-1 fit inside [i, L).
// A cell can be empty when some split of the blocks puts it between block
// j-1 and block j; it can be filled when some block covers it with a fitting
// left and right side. A cell that can be one way only is forced.

function solveLine(line, clue, out, sc) {
  const L = line.length;
  const k = clue.length;
  const S = sc.S;
  const fwd = sc.fwd;
  const bwd = sc.bwd;
  const emptyBefore = sc.emptyBefore;
  const filledBefore = sc.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }

  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * S;
    const prev = (j - 1) * S;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * S + L]) return false;

  const S2 = S + 1;
  for (let i = 0; i <= L; i++) bwd[k * S2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
  // Slots bwd[j][L] for j < k are read below but never written by the loops
  // (a block row only reaches column L - 1); the scratch is reused across
  // lines, so a longer line's stale 1 would leak in here. Their true value
  // is 0: no block fits in an empty suffix.
  for (let j = 0; j < k; j++) bwd[j * S2 + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * S2;
    const next = (j + 1) * S2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      else {
        const e = i + len;
        if (e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
          if (j === k - 1) ok = bwd[k * S2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  const canEmpty = sc.canEmpty;
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * S + c] && bwd[j * S2 + c + 1]) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  const fillMark = sc.fillMark;
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      const left = j === 0 ? !!fwd[s] : s >= 1 && line[s - 1] !== FILLED && !!fwd[j * S + s - 1];
      if (!left) continue;
      const e = s + len;
      const right =
        j === k - 1 ? !!bwd[k * S2 + e] : e < L && line[e] !== FILLED && !!bwd[(j + 1) * S2 + e + 1];
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const canFill = run > 0;
    const canBeEmpty = canEmpty[c] === 1;
    if (line[c] !== UNKNOWN) {
      out[c] = line[c];
      continue;
    }
    if (!canFill && !canBeEmpty) return false;
    out[c] = canFill && canBeEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Placement counting and enumeration (for line branching)
// ---------------------------------------------------------------------------
//
// countPlacements(line, clue, cap, sc) counts the placements of the blocks
// consistent with the known cells, stopping at cap + 1. Enumeration walks the
// same feasibility tables and yields each placement as a full line.

function countPlacements(line, clue, cap, sc) {
  const L = line.length;
  const k = clue.length;
  const S = sc.S;
  const cnt = sc.cnt;
  const emptyBefore = sc.emptyBefore;
  const filledBefore = sc.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const lim = cap + 1;
  for (let i = 0; i <= L; i++) cnt[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * S;
    const prev = (j - 1) * S;
    for (let i = 1; i <= L; i++) {
      let n = 0;
      if (line[i - 1] !== FILLED) n += cnt[base + i - 1];
      const s = i - len;
      if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
        if (j === 1) n += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) n += cnt[prev + s - 1];
      }
      cnt[base + i] = n > lim ? lim : n;
    }
  }
  return cnt[k * S + L];
}

// Enumerate placements into `sinks` (an array of Int8Array lines, each of
// length L). Stops after `cap` placements. Uses the fwd table built by
// solveLine's first pass, recomputed here for the single line.
function enumPlacements(line, clue, cap, sc, sinks) {
  const L = line.length;
  const k = clue.length;
  const S = sc.S;
  const fwd = sc.fwd;
  const emptyBefore = sc.emptyBefore;
  const filledBefore = sc.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * S;
    const prev = (j - 1) * S;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  const buf = sc.placeBuf;
  // cur[j]: the cell where block j starts, for the placement being built.
  const starts = new Int32Array(k);
  const rec = (j, pos) => {
    if (sinks.length >= cap) return;
    if (j === k) {
      // No blocks left: the rest must hold no FILLED (fwd says it can).
      for (let i = 0; i < L; i++) buf[i] = line[i] === FILLED ? FILLED : EMPTY;
      for (let b = 0; b < k; b++) {
        for (let i = 0; i < clue[b]; i++) buf[starts[b] + i] = FILLED;
      }
      sinks.push(buf.slice(0, L));
      return;
    }
    const len = clue[j];
    for (let s = pos; s + len <= L; s++) {
      if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
      // The gap before this block must hold no FILLED.
      if (filledBefore[s] - filledBefore[pos] !== 0) {
        // A FILLED cell at or after pos blocks every later start too only
        // when it lies before s; starts past it are still possible, so
        // keep scanning rather than breaking.
        continue;
      }
      if (j > 0 && s > 0 && line[s - 1] === FILLED) continue;
      const e = s + len;
      if (j === k - 1) {
        if (filledBefore[L] - filledBefore[e] !== 0) continue;
      } else if (e < L && line[e] === FILLED) continue;
      // The prefix up to this block must be placeable on its own.
      if (j === 0 ? !fwd[s] : s < 1 || !fwd[j * S + s - 1]) continue;
      starts[j] = s;
      rec(j + 1, e + 1);
      if (sinks.length >= cap) return;
    }
  };
  rec(0, 0);
  return sinks.length;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point
// ---------------------------------------------------------------------------

function propagate(puzzle, grid, budget, sc) {
  // The caller seeds sc.rowDirty / sc.colDirty with the lines to (re)solve;
  // propagation marks crossing lines dirty as cells are set, and runs to a
  // fixed point. A line is only solved when dirty, so a trial that changes
  // one cell costs a few line solves instead of a whole grid.
  const W = puzzle.width;
  const H = puzzle.height;
  const rowDirty = sc.rowDirty;
  const colDirty = sc.colDirty;
  sc.changed.length = 0;
  let work = 0;
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        sc.rowBuf[x] = grid[y * W + x];
        if (sc.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'over', work };
      if (!solveLine(sc.rowBuf, puzzle.rows[y], sc.rowOut, sc)) {
        return { status: 'contradiction', work };
      }
      for (let x = 0; x < W; x++) {
        if (sc.rowOut[x] !== sc.rowBuf[x]) {
          grid[y * W + x] = sc.rowOut[x];
          sc.changed.push(y * W + x);
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        sc.colBuf[y] = grid[y * W + x];
        if (sc.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'over', work };
      if (!solveLine(sc.colBuf, puzzle.cols[x], sc.colOut, sc)) {
        return { status: 'contradiction', work };
      }
      for (let y = 0; y < H; y++) {
        if (sc.colOut[y] !== sc.colBuf[y]) {
          grid[y * W + x] = sc.colOut[y];
          sc.changed.push(y * W + x);
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  }
  return { status: verifyGrid(puzzle, grid) ? 'solved' : 'contradiction', work };
}

// Whether a full grid satisfies every clue.
function verifyGrid(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  const same = (clue, cells) => {
    let run = 0;
    let bi = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === FILLED) run++;
      else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
    }
    return bi === clue.length;
  };
  for (let y = 0; y < H; y++) {
    if (!same(puzzle.rows[y], grid.subarray(y * W, (y + 1) * W))) return false;
  }
  for (let x = 0; x < W; x++) {
    let ok = true;
    // Walk the column without allocating: collect its run lengths.
    let run = 0;
    let bi = 0;
    const clue = puzzle.cols[x];
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) {
          ok = false;
          break;
        }
        bi++;
        run = 0;
      }
    }
    if (ok && run > 0) {
      if (bi >= clue.length || clue[bi] !== run) ok = false;
      else bi++;
    }
    if (!ok || bi !== clue.length) return false;
  }
  return true;
}

// Dirty-set helpers: which lines propagation must (re)solve.
function dirtyAll(sc, puzzle) {
  sc.rowDirty.fill(1);
  sc.colDirty.fill(1);
}
function dirtyCell(sc, puzzle, cell) {
  sc.rowDirty.fill(0);
  sc.colDirty.fill(0);
  sc.rowDirty[(cell / puzzle.width) | 0] = 1;
  sc.colDirty[cell % puzzle.width] = 1;
}
function dirtyRowPlaced(sc, puzzle, y) {
  // A whole row was just set: every column crossing it must be re-solved.
  sc.rowDirty.fill(0);
  sc.colDirty.fill(1);
}
function dirtyColPlaced(sc, puzzle, x) {
  sc.rowDirty.fill(1);
  sc.colDirty.fill(0);
}

// ---------------------------------------------------------------------------
// Probing (root only)
// ---------------------------------------------------------------------------

function probeRoot(puzzle, grid, budget, sc) {
  let spent = 0;
  for (;;) {
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (spent > budget) return { status: 'over', work: spent };
      const a = grid.slice();
      a[cell] = FILLED;
      dirtyCell(sc, puzzle, cell);
      const ra = propagate(puzzle, a, budget - spent, sc);
      spent += ra.work;
      if (ra.status === 'solved') {
        grid.set(a);
        return { status: 'solved', work: spent };
      }
      const b = grid.slice();
      b[cell] = EMPTY;
      dirtyCell(sc, puzzle, cell);
      const rb = propagate(puzzle, b, budget - spent, sc);
      spent += rb.work;
      // The cells this trial determined, for the intersection below.
      const changedB = sc.changed.slice();
      if (spent > budget) return { status: 'over', work: spent };
      if (rb.status === 'solved' && ra.status === 'contradiction') {
        grid.set(b);
        return { status: 'solved', work: spent };
      }
      if (ra.status === 'contradiction' && rb.status === 'contradiction') {
        return { status: 'contradiction', work: spent };
      }
      let changed = false;
      let contradicted = false;
      if (ra.status === 'contradiction') {
        // The trial grid is already at a fixed point, so the grid becomes
        // it as-is: no re-propagation is needed after adopting it.
        grid.set(b);
        changed = true;
        contradicted = true;
      } else if (rb.status === 'contradiction') {
        grid.set(a);
        changed = true;
        contradicted = true;
      } else {
        // Cells both trials agree on are forced; a cell both trials
        // determined is in the second trial's changed list, so only that
        // list is scanned, not the whole grid. Only their lines need
        // re-solving.
        sc.rowDirty.fill(0);
        sc.colDirty.fill(0);
        for (const i of changedB) {
          if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
            grid[i] = a[i];
            changed = true;
            sc.rowDirty[(i / puzzle.width) | 0] = 1;
            sc.colDirty[i % puzzle.width] = 1;
          }
        }
      }
      if (changed) {
        moved = true;
        if (!contradicted) {
          const r = propagate(puzzle, grid, budget - spent, sc);
          spent += r.work;
          if (r.status !== 'stuck') return { status: r.status, work: spent };
          if (spent > budget) return { status: 'over', work: spent };
        }
      }
    }
    if (!moved) return { status: 'stuck', work: spent };
  }
}

// ---------------------------------------------------------------------------
// Depth-first search with line branching
// ---------------------------------------------------------------------------

// Pick the branch line: among all lines with unknown cells, the one with the
// fewest consistent placements (counted with a cap). Returns
// { isRow, index, placements } or null when no line has few enough placements.
function pickBranchLine(puzzle, grid, cap, sc) {
  const W = puzzle.width;
  const H = puzzle.height;
  // Candidate lines: the few with the fewest unknown cells. Counting
  // placements is the expensive part, so only the most constrained lines
  // are ever counted.
  const cands = [];
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: true, index: y, unknown: n });
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0) cands.push({ isRow: false, index: x, unknown: n });
  }
  cands.sort((a, b) => a.unknown - b.unknown);
  let best = null;
  let bestCount = cap + 1;
  const tried = Math.min(4, cands.length);
  for (let i = 0; i < tried; i++) {
    const c = cands[i];
    if (c.isRow) {
      for (let x = 0; x < W; x++) sc.rowBuf[x] = grid[c.index * W + x];
      const n = countPlacements(sc.rowBuf, puzzle.rows[c.index], cap, sc);
      if (n > 1 && n < bestCount) {
        bestCount = n;
        best = c;
        if (n === 2) break;
      }
    } else {
      for (let y = 0; y < H; y++) sc.colBuf[y] = grid[y * W + c.index];
      const n = countPlacements(sc.colBuf, puzzle.cols[c.index], cap, sc);
      if (n > 1 && n < bestCount) {
        bestCount = n;
        best = c;
        if (n === 2) break;
      }
    }
  }
  if (!best) return null;
  // Enumerate this line's placements.
  const sinks = [];
  if (best.isRow) {
    for (let x = 0; x < W; x++) sc.rowBuf[x] = grid[best.index * W + x];
    enumPlacements(sc.rowBuf, puzzle.rows[best.index], bestCount, sc, sinks);
  } else {
    for (let y = 0; y < H; y++) sc.colBuf[y] = grid[y * W + best.index];
    enumPlacements(sc.colBuf, puzzle.cols[best.index], bestCount, sc, sinks);
  }
  best.placements = sinks;
  return best;
}

// Fallback branch cell: first unknown of the line with fewest unknowns.
function branchCell(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

function solvePuzzle(puzzle, budget) {
  const sc = makeScratch(puzzle);
  const total = puzzle.width * puzzle.height;
  const grid = new Int8Array(total);
  let spent = 0;

  const first = (() => {
    dirtyAll(sc, puzzle);
    return propagate(puzzle, grid, budget, sc);
  })();
  spent += first.work;
  if (first.status === 'solved') return { grid, solved: true, work: spent };
  if (first.status === 'contradiction' || first.status === 'over') {
    return { grid, solved: false, work: spent };
  }
  const partial = grid.slice();

  const probeBudget = Math.floor(budget * 0.7);
  if (spent + probeBudget < budget) {
    const pr = probeRoot(puzzle, grid, probeBudget, sc);
    spent += pr.work;
    if (pr.status === 'solved') return { grid, solved: true, work: spent };
    if (pr.status === 'contradiction') return { grid: partial, solved: false, work: spent };
    if (pr.status === 'stuck') partial.set(grid);
  }

  let out = false;
  let solution = null;
  const visit = (g) => {
    if (out || solution) return;
    const r = propagate(puzzle, g, budget - spent, sc);
    spent += r.work;
    if (spent >= budget) {
      out = true;
      return;
    }
    if (r.status === 'contradiction' || r.status === 'over') return;
    if (r.status === 'solved') {
      solution = g;
      return;
    }
    const branch = pickBranchLine(puzzle, g, 24, sc);
    if (branch) {
      const W = puzzle.width;
      for (const place of branch.placements) {
        const next = g.slice();
        if (branch.isRow) {
          for (let x = 0; x < W; x++) next[branch.index * W + x] = place[x];
          dirtyRowPlaced(sc, puzzle, branch.index);
        } else {
          for (let y = 0; y < puzzle.height; y++) next[y * W + branch.index] = place[y];
          dirtyColPlaced(sc, puzzle, branch.index);
        }
        visit(next);
        if (out || solution) return;
      }
      return;
    }
    const cell = branchCell(puzzle, g);
    if (cell < 0) return;
    for (const v of [FILLED, EMPTY]) {
      const next = g.slice();
      next[cell] = v;
      dirtyCell(sc, puzzle, cell);
      visit(next);
      if (out || solution) return;
    }
  };
  dirtyAll(sc, puzzle);
  visit(grid.slice());
  if (solution) return { grid: solution, solved: true, work: spent };
  return { grid: partial, solved: false, work: spent };
}

// ---------------------------------------------------------------------------
// Whole-set driver
// ---------------------------------------------------------------------------

const TOTAL_WORK = 700000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')),
  }));
  // Base shares by size: small puzzles need only a little, medium ones
  // (40 to 50 a side) are the ones probing can crack so they get a full
  // probing budget, and the big ones split what is left. Unspent work
  // flows into a pool the next puzzle can use, so nothing is wasted when
  // a puzzle solves early. Deterministic: shares depend only on sizes
  // and on work actually spent.
  const isBig = (cells) => cells >= 2500;
  const isMedium = (cells) => cells >= 1000 && cells < 2500;
  const fixed = puzzles.reduce(
    (s, { puzzle }) =>
      s + (isMedium(puzzle.width * puzzle.height) ? 150000 : puzzle.width * puzzle.height < 1000 ? 6000 : 0),
    0,
  );
  const bigCount = puzzles.filter(({ puzzle }) => isBig(puzzle.width * puzzle.height)).length;
  const bigShare = bigCount > 0 ? Math.floor((TOTAL_WORK - fixed) / bigCount) : 0;
  let pool = 0;
  for (const { id, puzzle } of puzzles) {
    const cells = puzzle.width * puzzle.height;
    const base = isMedium(cells) ? 150000 : cells < 1000 ? 6000 : bigShare;
    // A puzzle may draw on the pool, but never more than its cap: the big
    // puzzles do not get meaningfully closer with a huge budget, and an
    // uncapped draw would eat the whole wall on one of them.
    const cap = isMedium(cells) ? 200000 : cells < 1000 ? 30000 : 120000;
    const share = Math.min(base + pool, cap);
    const { grid, solved, work } = solvePuzzle(puzzle, share);
    // Unspent base flows to the pool; work past the base eats it. (The
    // pool is not added to the share twice: share already contains it.)
    pool = Math.max(0, pool + base - work);
    void solved;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();
