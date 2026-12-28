#!/usr/bin/env node
"use strict";

const os = require("node:os");
const path = require("node:path");
const { Store } = require("../src/store");
const { createServer } = require("../src/server");

const DEFAULT_DB = process.env.WAL_KV_DB || path.join(os.homedir(), ".wal-kv", "data.log");

const HELP = `wal-kv —— 带预写日志的持久化键值存储

用法：
  wal-kv set <key> <value>     写入
  wal-kv get <key>             读取
  wal-kv del <key>             删除
  wal-kv keys                  列出所有键
  wal-kv stats                 打印统计（键数、记录数、日志大小……）
  wal-kv compact               压实日志（只保留存活键）
  wal-kv serve [--port 7777]   启动行协议 TCP 服务
  wal-kv bench [--count N]     跑一遍写入 / 压实 / 重开基准
  wal-kv help

通用选项：
  --db <路径>       日志文件（默认 $WAL_KV_DB 或 ~/.wal-kv/data.log）
  --sync <策略>     always | batch | never（默认 batch）
`;

function parseArgs(argv) {
  const flags = { db: DEFAULT_DB, sync: "batch", port: 7777, count: 100000 };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--db") flags.db = argv[++index];
    else if (arg === "--sync") flags.sync = argv[++index];
    else if (arg === "--port") flags.port = Number(argv[++index]);
    else if (arg === "--count") flags.count = Number(argv[++index]);
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else positional.push(arg);
  }
  return { command: positional[0], positional: positional.slice(1), flags };
}

function withStore(flags, body) {
  const store = Store.open(flags.db, { sync: flags.sync });
  try {
    return body(store);
  } finally {
    store.close();
  }
}

function seconds(startedAt) {
  return Number(process.hrtime.bigint() - startedAt) / 1e9;
}

function bench(flags) {
  const database = path.join(os.tmpdir(), `wal-kv-bench-${process.pid}.log`);
  const count = Number(flags.count) || 100000;
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(2);

  let store = Store.open(database, { sync: flags.sync });
  let startedAt = process.hrtime.bigint();
  for (let index = 0; index < count; index += 1) store.set(`key-${index}`, `value-${index}-${"x".repeat(40)}`);
  const writeSeconds = seconds(startedAt);
  const afterWrite = store.stats();
  store.close();

  console.log(`写入 ${count} 条（sync=${flags.sync}）：${writeSeconds.toFixed(3)} 秒，${Math.round(count / writeSeconds)} ops/s`);
  console.log(`日志大小：${mb(afterWrite.logBytes)} MB（记录 ${afterWrite.records} 条）`);

  store = Store.open(database, { sync: flags.sync });
  // 覆盖一半的键，制造失效记录，压实才有意义
  for (let index = 0; index < count / 2; index += 1) store.set(`key-${index}`, `rewritten-${index}`);
  const before = store.stats();
  console.log(`覆盖 ${Math.round(count / 2)} 个键后：${mb(before.logBytes)} MB，失效记录 ${before.deadRecords} 条`);

  startedAt = process.hrtime.bigint();
  const after = store.compact();
  const compactSeconds = seconds(startedAt);
  console.log(`压实：${compactSeconds.toFixed(3)} 秒，日志 ${mb(before.logBytes)} MB -> ${mb(after.logBytes)} MB，失效记录 ${after.deadRecords} 条`);
  store.close();

  startedAt = process.hrtime.bigint();
  store = Store.open(database, { sync: flags.sync });
  const recoverSeconds = seconds(startedAt);
  console.log(`重开并恢复：${recoverSeconds.toFixed(3)} 秒，读回 ${store.size} 个键`);
  store.close();

  require("node:fs").rmSync(database, { force: true });
  return 0;
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv.slice(2));

  if (flags.help || !command || command === "help") {
    process.stdout.write(HELP);
    return 0;
  }

  switch (command) {
    case "set":
      if (positional.length < 2) {
        process.stderr.write("用法：wal-kv set <key> <value>\n");
        return 2;
      }
      withStore(flags, (store) => store.set(positional[0], positional.slice(1).join(" ")));
      process.stdout.write("OK\n");
      return 0;
    case "get": {
      if (positional.length < 1) {
        process.stderr.write("用法：wal-kv get <key>\n");
        return 2;
      }
      const value = withStore(flags, (store) => store.get(positional[0]));
      process.stdout.write(value === undefined ? "NOT_FOUND\n" : `${value}\n`);
      return 0;
    }
    case "del": {
      if (positional.length < 1) {
        process.stderr.write("用法：wal-kv del <key>\n");
        return 2;
      }
      const removed = withStore(flags, (store) => store.del(positional[0]));
      process.stdout.write(removed ? "OK\n" : "NOT_FOUND\n");
      return 0;
    }
    case "keys":
      for (const key of withStore(flags, (store) => store.keys())) process.stdout.write(`${key}\n`);
      return 0;
    case "stats":
      process.stdout.write(`${JSON.stringify(withStore(flags, (store) => store.stats()), null, 2)}\n`);
      return 0;
    case "compact":
      process.stdout.write(`${JSON.stringify(withStore(flags, (store) => store.compact()), null, 2)}\n`);
      return 0;
    case "bench":
      return bench(flags);
    case "serve": {
      const store = Store.open(flags.db, { sync: flags.sync });
      const service = createServer(store, { port: flags.port });
      const address = await service.listen();
      process.stdout.write(`wal-kv 正在监听 ${address.address}:${address.port}（数据库 ${flags.db}）\n`);
      process.stdout.write("命令：SET <key> <value> | GET <key> | DEL <key> | KEYS | STATS | COMPACT | SYNC | QUIT\n");
      return 0;
    }
    default:
      process.stderr.write(`未知命令：${command}\n${HELP}`);
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
    process.exit(1);
  });
