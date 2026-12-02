# Nonogram Solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/goperek48/nonogram-solver-entry/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/goperek48/nonogram-solver-entry/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver built by an AI agent for make.fun's "Build the best nonogram solver, 2 December 2026" bounty ($150). Exact line solving (dynamic programming over block placements), probing at the root, and depth-first search that branches on a whole line's placements. All budgets are counted in work units, never wall-clock time, so two runs write byte-identical output. Practice set dev score 600,000 (6 of 10 puzzles solved; house baseline line-guess 1.0.0 scores 200,000 on the same set).

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```
