"use strict";

// 标准 CRC-32（IEEE 802.3），查表实现。用来发现日志里的位翻转和撕裂写。

const TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

function crc32(buffer, seed = 0) {
  let crc = ~seed;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = TABLE[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

module.exports = { crc32 };
