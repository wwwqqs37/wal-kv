"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../src/store");
const { createServer } = require("../src/server");

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wal-kv-server-"));
  return { dir, file: path.join(dir, "data.log") };
}

function makeClient(socket) {
  let buffer = "";
  const queue = [];
  const waiting = [];
  socket.setEncoding("utf8");
  socket.on("data", (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (waiting.length) waiting.shift()(line);
      else queue.push(line);
      newline = buffer.indexOf("\n");
    }
  });

  const readLine = () =>
    new Promise((resolve) => {
      if (queue.length) resolve(queue.shift());
      else waiting.push(resolve);
    });

  return {
    send: (text) => socket.write(`${text}\n`),
    readLine,
    async readLines(count) {
      const lines = [];
      for (let index = 0; index < count; index += 1) lines.push(await readLine());
      return lines;
    },
    end: () => socket.end(),
  };
}

async function connect(port) {
  const socket = net.connect(port, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return { socket, client: makeClient(socket) };
}

async function startService(t, { dir, file }) {
  const store = Store.open(file, { sync: "never" });
  const service = createServer(store, { port: 0 });
  const address = await service.listen();
  t.after(async () => {
    try {
      await service.close();
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  return { store, port: address.port };
}

test("SET / GET / DEL 走完一轮", async (t) => {
  const { port } = await startService(t, tempFile());
  const { client, socket } = await connect(port);
  t.after(() => socket.destroy());

  client.send("SET a 1");
  assert.equal(await client.readLine(), "OK");

  client.send("GET a");
  assert.equal(await client.readLine(), "VALUE 1");

  client.send("GET nope");
  assert.equal(await client.readLine(), "NOT_FOUND");

  client.send("DEL a");
  assert.equal(await client.readLine(), "OK");

  client.send("GET a");
  assert.equal(await client.readLine(), "NOT_FOUND");

  client.send("DEL a");
  assert.equal(await client.readLine(), "NOT_FOUND");
});

test("值里可以带空格，参数缺失会报错", async (t) => {
  const { port } = await startService(t, tempFile());
  const { client, socket } = await connect(port);
  t.after(() => socket.destroy());

  client.send("SET msg hello brave world");
  assert.equal(await client.readLine(), "OK");
  client.send("GET msg");
  assert.equal(await client.readLine(), "VALUE hello brave world");

  client.send("SET onlykey");
  assert.match(await client.readLine(), /^ERR usage/);
  client.send("GET");
  assert.match(await client.readLine(), /^ERR usage/);
});

test("KEYS 以 END 结尾，STATS 是可解析的 JSON", async (t) => {
  const { port } = await startService(t, tempFile());
  const { client, socket } = await connect(port);
  t.after(() => socket.destroy());

  client.send("SET b 2");
  await client.readLine();
  client.send("SET c 3");
  await client.readLine();

  client.send("KEYS");
  assert.deepEqual(await client.readLines(3), ["KEY b", "KEY c", "END"]);

  client.send("SYNC");
  assert.equal(await client.readLine(), "OK");

  client.send("STATS");
  const line = await client.readLine();
  assert.match(line, /^STATS \{/);
  const stats = JSON.parse(line.slice("STATS ".length));
  assert.equal(stats.keys, 2);
  assert.equal(stats.records, 2);
});

test("COMPACT 会让日志变小", async (t) => {
  const { port, store } = await startService(t, tempFile());
  const { client, socket } = await connect(port);
  t.after(() => socket.destroy());

  for (let round = 0; round < 20; round += 1) {
    client.send(`SET hot value-${round}`);
    await client.readLine();
  }
  const before = store.stats().logBytes;

  client.send("COMPACT");
  assert.equal(await client.readLine(), "OK");
  assert.ok(store.stats().logBytes < before);

  client.send("GET hot");
  assert.equal(await client.readLine(), "VALUE value-19");
});

test("未知命令返回 ERR，QUIT 正常收尾", async (t) => {
  const { port } = await startService(t, tempFile());
  const { client, socket } = await connect(port);
  t.after(() => socket.destroy());

  client.send("FOO bar");
  assert.match(await client.readLine(), /^ERR unknown command: FOO$/);

  const closed = socket.closed
    ? Promise.resolve()
    : new Promise((resolve) => socket.once("close", resolve));
  client.send("QUIT");
  assert.equal(await client.readLine(), "OK bye");
  await closed;
});

test("通过服务写入的数据在重开之后仍在", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wal-kv-persist-"));
  const file = path.join(dir, "data.log");

  const store = Store.open(file, { sync: "never" });
  const service = createServer(store, { port: 0 });
  const address = await service.listen();
  const { client, socket } = await connect(address.port);

  client.send("SET persisted yes");
  await client.readLine();
  client.send("QUIT");
  await client.readLine();
  socket.destroy();
  await service.close();
  store.close();

  const reopened = Store.open(file, { sync: "never" });
  assert.equal(reopened.get("persisted"), "yes");
  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
