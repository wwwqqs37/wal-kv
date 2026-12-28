"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { encodeRecord, decodeRecord, TYPE_SET, TYPE_DEL, HEADER_BYTES, MAX_KEY_BYTES } = require("../src/record");

test("SET 记录可以原样往返", () => {
  const encoded = encodeRecord(TYPE_SET, "name", "值 with spaces");
  const decoded = decodeRecord(encoded, 0);
  assert.equal(decoded.record.type, TYPE_SET);
  assert.equal(decoded.record.key, "name");
  assert.equal(decoded.record.value, "值 with spaces");
  assert.equal(decoded.next, encoded.length);
});

test("DEL 记录是空值的墓碑", () => {
  const encoded = encodeRecord(TYPE_DEL, "gone", null);
  const decoded = decodeRecord(encoded, 0);
  assert.equal(decoded.record.type, TYPE_DEL);
  assert.equal(decoded.record.key, "gone");
  assert.equal(decoded.record.value, "");
});

test("多条记录可以连续解码", () => {
  const buffer = Buffer.concat([
    encodeRecord(TYPE_SET, "a", "1"),
    encodeRecord(TYPE_SET, "b", "2"),
    encodeRecord(TYPE_DEL, "a", null),
  ]);
  const records = [];
  let offset = 0;
  while (offset < buffer.length) {
    const decoded = decodeRecord(buffer, offset);
    assert.ok(decoded, `在 ${offset} 处解码失败`);
    records.push(decoded.record);
    offset = decoded.next;
  }
  assert.equal(records.length, 3);
  assert.deepEqual(records.map((record) => record.key), ["a", "b", "a"]);
});

test("任何前缀截断都判为不完整", () => {
  const encoded = encodeRecord(TYPE_SET, "key", "value");
  for (let length = 0; length < encoded.length; length += 1) {
    assert.equal(decodeRecord(encoded.subarray(0, length), 0), null, `长度 ${length} 应判为不完整`);
  }
});

test("payload 被改动后校验失败", () => {
  const encoded = encodeRecord(TYPE_SET, "key", "value");
  const mutated = Buffer.from(encoded);
  mutated[HEADER_BYTES + 4] ^= 0xff;
  assert.equal(decodeRecord(mutated, 0), null);
});

test("过长的键被拒绝", () => {
  assert.throws(() => encodeRecord(TYPE_SET, "x".repeat(MAX_KEY_BYTES + 1), "v"), /key 超过/);
});
