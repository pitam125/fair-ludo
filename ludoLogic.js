// ludoLogic.js
// Pure, deterministic-given-input Ludo rules. No color/player ever gets special
// treatment here — every roll and every move is evaluated by the exact same code path.

const crypto = require("crypto");

const COLORS = ["red", "green", "yellow", "blue"];

// Where each color's token enters the shared 52-cell outer track (0-indexed).
const START_OFFSET = { red: 0, green: 13, yellow: 26, blue: 39 };

// Global track cells that are "safe" — a token sitting here can never be captured.
const SAFE_CELLS = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

const TRACK_LEN = 52; // shared outer track
const HOME_STRETCH_LEN = 6; // private run-in per color
const FINISH_STEP = TRACK_LEN + HOME_STRETCH_LEN; // 58 -> step at which a token is "home"

/**
 * Roll a single fair 6-sided die using a CSPRNG.
 * Math.random() is not cryptographically secure; crypto.randomInt is,
 * and — crucially — nothing here ever looks at whose turn it is.
 */
function rollDie() {
  return crypto.randomInt(1, 7); // 1..6 inclusive
}

function newPlayerTokens() {
  // -1 = still in the yard (not on the board)
  return [-1, -1, -1, -1];
}

function createGame(players) {
  // players: array of { id, color } in turn order
  return {
    players,
    turnIndex: 0,
    consecutiveSixes: 0,
    tokens: Object.fromEntries(players.map((p) => [p.color, newPlayerTokens()])),
    lastRoll: null,
    winner: null,
    log: [],
  };
}

function currentPlayer(game) {
  return game.players[game.turnIndex];
}

/** Convert a token's relative step (0..50 on shared track) to its absolute board cell. */
function globalCellFor(color, step) {
  if (step < 0 || step >= TRACK_LEN) return null; // in yard or already in home stretch
  return (START_OFFSET[color] + step) % TRACK_LEN;
}

/** Which of a color's tokens can legally move with the given die roll? */
function movableTokens(game, color, roll) {
  const tokens = game.tokens[color];
  const options = [];
  tokens.forEach((step, idx) => {
    if (step === FINISH_STEP) return; // already home
    if (step === -1) {
      if (roll === 6) options.push(idx); // need a 6 to leave the yard
      return;
    }
    const next = step + roll;
    if (next <= FINISH_STEP) options.push(idx); // can't overshoot home
  });
  return options;
}

/**
 * Apply a move. Returns { captured: [{color, tokenIdx}], extraTurn: bool, finished: bool }
 * Throws on any illegal move — the server should never trust the client blindly.
 */
function applyMove(game, color, tokenIdx, roll) {
  const tokens = game.tokens[color];
  const step = tokens[tokenIdx];

  const legal = movableTokens(game, color, roll);
  if (!legal.includes(tokenIdx)) {
    throw new Error("Illegal move");
  }

  let captured = [];
  let newStep;

  if (step === -1) {
    newStep = 0; // enters at its own start cell
  } else {
    newStep = step + roll;
  }

  tokens[tokenIdx] = newStep;

  // Capture check only applies on the shared track (not home stretch, not yard).
  if (newStep >= 0 && newStep < TRACK_LEN) {
    const myCell = globalCellFor(color, newStep);
    if (!SAFE_CELLS.has(myCell)) {
      for (const otherColor of COLORS) {
        if (otherColor === color) continue;
        if (!game.tokens[otherColor]) continue; // color not in this game
        const otherTokens = game.tokens[otherColor];

        // Count how many opposing tokens sit on this exact cell.
        const occupants = otherTokens
          .map((s, i) => ({ s, i }))
          .filter(({ s }) => s >= 0 && s < TRACK_LEN && globalCellFor(otherColor, s) === myCell);

        // A stack of 2+ same-color tokens forms a protected "block" — cannot be captured.
        if (occupants.length === 1) {
          otherTokens[occupants[0].i] = -1; // sent home
          captured.push({ color: otherColor, tokenIdx: occupants[0].i });
        }
      }
    }
  }

  const finished = tokens.every((s) => s === FINISH_STEP);
  const extraTurn = roll === 6 || captured.length > 0;

  return { captured, extraTurn, finished, newStep };
}

/** Advance turnIndex, honoring extra turns and the "three sixes forfeits turn" rule. */
function advanceTurn(game, gotExtraTurn, rolledSix) {
  if (rolledSix) {
    game.consecutiveSixes += 1;
  } else {
    game.consecutiveSixes = 0;
  }

  const threeSixesForfeit = rolledSix && game.consecutiveSixes >= 3;

  if (gotExtraTurn && !threeSixesForfeit) {
    return; // same player goes again
  }

  game.consecutiveSixes = 0;
  game.turnIndex = (game.turnIndex + 1) % game.players.length;
}

module.exports = {
  COLORS,
  START_OFFSET,
  SAFE_CELLS,
  TRACK_LEN,
  HOME_STRETCH_LEN,
  FINISH_STEP,
  rollDie,
  createGame,
  currentPlayer,
  globalCellFor,
  movableTokens,
  applyMove,
  advanceTurn,
};
