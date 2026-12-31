# geini work 长任务质量基准

生成时间：2026-12-13T15:34:39.714Z

- 场景成功率：4/4（100.0%）
- Tokens per task（含 cron 场景的平均值）：290.0
- 压缩后证据完整率：5/5（100.0%）

| 场景 | 结果 | Tokens | 证据 | 备注 |
| --- | --- | ---: | ---: | --- |
| 55 个工具轮与跨窗口续跑 | 通过 | 1120 | 0/0 | — |
| 连续四次压缩的证据完整率 | 通过 | 0 | 5/5 | — |
| 墙钟预算在长时间工具中触发 | 通过 | 40 | 0/0 | — |
| cron 并发触发只跑一次并入队一次 | 通过 | 0 | 0/0 | — |

```json
{
  "generatedAt": "2026-12-13T15:34:39.714Z",
  "summary": {
    "successRate": 1,
    "succeeded": 4,
    "scenarios": 4,
    "tokensPerTask": 290,
    "totalTokens": 1160,
    "evidenceCompleteness": 1,
    "evidenceFound": 5,
    "evidenceExpected": 5
  },
  "scenarios": [
    {
      "name": "55 个工具轮与跨窗口续跑",
      "success": true,
      "tokens": 1120,
      "evidenceExpected": 0,
      "evidenceFound": 0,
      "rounds": 56
    },
    {
      "name": "连续四次压缩的证据完整率",
      "success": true,
      "tokens": 0,
      "evidenceExpected": 5,
      "evidenceFound": 5
    },
    {
      "name": "墙钟预算在长时间工具中触发",
      "success": true,
      "tokens": 40,
      "evidenceExpected": 0,
      "evidenceFound": 0
    },
    {
      "name": "cron 并发触发只跑一次并入队一次",
      "success": true,
      "tokens": 0,
      "evidenceExpected": 0,
      "evidenceFound": 0
    }
  ]
}
```
