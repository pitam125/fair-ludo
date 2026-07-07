// server.js
const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const {
  COLORS,
  rollDie,
  createGame,
  currentPlayer,
  movableTokens,
  applyMove,
  advanceTurn,
} = require("./ludoLogic");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, "public")));

// In-memory room store: { [roomCode]: { game, sockets: Map<socketId, color> } }
const rooms = new Map();

function genRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function publicState(room) {
  return {
    players: room.game.players,
    tokens: room.game.tokens,
    turnIndex: room.game.turnIndex,
    lastRoll: room.game.lastRoll,
    winner: room.game.winner,
    canRollAgain: room.pendingRoll === null,
  };
}

function broadcast(roomCode) {
  const room = rooms.get(roomCode);
  if (!room) return;
  io.to(roomCode).emit("state", publicState(room));
}

io.on("connection", (socket) => {
  socket.on("createRoom", ({ name }, cb) => {
    const code = genRoomCode();
    rooms.set(code, {
      game: null,
      sockets: new Map(),
      names: new Map(),
      pendingRoll: null,
    });
    joinRoom(socket, code, name, cb);
  });

  socket.on("joinRoom", ({ name, code }, cb) => {
    joinRoom(socket, code.toUpperCase(), name, cb);
  });

  function joinRoom(socket, code, name, cb) {
    const room = rooms.get(code);
    if (!room) return cb({ error: "Room not found" });
    if (room.game) return cb({ error: "Game already started" });
    if (room.sockets.size >= 4) return cb({ error: "Room full" });

    const usedColors = new Set(room.sockets.values());
    const color = COLORS.find((c) => !usedColors.has(c));
    room.sockets.set(socket.id, color);
    room.names.set(socket.id, name || color);
    socket.join(code);
    socket.data.roomCode = code;

    cb({ ok: true, code, color });
    io.to(code).emit("lobby", {
      players: [...room.sockets.entries()].map(([id, c]) => ({ color: c, name: room.names.get(id) })),
    });
  }

  socket.on("startGame", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || room.game) return;
    if (room.sockets.size < 2) return; // need at least 2 real players

    const players = [...room.sockets.entries()].map(([id, color]) => ({
      id,
      color,
      name: room.names.get(id),
    }));
    room.game = createGame(players);
    room.pendingRoll = null;
    broadcast(code);
  });

  socket.on("rollDice", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !room.game || room.game.winner) return;

    const game = room.game;
    const player = currentPlayer(game);
    if (player.id !== socket.id) return; // not your turn
    if (room.pendingRoll !== null) return; // already rolled, must move first

    const roll = rollDie(); // <-- server-side CSPRNG, identical code path for every color
    game.lastRoll = roll;
    room.pendingRoll = roll;

    const options = movableTokens(game, player.color, roll);
    if (options.length === 0) {
      // No legal move (e.g. rolled a 3 but every token is home or stuck in yard) -> turn passes
      room.pendingRoll = null;
      advanceTurn(game, false, roll === 6);
    }
    broadcast(code);
  });

  socket.on("moveToken", ({ tokenIdx }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !room.game || room.game.winner) return;

    const game = room.game;
    const player = currentPlayer(game);
    if (player.id !== socket.id) return;
    if (room.pendingRoll === null) return; // must roll first

    try {
      const roll = room.pendingRoll;
      const result = applyMove(game, player.color, tokenIdx, roll);
      room.pendingRoll = null;

      if (result.finished) {
        game.winner = player.color;
      } else {
        advanceTurn(game, result.extraTurn, roll === 6);
      }
      broadcast(code);
    } catch (e) {
      socket.emit("errorMsg", e.message);
    }
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    room.sockets.delete(socket.id);
    room.names.delete(socket.id);
    if (room.sockets.size === 0) rooms.delete(code);
    else io.to(code).emit("lobby", {
      players: [...room.sockets.entries()].map(([id, c]) => ({ color: c, name: room.names.get(id) })),
    });
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Ludo server running on http://localhost:${PORT}`));
