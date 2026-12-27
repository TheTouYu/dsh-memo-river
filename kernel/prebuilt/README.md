# kernel/prebuilt —— 随仓预编译内核

目的：**让没有 Rust 工具链的人也能先把插件跑起来**。`scripts/setup.mjs` 的策略是
「有 cargo 就源码编译，没有才用这里」。

| 目录 | 平台 | 来源 |
|---|---|---|
| `win32-x64/memo-kernel.win32-x64-unknown.node` | Windows x64 | 2026-12-23 本机 `cargo build --release --locked --offline`（MSVC），含 [V6 构图、诊断和 RiverFix](../UPSTREAM.md) |

本次构建的 SHA-256 为 `8a7f1b5164adc8f4d870e26c845928197bbcfc7d55789d40d70ea47b91ee48cc`。新进程已验证 `parseRiverFix` 和 `runMemoGeometry` 两个导出。

## 注意

- **预编译件可能落后于 `kernel/` 源码**。改过内核后必须重编并覆盖本目录，
  否则用户拿到的是旧行为（`node scripts/doctor.mjs` 的 kernel 行会显示它导出了什么）。
- 它不是 gitignore 的 `kernel/*.node`（那条只匹配 `kernel/` 下一层），所以能入库。
- 只有 Windows x64 有预编译。Linux / macOS 需要 Rust：
  `curl https://sh.rustup.rs -sSf | sh`（Windows 用 rustup + VS Build Tools C++ 负载），
  然后 `node scripts/setup.mjs --kernel-only`。
- 换预编译件请走「临时文件 + rename」（`setup.mjs` 已这么做）：`cp` 原地覆盖会改写
  已 mmap 的同一 inode，是 2026-10-22 四连崩事故的成因。
