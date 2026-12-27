# 嵌入端点：任选一条路（LOCAL-EMBED）

插件只要求一个 **OpenAI 兼容** 的 `POST /v1/embeddings`：

```http
POST <url>/v1/embeddings
{ "model": "<model>", "input": ["文本"] }
→ { "data": [ { "embedding": [...] } ] }
```

插件**不发送** `dimensions` 参数，所以配置里的维度必须等于模型真实输出维度
（Qwen3-Embedding-0.6B = 1024，bge-m3 = 1024，gemini-embedding = 3072）。
首次接入先跑 `node scripts/doctor.mjs`，它会真打一次并核对维度。

---

## A. 用外部端点（最快，无需本地算力）

任何 OpenAI 兼容服务都行（OpenRouter / 各家云 / 自建网关）。设四个环境变量即可：

```bash
MEMO_EMBED_URL=https://<host>          # 不带 /v1
MEMO_EMBED_API_KEY=<key>
MEMO_EMBED_MODEL=<模型名>
MEMO_EMBED_DIM=<维度>
```

注意：
- 远端链路 RTT 通常 1–3s，注入预算 `embedTimeoutMs` 默认 15s，够用；
- 需要代理时，插件认 `https_proxy`/`http_proxy`（只支持 http/https 代理，SOCKS 不实现）；
- 端点 key 只从环境变量读，不写进仓库。

## B. 本地 llama.cpp（Windows x64，推荐给本机长期用）

1. 下 llama.cpp 的 CUDA 或 CPU 版（build 里的 `llama-server.exe` 与 dll 放同一目录）。
2. 下 GGUF 模型：`Qwen3-Embedding-0.6B-Q8_0.gguf`（约 609 MB，HF 需要代理）。
3. 起服务（GPU：`-ngl 99`；CPU 推理显式用 `-ngl 0`）：

```bat
llama-server.exe -m E:\models\Qwen3-Embedding-0.6B-Q8_0.gguf ^
  --embeddings --pooling last --host 127.0.0.1 --port 8091 ^
  --alias Qwen3-Embedding-0.6B -ngl 99 -c 8192
```

4. 自检：

```powershell
curl.exe -s http://127.0.0.1:8091/health        # {"status":"ok"}
curl.exe -s http://127.0.0.1:8091/v1/models     # 应看到 alias
node scripts/doctor.mjs                          # 维度/耗时一行
```

5. 想开机常驻：用「任务计划程序」跑一个 **守护循环** 的 .cmd（llama-server 退出 3 秒后重拉）。
   只靠计划任务的「失败后重启」不覆盖子进程被杀，实测 200s 不重启；循环体才有效。

> 本机实测（RTX 3060 12G，`-ngl 99`）：warm 单条 40–60ms，显存 ~3.9GB，1024 维、L2=1.0000。

## C. 本地 llama.cpp（Linux / macOS）

```bash
git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp
cmake -B build -DGGML_CUDA=ON   # 无 GPU 去掉这项
cmake --build build -j
./build/bin/llama-server -m /path/Qwen3-Embedding-0.6B-Q8_0.gguf \
  --embeddings --pooling last --host 127.0.0.1 --port 8099 \
  --alias Qwen3-Embedding-0.6B -ngl 99 -c 8192
```

Linux 缺省端口是 **8099**，与 bundle 的缺省一致；想换端口设 `MEMO_EMBED_URL` 即可。

## D. 保底泳道（可选）

主端点失败时改打第二个端点（`MEMO_EMBED_FALLBACK_URL/_KEY/_MODEL/_PROVIDER`）。
Linux 的 bundle 缺省给的是 OpenRouter（需要 `TAG_EMBED_KEY`）；Windows 缺省关闭。
失败会记 `embed-fallback` 日志并在对话里通知一次，不静默。

## 排障速查

| 现象 | 判据 / 修法 |
|---|---|
| `doctor` 报 401/403 | key 不对：`MEMO_EMBED_API_KEY` |
| 报 404 | URL 带没带 `/v1`：**只写根**，插件自己拼 `/v1/embeddings` |
| 维度不匹配 | `MEMO_EMBED_DIM` 与模型真实输出不一致（云上 gemini 系常见 3072） |
| `503 Loading model` | 端口已通、模型尚未就绪。等加载完成，再用新文本测一次，见下节 |
| `embed-timeout` | 分开查模型加载、排队和实际推理；`/health` 正常不等于能在预算内返回向量 |
| 注入总被跳过 | 桶日志 `inject-skip reason=embed-*`；服务日志看 400/500 |
| 代理不生效 | 只支持 `http_proxy`/`https_proxy`；确认代理是 http 不是 socks |

## 冷启动与超时：不用记忆检索也能排障

**先分清端口可达、模型就绪、请求按时完成三件事。** 多个工作区同时出现 `embed-*`，先核对会话实际使用的预设、环境变量和主备端点。不要因此清缓存、重建桶、换模型或放宽门控。以下命令在仓库根运行。

1. **端口未通**：检查服务进程、监听地址和启动日志。不要把连接失败当成加载中。llama.cpp 可用上面 B 节的 `/health` 和 `/v1/models`；其他兼容端点不一定实现它们。
2. **HTTP 503**：只有 `error.type=unavailable_error` 且 `error.message=Loading model` 才走加载重试。单次尝试内等待 250、500、1000 毫秒，之后每次 2 秒，最多再等 6 次；请求与等待共用原超时（注入默认 15 秒）。不同端点、写侧外层重试另计。其他 503 查响应原文和服务日志，不按冷启动处理。
3. **健康检查通过仍超时**：运行 `node scripts/doctor.mjs`。它按当前 shell 的 `MEMO_EMBED_*` 直测主端点一次，不经过插件缓存、重试或保底。核对模型、维度和耗时。体检超时为 20 秒，短文本通过不代表真实查询能在 15 秒内完成。用未缓存的代表性文本查一次 `memo_recall`；按任务 ID 对照服务端的接收、开始、取消和释放时间。若取消后仍运行，先查积压、CPU 和磁盘读取，不要连续补发。
4. **确认恢复**：主动召回返回候选且 `fallbackReason=none` 后，在有相关记忆的会话验证自动注入；`gate-below-threshold`、`identical-selection` 和 `empty-corpus` 另查，不是通道失败。若仍异常，核对运行中的宿主是否已重新加载编译产物。

### Windows 常驻服务在高负载时超时

如果模型早已加载，多桶却同时出现 `embed-timeout`，先看 `/health` 的首字节耗时，再用 `node scripts/doctor.mjs` 验证真实向量。连健康检查也要等几秒时，核对监听进程、守护脚本和计划任务的调度优先级。以下检查只读，任务名和端口按本机部署替换。

```powershell
curl.exe --noproxy "*" -sS --max-time 5 -w " firstByte=%{time_starttransfer}" http://127.0.0.1:8091/health
$listener = Get-NetTCPConnection -LocalPort 8091 -State Listen -LocalAddress 127.0.0.1
$server = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
Get-Process -Id $server.ProcessId,$server.ParentProcessId | Select-Object Id,ProcessName,PriorityClass,ProcessorAffinity
(Get-ScheduledTask -TaskName DshMemoRiverEmbed).Settings.Priority
```

2026-12-27 本机的任务优先级为 7，守护脚本与模型进程都是 `BelowNormal`。并行计算集中在少数逻辑核，健康检查曾超过 5 秒，约 318 token 的新请求超过 15 秒。仅将模型进程调到 `Normal` 后，12 次新请求都返回 1024 维向量，p50 69 ms、p90 89 ms。负载随时间变化，这组数据用于验证恢复。

确认改善后再持久化。先用 `Export-ScheduledTask` 备份，保留原设置，只把该任务的 `Settings.Priority` 调到本机已验证的 5（`Normal`），并同步当前守护脚本进程。修改任务不会更新已启动的进程。复核导出差异、当前进程优先级、新向量、主动召回与自动注入。回退时还原原任务优先级和两个进程的原优先级。无需结束其他计算任务或放宽超时。

完整时间线、三组向量测量和写入核对方法见[2026-12-27 故障复盘](INCIDENT-2026-12-27-embed-and-transcript.md)。

### 何时试预加载

内存充足、怀疑推理期间按需读盘时，先检查 `llama-server --help` 是否支持 `--load-mode none --lazy-mode off`。**同一可执行文件、同一模型、同样的池化和批次**，只在另一回环端口试这两个选项。它会提前读取权重，可能增加启动时间和内存占用，不保证解决所有超时。

- 分开记录进程启动到首个有效向量的耗时，以及就绪后至少 10 个同等长度新请求的 p50/p90。维度相同还不够，要对相同输入逐条比较向量余弦与召回排序；有偏移先排除换引擎、量化或批次差异。
- 通过后备份实际启动脚本，只追加已验证的参数。服务重启后复测；不兼容、内存不足或效果变差就还原备份并重启该服务。插件代码另需重新编译并在宿主重载后生效。不要为测试直接重启生产实例。
- **2026-12-16 对照**：一次异常启动中加载约 368 秒，随后一条 317 token 请求约 202 秒才释放。两者都超过注入预算，不能靠重试掩盖。原引擎隔离测试首个健康请求为 503，约 4.2 秒取得首个向量，3 条对照余弦均为 1；换成同版本另一构建时，首条仅 0.999755。不同负载下的单次启动不能证明提速倍数或认定磁盘为唯一原因。

### 离线回归

已安装构建依赖后执行；测试只用回环 HTTP 桩和临时目录，不需要运行中的模型：

```bash
node node_modules/typescript/lib/tsc.js -p .
node scripts/probe-embed-loading.mjs
node scripts/acceptance-queryfield.mjs
```

前者验证加载恢复、预算耗尽、其他错误、保底、故障通知和体检。后者验证通知不污染下一轮查询。端点尚不可用时，直接读本文，不依赖 `memo_recall` 查故障处理办法。
