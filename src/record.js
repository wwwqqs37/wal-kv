"use strict";

// 日志记录格式（全部小端）：
//   [crc32:4][payload 长度:4][payload]
//   payload = [类型:1][key 长度:2][key][value 长度:4][value]
// 类型 1 = SET，2 = DEL（墓碑，value 为空）。
// CRC 只覆盖 payload；长度字段决定 payload 的边界，所以两者一起就能定位任何损坏。

const { crc32 } = require("./crc32");

const HEADER_BYTES = 8;
const TYPE_SET = 1;
const TYPE_DEL = 2;
const MAX_KEY_BYTES = 0xffff;

function encodeRecord(type, key, value) {
  const keyBuffer = Buffer.from(String(key), "utf8");
  if (keyBuffer.length > MAX_KEY_BYTES) throw new Error(`key 超过 ${MAX_KEY_BYTES} 字节`);
  const valueBuffer = value === null || value === undefined ? Buffer.alloc(0) : Buffer.from(String(value), "utf8");

  const payload = Buffer.alloc(1 + 2 + keyBuffer.length + 4 + valueBuffer.length);
  let offset = 0;
  payload.writeUInt8(type, offset);
  offset += 1;
  payload.writeUInt16LE(keyBuffer.length, offset);
  offset += 2;
  keyBuffer.copy(payload, offset);
  offset += keyBuffer.length;
  payload.writeUInt32LE(valueBuffer.length, offset);
  offset += 4;
  valueBuffer.copy(payload, offset);

  const record = Buffer.alloc(HEADER_BYTES + payload.length);
  record.writeUInt32LE(crc32(payload), 0);
  record.writeUInt32LE(payload.length, 4);
  payload.copy(record, HEADER_BYTES);
  return record;
}

function decodePayload(payload) {
  if (payload.length < 3) return null;
  const type = payload.readUInt8(0);
  if (type !== TYPE_SET && type !== TYPE_DEL) return null;
  const keyLength = payload.readUInt16LE(1);
  const valueLengthOffset = 3 + keyLength;
  if (payload.length < valueLengthOffset + 4) return null;
  const valueLength = payload.readUInt32LE(valueLengthOffset);
  const valueStart = valueLengthOffset + 4;
  if (payload.length < valueStart + valueLength) return null;
  return {
    type,
    key: payload.toString("utf8", 3, valueLengthOffset),
    value: payload.toString("utf8", valueStart, valueStart + valueLength),
  };
}

/** 从 offset 处解一条记录；数据不完整或校验失败返回 null。 */
function decodeRecord(buffer, offset = 0) {
  if (buffer.length - offset < HEADER_BYTES) return null;
  const expectedCrc = buffer.readUInt32LE(offset);
  const length = buffer.readUInt32LE(offset + 4);
  const end = offset + HEADER_BYTES + length;
  if (buffer.length < end) return null;
  const payload = buffer.subarray(offset + HEADER_BYTES, end);
  if (crc32(payload) !== expectedCrc) return null;
  const record = decodePayload(payload);
  if (!record) return null;
  return { record, next: end };
}

module.exports = { HEADER_BYTES, TYPE_SET, TYPE_DEL, MAX_KEY_BYTES, encodeRecord, decodeRecord, decodePayload };
