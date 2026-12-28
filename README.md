# wal-kv

带预写日志（WAL）的持久化键值存储，零依赖 Node 实现。
日志是唯一的真相来源，内存 `Map` 只是索引——所以进程随时被杀，数据都不会丢。

## 亮点

- **崩溃安全**：每条记录带 CRC-32。恢复时顺序读日志，遇到残缺或校验失败的尾部就停在最后一个完整记录，并把文件截断到那里，后续追加依然有效。
- **撕裂写有精确测试**：对 10 条记录的每一个边界，分别做「精确截断」和「少一个字节」，断言恢复出的键数分别是 `i+1` 和 `i`；截断后继续写入、再重开也必须正确。
- **压实**：只保留存活键，先写临时文件、落盘、再原子改名。
- **一个实测出来的性能坑**：压实原本逐条 `fsync`，10 万键要 24.6 秒；改成「全部写完落一次盘」后降到 **0.845 秒**（29×），语义不变。
- **零依赖**：只用 Node 内置模块；24 个测试。

## 快速开始

```bash
node bin/kv.js set hello world          # 写入
node bin/kv.js get hello                # 读取
node bin/kv.js del hello                # 删除
node bin/kv.js keys                     # 列出所有键
node bin/kv.js stats                    # 键数 / 记录数 / 日志大小 / 失效记录
node bin/kv.js compact                  # 压实日志
node bin/kv.js serve --port 7777        # 行协议 TCP 服务
node bin/kv.js bench --count 100000     # 写入 / 压实 / 重开基准

npm test                                # node --test
```

数据库路径默认 `~/.wal-kv/data.log`，可用 `--db <路径>` 或环境变量 `WAL_KV_DB` 覆盖。

## 记录格式

全部小端：

```
[crc32:4][payload 长度:4][payload]
payload = [类型:1][key 长度:2][key][value 长度:4][value]
类型 1 = SET，2 = DEL（墓碑，value 为空）
```

CRC 只覆盖 payload；长度字段决定 payload 边界，两者一起就能定位任何损坏。
写入一律追加，从不原地改；删除写一条墓碑。

## 恢复语义

1. 从头顺序解码，CRC 或长度对不上就停——崩溃时尾部本来就可能是半条记录。
2. 把文件截断到最后一个完整记录的末尾，所以之后的追加不会接在垃圾数据后面。
3. `stats().droppedTailBytes` 记下丢掉了多少字节，方便排查。

`test/store.test.js` 里对每一条记录的边界都验证了「丢的正好是不完整的那部分，不多也不少」。

## 落盘策略

| `--sync` | 行为 | 实测写入吞吐 |
| --- | --- | --- |
| `always` | 每条记录写完立刻 `fsync` | 4,495 ops/s |
| `batch` | 累积，`sync()` / `close()` 时 `fsync`（默认） | – |
| `never` | 不 `fsync`（只适合测试和基准） | 110,203 ops/s |

## 基准

测试机：Windows，Node 24，单线程。

| 场景 | 结果 |
| --- | --- |
| 写入 10 万条（`sync=never`） | 0.907 秒，110,203 ops/s，日志 7.23 MB |
| 写入 5000 条（`sync=always`） | 1.112 秒，4,495 ops/s（每条都落盘，慢了 24×） |
| 覆盖 5 万个键 | 日志涨到 9.07 MB，失效记录 50,000 条 |
| 压实 | 0.845 秒，9.07 MB → 5.46 MB，失效记录归零 |
| 重开并恢复 10 万键 | 0.045 秒 |

压实前的版本（逐条 `fsync`）在同一台机器上是 24.6 秒——这就是「改一处再测」的价值。

## 行协议

一行一条命令，一行一条响应：

```
SET <key> <value>   -> OK
GET <key>           -> VALUE <value> | NOT_FOUND
DEL <key>           -> OK | NOT_FOUND
KEYS                -> KEY <k> ... END
STATS               -> STATS {json}
COMPACT / SYNC      -> OK
QUIT                -> OK bye
```

`value` 可以含空格（取第一个空格之后的全部内容）。服务只监听 `127.0.0.1`，没有认证。

## 目录结构

```
src/crc32.js     CRC-32（查表）
src/record.js    记录编解码
src/wal.js       追加写日志：append / readAll / truncate / sync
src/store.js     键值存储：恢复、读写删、压实、统计
src/server.js    行协议 TCP 服务
bin/kv.js        CLI 与基准
test/            crc32 / record / store / server 四组测试
```

## 已知限制

- 单进程单文件，没有并发控制：两个进程同时写同一个日志会写坏。
- 全量加载进内存，没有做分块或冷热分层。
- 压实是全量重写，没有增量压实；也没有快照/检查点，恢复要重放整份日志。
- 没有大小配额和过期（TTL）。
- `fsync` 只保证落盘，不保证磁盘不坏；CRC 能发现损坏，但不会自动修复。

## 许可证

MIT
