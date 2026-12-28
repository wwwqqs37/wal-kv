"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../src/store");
const { decodeRecord } = require("../src/record");

function tempFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wal-kv-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "data.log");
}

function recordBoundaries(buffer) {
  const boundaries = [];
  let offset = 0;
  while (offset < buffer.length) {
    const decoded = decodeRecord(buffer, offset);
    if (!decoded) break;
    boundaries.push({ start: offset, end: decoded.next });
    offset = decoded.next;
  }
  return boundaries;
}

test("基本读写删", (t) => {
  const file = tempFile(t);
  const store = Store.open(file, { sync: "never" });
  assert.equal(store.size, 0);

  store.set("a", "1").set("b", "2");
  assert.equal(store.get("a"), "1");
  assert.equal(store.get("b"), "2");
  assert.equal(store.get("missing"), undefined);
  assert.equal(store.has("a"), true);
  assert.deepEqual(store.keys(), ["a", "b"]);

  store.set("a", "3");
  assert.equal(store.get("a"), "3");
  assert.equal(store.size, 2);

  assert.equal(store.del("a"), true);
  assert.equal(store.del("a"), false);
  assert.equal(store.get("a"), undefined);
  assert.equal(store.size, 1);
  store.close();
});

test("重开之后数据还在", (t) => {
  const file = tempFile(t);
  const first = Store.open(file, { sync: "never" });
  first.set("k1", "v1").set("k2", "v2");
  first.del("k1");
  first.close();

  const second = Store.open(file, { sync: "never" });
  assert.equal(second.get("k1"), undefined, "删除必须靠墓碑持久化");
  assert.equal(second.get("k2"), "v2");
  assert.equal(second.size, 1);
  second.close();
});

test("在任意记录边界截断，都只丢掉不完整的部分", (t) => {
  const file = tempFile(t);
  const writer = Store.open(file, { sync: "never" });
  for (let index = 0; index < 10; index += 1) writer.set(`k${index}`, `v${index}`);
  writer.close();

  const full = fs.readFileSync(file);
  const boundaries = recordBoundaries(full);
  assert.equal(boundaries.length, 10);

  for (let index = 0; index < boundaries.length; index += 1) {
    // 精确切在第 index 条记录之后：应该留下 index + 1 个键
    const exact = path.join(path.dirname(file), `exact-${index}.log`);
    fs.writeFileSync(exact, full.subarray(0, boundaries[index].end));
    const clean = Store.open(exact, { sync: "never" });
    assert.equal(clean.size, index + 1, `边界 ${index} 处的键数不对`);
    assert.equal(clean.stats().droppedTailBytes, 0);
    clean.close();

    // 少一个字节：最后一条记录变成半条，必须被丢掉并截断
    const torn = path.join(path.dirname(file), `torn-${index}.log`);
    fs.writeFileSync(torn, full.subarray(0, boundaries[index].end - 1));
    const recovered = Store.open(torn, { sync: "never" });
    assert.equal(recovered.size, index, `撕裂边界 ${index} 处应丢掉最后一条`);
    // 丢掉的是那半条记录剩下的全部字节，而不是固定 1 字节。
    assert.equal(
      recovered.stats().droppedTailBytes,
      boundaries[index].end - boundaries[index].start - 1,
    );

    // 截断之后还能继续写，而且再重开也在
    recovered.set("after", "crash");
    recovered.close();
    const reopened = Store.open(torn, { sync: "never" });
    assert.equal(reopened.get("after"), "crash");
    assert.equal(reopened.size, index + 1);
    reopened.close();
  }
});

test("尾部被写坏时按撕裂处理", (t) => {
  const file = tempFile(t);
  const writer = Store.open(file, { sync: "never" });
  writer.set("keep", "1").set("broken", "2");
  writer.close();

  const bytes = fs.readFileSync(file);
  bytes[bytes.length - 1] ^= 0xff;
  fs.writeFileSync(file, bytes);

  const store = Store.open(file, { sync: "never" });
  assert.equal(store.get("keep"), "1");
  assert.equal(store.get("broken"), undefined);
  assert.ok(store.stats().droppedTailBytes > 0);
  store.close();
});

test("压实只保留存活键，并且数据不变", (t) => {
  const file = tempFile(t);
  const store = Store.open(file, { sync: "never" });
  for (let round = 0; round < 50; round += 1) {
    store.set("hot", `value-${round}`);
    store.set(`temp-${round}`, "x");
    store.del(`temp-${round}`);
  }
  store.set("keep", "yes");

  const before = store.stats();
  assert.equal(before.keys, 2);
  assert.ok(before.deadRecords >= 99);

  const after = store.compact();
  assert.equal(after.keys, 2);
  assert.equal(after.records, 2);
  assert.equal(after.deadRecords, 0);
  assert.ok(after.logBytes < before.logBytes, "压实后日志必须变小");
  assert.equal(store.get("hot"), "value-49");
  assert.equal(store.get("keep"), "yes");
  store.close();

  const reopened = Store.open(file, { sync: "never" });
  assert.deepEqual(reopened.entries().sort(), [["hot", "value-49"], ["keep", "yes"]]);
  reopened.close();
});

test("随机操作序列重开后完全一致", (t) => {
  const file = tempFile(t);
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  const store = Store.open(file, { sync: "never" });
  const expected = new Map();
  for (let step = 0; step < 2000; step += 1) {
    const key = `k${Math.floor(random() * 40)}`;
    if (random() < 0.7) {
      const value = `v${step}`;
      store.set(key, value);
      expected.set(key, value);
    } else if (store.del(key)) {
      expected.delete(key);
    }
  }
  store.close();

  const reopened = Store.open(file, { sync: "never" });
  assert.deepEqual(reopened.entries().sort(), [...expected.entries()].sort());
  assert.equal(reopened.stats().keys, expected.size);
  reopened.close();
});

test("统计信息字段齐全", (t) => {
  const file = tempFile(t);
  const store = Store.open(file, { sync: "never" });
  store.set("a", "1");
  const stats = store.stats();
  for (const field of ["path", "keys", "records", "deadRecords", "logBytes", "droppedTailBytes", "sync"]) {
    assert.ok(field in stats, `缺少字段 ${field}`);
  }
  assert.equal(stats.keys, 1);
  assert.equal(stats.records, 1);
  assert.equal(stats.sync, "never");
  assert.ok(stats.logBytes > 0);
  store.close();
});

test("未知的 sync 策略被拒绝", (t) => {
  const file = tempFile(t);
  assert.throws(() => Store.open(file, { sync: "sometimes" }), /未知的 sync 策略/);
});

test("sync() 可正常调用且不破坏 stats().sync 策略字段", (t) => {
  const file = tempFile(t);
  const store = Store.open(file, { sync: "batch" });
  store.set("k", "v");
  assert.doesNotThrow(() => store.sync());
  assert.equal(store.stats().sync, "batch");
  store.close();
});