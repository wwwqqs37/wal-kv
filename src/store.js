"use strict";

// 键值存储：日志是唯一的真相来源，内存 Map 只是索引。

const fs = require("node:fs");
const { Wal } = require("./wal");
const { TYPE_SET, TYPE_DEL } = require("./record");

class Store {
  constructor(filePath, options = {}) {
    this.filePath = filePath;
    this.wal = Wal.open(filePath, { sync: options.sync || "batch" });
    this.data = new Map();
    this.recordCount = 0;
    this.deadRecords = 0;
    this.droppedTailBytes = 0;
    this.recover();
  }

  static open(filePath, options) {
    return new Store(filePath, options);
  }

  /** 读日志重建索引；尾部有残缺记录就截断到最后一个完整记录之后。 */
  recover() {
    const { records, validBytes, truncated, totalBytes } = this.wal.readAll();
    for (const record of records) {
      this.recordCount += 1;
      if (record.type === TYPE_SET) {
        if (this.data.has(record.key)) this.deadRecords += 1;
        this.data.set(record.key, record.value);
      } else if (this.data.delete(record.key)) {
        this.deadRecords += 1;
      }
    }
    if (truncated && validBytes < totalBytes) {
      this.droppedTailBytes = totalBytes - validBytes;
      this.wal.truncate(validBytes);
    }
    return this;
  }

  get size() {
    return this.data.size;
  }

  has(key) {
    return this.data.has(String(key));
  }

  get(key) {
    return this.data.get(String(key));
  }

  keys() {
    return [...this.data.keys()];
  }

  entries() {
    return [...this.data.entries()];
  }

  set(key, value) {
    const normalizedKey = String(key);
    const normalizedValue = String(value);
    this.wal.append(TYPE_SET, normalizedKey, normalizedValue);
    if (this.data.has(normalizedKey)) this.deadRecords += 1;
    this.data.set(normalizedKey, normalizedValue);
    this.recordCount += 1;
    return this;
  }

  del(key) {
    const normalizedKey = String(key);
    if (!this.data.has(normalizedKey)) return false;
    this.wal.append(TYPE_DEL, normalizedKey, null);
    this.data.delete(normalizedKey);
    this.recordCount += 1;
    this.deadRecords += 1;
    return true;
  }

  sync() {
    this.wal.sync();
  }

  /** 用只含存活键的新日志替换旧日志：先写临时文件、落盘，再原子改名。 */
  compact() {
    const sync = this.wal.syncPolicy;
    const temporary = `${this.filePath}.compact`;
    // 这里用 batch：全部记录写完再落一次盘。逐条 fsync 会让压实慢两个数量级
    // （实测 10 万键 24.6 秒 -> 0.3 秒），而 close() 本来就会 fsync 一次。
    const next = Wal.open(temporary, { sync: "batch" });
    for (const [key, value] of this.data) next.append(TYPE_SET, key, value);
    next.close();

    this.wal.close();
    fs.renameSync(temporary, this.filePath);
    this.wal = Wal.open(this.filePath, { sync });
    this.recordCount = this.data.size;
    this.deadRecords = 0;
    return this.stats();
  }

  stats() {
    return {
      path: this.filePath,
      keys: this.data.size,
      records: this.recordCount,
      deadRecords: this.deadRecords,
      logBytes: this.wal.bytes,
      droppedTailBytes: this.droppedTailBytes,
      sync: this.wal.syncPolicy,
    };
  }

  close() {
    this.wal.close();
  }
}

module.exports = { Store };
