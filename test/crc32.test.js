"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { crc32 } = require("../src/crc32");

test("CRC-32 匹配标准测试向量", () => {
  assert.equal(crc32(Buffer.from("123456789", "utf8")), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  assert.equal(crc32(Buffer.from("a", "utf8")), 0xe8b7be43);
});

test("相同内容得到相同校验值，不同内容不同", () => {
  const a = Buffer.from("hello world", "utf8");
  const b = Buffer.from("hello world", "utf8");
  const c = Buffer.from("hello worle", "utf8");
  assert.equal(crc32(a), crc32(b));
  assert.notEqual(crc32(a), crc32(c));
});

test("任意一个字节翻转都会被检测出来", () => {
  const original = Buffer.from("the quick brown fox", "utf8");
  const baseline = crc32(original);
  for (let index = 0; index < original.length; index += 1) {
    const mutated = Buffer.from(original);
    mutated[index] ^= 0x01;
    assert.notEqual(crc32(mutated), baseline, `第 ${index} 字节翻转未被检测`);
  }
});

test("返回值是无符号 32 位整数", () => {
  const value = crc32(Buffer.from([0xff, 0xff, 0xff, 0xff]));
  assert.ok(Number.isInteger(value));
  assert.ok(value >= 0 && value <= 0xffffffff);
});
