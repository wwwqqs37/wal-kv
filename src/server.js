"use strict";

// 行协议 TCP 服务：一行一条命令，一行一条响应。

const net = require("node:net");

function handleLine(store, socket, line) {
  const trimmed = line.trim();
  if (trimmed === "") return;

  const gap = trimmed.indexOf(" ");
  const command = (gap === -1 ? trimmed : trimmed.slice(0, gap)).toUpperCase();
  const rest = gap === -1 ? "" : trimmed.slice(gap + 1);
  const reply = (text) => socket.write(`${text}\n`);

  switch (command) {
    case "QUIT":
      reply("OK bye");
      socket.end();
      return;
    case "SET": {
      const split = rest.indexOf(" ");
      if (split === -1) return reply("ERR usage: SET <key> <value>");
      store.set(rest.slice(0, split), rest.slice(split + 1));
      return reply("OK");
    }
    case "GET": {
      if (rest === "") return reply("ERR usage: GET <key>");
      const value = store.get(rest);
      return reply(value === undefined ? "NOT_FOUND" : `VALUE ${value}`);
    }
    case "DEL": {
      if (rest === "") return reply("ERR usage: DEL <key>");
      return reply(store.del(rest) ? "OK" : "NOT_FOUND");
    }
    case "KEYS": {
      for (const key of store.keys()) reply(`KEY ${key}`);
      return reply("END");
    }
    case "STATS":
      return reply(`STATS ${JSON.stringify(store.stats())}`);
    case "COMPACT":
      store.compact();
      return reply("OK");
    case "SYNC":
      store.sync();
      return reply("OK");
    default:
      return reply(`ERR unknown command: ${command}`);
  }
}

function createServer(store, { host = "127.0.0.1", port = 0 } = {}) {
  // 记下所有连接：server.close() 会等连接自己结束，测试里客户端还开着就会挂住。
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        handleLine(store, socket, line);
        newline = buffer.indexOf("\n");
      }
    });
    socket.on("error", () => {
      /* 客户端断开不算错误 */
    });
  });

  return {
    server,
    listen() {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(resolve);
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      });
    },
  };
}

module.exports = { createServer, handleLine };
