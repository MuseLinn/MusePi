---
category: 新功能
---

- **会话冷压缩、媒体瘦身与自动存储回收**：历史非活跃会话自动进行透明 Zstd 冷压缩（`.jsonl.zst` / `.md.zst`）并支持硬链接分叉，大尺寸截图与文档渲染图入库前自动规范化瘦身，守护进程定期清理过期溢出与孤儿产物并回收数据库空闲页；桌面端新增「存储占用」视图与一键归档压缩。
  - EN: Session cold compression, media normalization, and automatic storage GC: inactive sessions transparently cold-compress with Zstd (.jsonl.zst / .md.zst) with hardlink forks, oversized screenshots and document renders are normalized before blob storage, the daemon periodically sweeps expired spills and orphan artifacts while vacuuming free pages, and desktop adds a Storage Usage card with one-click archive compression.
