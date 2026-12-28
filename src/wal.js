"use strict";

// 追加写日志：所有写入都先落日志，内存索引只是加速。

const fs = require("node:fs");
const path = require("node:path");
const { encodeRecord, decodeRecord } = require("./record");

const SYNC_POLICIES = new Set(["always", "batch", "never"]);

class Wal {
  constructor(filePath, { sync = "batch" } = {}) {
    if (!SYNC_POLICIES.has(sync)) throw new Error(`未知的 sync 策略：${sync}`);
    this.filePath = filePath;
    this.syncPolicy = sync;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.fd = fs.openSync(filePath, fs.existsSync(filePath) ? "r+" : "w+");
    this.bytes = fs.fstatSync(this.fd).size;
  }

  static open(filePath, options) {
    return new Wal(filePath, options);
  }

  append(type, key, value) {
    const record = encodeRecord(type, key, value);
    fs.writeSync(this.fd, record, 0, record.length, this.bytes);
    const offset = this.bytes;
    this.bytes += record.length;
    if (this.syncPolicy === "always") fs.fsyncSync(this.fd);
    return offset;
  }

  sync() {
    if (this.syncPolicy !== "never") fs.fsyncSync(this.fd);
  }

  /**
   * 顺序读出所有完整且校验通过的记录。
   * 遇到残缺或损坏就停下——崩溃时的尾部本来就可能是半条记录。
   */
  readAll() {
    const buffer = Buffer.alloc(this.bytes);
    if (this.bytes > 0) fs.readSync(this.fd, buffer, 0, this.bytes, 0);
    const records = [];
    let offset = 0;
    let truncated = false;
    while (offset < buffer.length) {
      const decoded = decodeRecord(buffer, offset);
      if (!decoded) {
        truncated = true;
        break;
      }
      records.push({ ...decoded.record, offset });
      offset = decoded.next;
    }
    return { records, validBytes: offset, truncated, totalBytes: buffer.length };
  }

  truncate(bytes) {
    fs.ftruncateSync(this.fd, bytes);
    this.bytes = bytes;
  }

  close() {
    try {
      if (this.syncPolicy !== "never") fs.fsyncSync(this.fd);
    } finally {
      fs.closeSync(this.fd);
    }
  }
}

module.exports = { Wal, SYNC_POLICIES };
